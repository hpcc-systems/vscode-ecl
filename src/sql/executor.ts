import type { WsSQL2 } from "@hpcc-js/comms";
import { DocumentPosition, normalizeException, parseErrorPosition, toDocumentPosition } from "./parse";
import { SQLCursor, SQLCursorError, type SQLCursorService } from "./cursor";
import type { SQLColumn, SQLIssue, SQLRange, SQLRunState, SQLStatementState, SQLValue } from "./types";

export type SQL2ServiceLike = SQLCursorService;

export interface SQLStatementInput {
    sql: string;
    //  0-based document position of the first character of `sql`
    position: DocumentPosition;
}

export interface SQLRunOptions {
    title: string;
    fileName?: string;
    fetchSize: number;
    maxBufferedRows: number;
}

interface StatementRuntime {
    input: SQLStatementInput;
    state: SQLStatementState;
    cursor?: SQLCursor;
    rows: SQLValue[][];
    chain: Promise<void>;
    executed?: Promise<void>;
}

let g_runID = 0;

export class SQLRun implements AsyncDisposable {

    readonly runId = `sql-${Date.now()}-${++g_runID}`;

    private readonly _abort = new AbortController();
    private readonly _stmts: StatementRuntime[];
    private readonly _listeners = new Set<(state: SQLRunState) => void>();
    private _cancelled = false;
    private _cancellation?: Promise<void>;
    private _disposed = false;

    constructor(private readonly _service: SQL2ServiceLike, statements: SQLStatementInput[], private readonly _opts: SQLRunOptions) {
        this._stmts = statements.map((input, id) => ({
            input,
            rows: [],
            chain: Promise.resolve(),
            state: {
                id,
                sql: input.sql,
                status: "pending",
                columns: [],
                rowCount: 0,
                complete: false,
                truncated: false,
                timings: {},
                issues: []
            }
        }));
    }

    get cancelled(): boolean {
        return this._cancelled;
    }

    onDidUpdate(listener: (state: SQLRunState) => void): { dispose: () => void } {
        this._listeners.add(listener);
        return { dispose: () => this._listeners.delete(listener) };
    }

    state(): SQLRunState {
        return {
            runId: this.runId,
            title: this._opts.title,
            complete: !this._stmts.some(stmt => stmt.state.status === "executing"),
            cancelled: this._cancelled,
            statements: this._stmts.map(stmt => ({
                ...stmt.state,
                rowCount: stmt.rows.length,
                columns: [...stmt.state.columns],
                timings: { ...stmt.state.timings },
                issues: [...stmt.state.issues]
            }))
        };
    }

    issues(): SQLIssue[] {
        return this._stmts.flatMap(stmt => stmt.state.issues);
    }

    private emit() {
        if (this._disposed) return;
        const state = this.state();
        for (const listener of this._listeners) {
            try {
                listener(state);
            } catch (e) {
                console.error(e);
            }
        }
    }

    //  Statements execute lazily - only when first requested (i.e. when their result tab is shown).
    start(statementId: number): Promise<void> {
        const stmt = this._stmts[statementId];
        if (!stmt) return Promise.reject(new RangeError(`Unknown SQL statement: ${statementId}`));
        return this.startStatement(stmt);
    }

    private startStatement(stmt: StatementRuntime): Promise<void> {
        if (!stmt.executed) {
            // Register the execution before listeners can cancel synchronously.
            stmt.executed = Promise.resolve().then(() => {
                if (!this._abort.signal.aborted && stmt.state.status === "pending") {
                    return this.executeStatement(stmt);
                }
            });
        }
        return stmt.executed;
    }

    private async executeStatement(stmt: StatementRuntime): Promise<void> {
        stmt.state.status = "executing";
        this.emit();
        const start = Date.now();
        try {
            stmt.cursor = await SQLCursor.execute(this._service, stmt.input.sql, this._abort.signal);
            stmt.state.timings.initMs = stmt.cursor.response.InitMs;
            stmt.state.timings.prepareMs = stmt.cursor.response.PrepareMs;
            stmt.state.columns = (stmt.cursor.response.ResultSetMetadata?.Column ?? []).map(toColumn);
            if (!this._abort.signal.aborted) {
                await this.fetchUntil(stmt, this._opts.fetchSize);
            }
        } catch (e) {
            await this.fail(stmt, e);
        }
        stmt.state.timings.elapsedMs = Date.now() - start;
        if (stmt.state.status === "executing") {
            stmt.state.status = stmt.cursor?.active ? "ready" : "complete";
        }
        this.emit();
    }

    private fetchUntil(stmt: StatementRuntime, end: number): Promise<void> {
        stmt.chain = stmt.chain.then(async () => {
            const prevCount = stmt.rows.length;
            try {
                while (stmt.cursor?.active && stmt.rows.length < end && !this._abort.signal.aborted) {
                    const response = await stmt.cursor.fetch(this._opts.fetchSize, this._abort.signal);
                    if (this._abort.signal.aborted) break;
                    const rows = parseRows(response.RowsJSON);
                    if (response.ExecuteMs !== undefined) {
                        stmt.state.timings.executeMs = (stmt.state.timings.executeMs ?? 0) + response.ExecuteMs;
                    }
                    for (const row of rows) {
                        if (stmt.rows.length >= this._opts.maxBufferedRows) {
                            stmt.state.truncated = true;
                            break;
                        }
                        stmt.rows.push(row);
                    }
                    if (response.Complete) {
                        stmt.cursor = undefined;
                        stmt.state.complete = !stmt.state.truncated;
                    }
                    if (stmt.rows.length >= this._opts.maxBufferedRows && stmt.cursor?.active) {
                        stmt.state.truncated = true;
                        await this.closeCursor(stmt);
                    }
                    if (rows.length === 0 && stmt.cursor?.active) {
                        //  Avoid spinning on empty (incomplete) pages - the next range request will retry
                        break;
                    }
                }
            } catch (e) {
                await this.fail(stmt, e);
            }
            if (!stmt.cursor?.active && stmt.state.status === "ready") {
                stmt.state.status = "complete";
            }
            if (stmt.rows.length !== prevCount || stmt.state.status === "error") {
                this.emit();
            }
        });
        return stmt.chain;
    }

    async fetchRange(statementId: number, start: number, end: number): Promise<SQLRange> {
        const stmt = this._stmts[statementId];
        if (!stmt) throw new RangeError(`Unknown SQL statement: ${statementId}`);
        await this.startStatement(stmt);
        await this.fetchUntil(stmt, end);
        const more = !!stmt.cursor?.active && !this._abort.signal.aborted;
        return {
            rows: stmt.rows.slice(start, end),
            totalLength: stmt.rows.length + (more ? this._opts.fetchSize : 0),
            complete: !more
        };
    }

    private async fail(stmt: StatementRuntime, e: unknown): Promise<void> {
        if (this._abort.signal.aborted) {
            stmt.state.status = "cancelled";
        } else {
            stmt.state.status = "error";
            const exceptions: WsSQL2.Exception[] = e instanceof SQLCursorError ? e.exceptions : [{ Source: "WsSQL2", Message: e instanceof Error ? e.message : String(e) }];
            stmt.state.issues.push(...exceptions.map(ex => this.toIssue(stmt, ex)));
        }
        try {
            await this.closeCursor(stmt);
        } catch (error) {
            stmt.state.issues.push(this.toIssue(stmt, { Source: "WsSQL2", Message: `Cursor cleanup failed: ${error instanceof Error ? error.message : String(error)}` }));
        }
    }

    private toIssue(stmt: StatementRuntime, ex: WsSQL2.Exception): SQLIssue {
        const normalized = normalizeException(ex);
        const message = normalized.Message;
        const rel = parseErrorPosition(message, stmt.input.sql);
        const pos = toDocumentPosition(rel ?? { line: 1 }, stmt.input.position);
        return {
            Severity: "Error",
            Source: normalized.Source ?? "WsSQL2",
            Code: normalized.Code ?? "",
            Message: message,
            LineNo: pos.line + 1,
            Column: pos.character + 1,
            FileName: this._opts.fileName,
            statementId: stmt.state.id,
            positioned: rel?.character !== undefined
        };
    }

    private async closeCursor(stmt: StatementRuntime): Promise<void> {
        const cursor = stmt.cursor;
        stmt.cursor = undefined;
        if (cursor) await cursor[Symbol.asyncDispose]();
    }

    cancel(): Promise<void> {
        if (this._cancellation) return this._cancellation;
        this._cancelled = true;
        this._abort.abort();
        for (const stmt of this._stmts) {
            if (stmt.state.status === "pending" || stmt.state.status === "executing" || (stmt.state.status === "ready" && stmt.cursor?.active)) {
                stmt.state.status = "cancelled";
            }
        }
        this._cancellation = this.finishCancellation();
        this.emit();
        return this._cancellation;
    }

    private async finishCancellation(): Promise<void> {
        const results = await Promise.allSettled(this._stmts.map(async stmt => {
            // ExecuteQuery can return a cursor even after its signal is aborted.
            await stmt.executed;
            await stmt.chain;
            await this.closeCursor(stmt);
        }));
        results.forEach((result, i) => {
            if (result.status === "rejected") {
                const stmt = this._stmts[i];
                const reason = result.reason;
                stmt.state.issues.push(this.toIssue(stmt, { Source: "WsSQL2", Message: `Cursor cleanup failed: ${reason instanceof Error ? reason.message : String(reason)}` }));
            }
        });
        this.emit();
    }

    async dispose(): Promise<void> {
        if (this._disposed) return;
        if (this._cancelled || this._stmts.some(stmt => (stmt.executed && stmt.state.status === "pending") || stmt.state.status === "executing" || stmt.cursor?.active)) {
            await this.cancel();
        }
        this._disposed = true;
        this._listeners.clear();
    }

    async [Symbol.asyncDispose](): Promise<void> {
        await this.dispose();
    }
}

function toColumn(column: WsSQL2.Column): SQLColumn {
    return {
        label: column.ColumnLabel ?? "",
        type: column.ColumnTypeName ?? "",
        precision: column.Precision,
        scale: column.Scale
    };
}

function parseRows(rows: string | undefined): SQLValue[][] {
    if (rows === undefined || rows === "") return [];
    const parsed: unknown = JSON.parse(rows);
    if (!Array.isArray(parsed) || !parsed.every(row => Array.isArray(row))) {
        throw new Error("WsSQL2 Rows must be an array of arrays");
    }
    return parsed as SQLValue[][];
}
