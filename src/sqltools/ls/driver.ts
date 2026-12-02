import { randomUUID } from "node:crypto";
import { DFUService, SQL2Service, type IOptions, type WsSQL2 } from "@hpcc-js/comms";
import AbstractDriver from "@sqltools/base-driver";
import { ContextValue, type Arg0, type IConnection, type IConnectionDriver, type IQueryOptions, type MConnectionExplorer, type NSDatabase } from "@sqltools/types";
import { SQLCursor, type SQLCursorService } from "../../sql/cursor";
import { normalizeException, splitStatements } from "../../sql/parse";
import { columnLabels, columnsToItems, fileToTable, hpccScan, logicalFileChildren, logicalFileName, positiveInteger, previewSQL, rowsToRecords } from "./mapping";
import queries from "./queries";

export interface HPCCConnection extends IConnection {
    sqlUrl: string;
    eclWatchUrl?: string;
    user?: string;
    rejectUnauthorized?: boolean;
    fetchSize?: number;
}

export type SQLService = Pick<SQL2Service, "Ping"> & SQLCursorService;

function checkExceptions(response: { Exceptions?: { Exception?: WsSQL2.Exception[] } }): void {
    const exceptions = response.Exceptions?.Exception;
    if (exceptions?.length) throw new Error(exceptions.map(exception => normalizeException(exception).Message).join("; "));
}

function toError(error: unknown): Error {
    if (error instanceof Error && "error" in error && "suppressed" in error) {
        const previous = toError(error.suppressed);
        const cleanup = toError(error.error);
        return new AggregateError([previous, cleanup], `${previous.message}; cursor cleanup failed: ${cleanup.message}`);
    }
    return error instanceof Error ? error : new Error(String(error));
}

function httpURL(value: string, name: string): string {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error(`${name} must use HTTP or HTTPS`);
    return value;
}

export default class HPCCDriver extends AbstractDriver<SQLService, unknown> implements IConnectionDriver {
    declare credentials: HPCCConnection;
    queries = queries;

    protected createService(options: IOptions): SQLService {
        return new SQL2Service(options);
    }

    protected createDFUService(options: IOptions): Pick<DFUService, "DFUFileView"> {
        return new DFUService(options);
    }

    private options(baseUrl: string): IOptions {
        return {
            baseUrl,
            userID: this.credentials.user || this.credentials.username,
            password: this.credentials.password,
            rejectUnauthorized: this.credentials.rejectUnauthorized ?? true,
            timeoutSecs: this.credentials.connectionTimeout ?? 60
        };
    }

    public async open(): Promise<SQLService> {
        if (!this.connection) {
            this.connection = (async () => {
                positiveInteger(this.credentials.fetchSize, 100, "fetchSize");
                positiveInteger(this.credentials.previewLimit, 1000, "previewLimit");
                const service = this.createService(this.options(httpURL(this.credentials.sqlUrl, "sqlUrl")));
                await service.Ping({});
                return service;
            })();
        }
        try {
            return await this.connection;
        } catch (error) {
            this.connection = undefined;
            throw error;
        }
    }

    public async close(): Promise<void> {
        this.connection = undefined;
    }

    public query: AbstractDriver<SQLService, unknown>["query"] = async (input, opt = {}) => {
        const results: NSDatabase.IResult[] = [];
        for (const { sql } of splitStatements(String(input))) {
            const result = this.newResult(sql, opt);
            try {
                await this.executeStatement(await this.open(), result, positiveInteger(this.credentials.previewLimit, 1000, "previewLimit"));
            } catch (error) {
                result.error = true;
                result.rawError = toError(error);
                result.messages.push({ date: new Date(), message: result.rawError.message });
            }
            results.push(result);
        }
        return results;
    };

    private newResult(sql: string, opt: IQueryOptions): NSDatabase.IResult {
        return {
            resultId: randomUUID(),
            requestId: opt.requestId,
            connId: this.getId(),
            query: sql,
            cols: [],
            results: [],
            messages: []
        };
    }

    private async executeStatement(service: SQLService, result: NSDatabase.IResult, limit: number, metadataOnly = false): Promise<WsSQL2.Column[]> {
        await using cursor = await SQLCursor.execute(service, result.query);
        const columns = cursor.response.ResultSetMetadata?.Column ?? [];
        result.cols = columnLabels(columns);
        result.messages.push({ date: new Date(), message: `PrepareMs: ${cursor.response.PrepareMs ?? 0}` });
        let executeMs = 0;
        let truncated = false;
        while (cursor.active && !metadataOnly && result.results.length < limit) {
            const page = await cursor.fetch(
                Math.min(positiveInteger(this.credentials.fetchSize, 100, "fetchSize"), limit - result.results.length)
            );
            const rows = rowsToRecords(page.RowsJSON, result.cols);
            executeMs += page.ExecuteMs ?? 0;
            const remaining = limit - result.results.length;
            result.results.push(...rows.slice(0, remaining));
            truncated = rows.length > remaining || (!page.Complete && result.results.length >= limit);
            if (!page.Complete && rows.length === 0) throw new Error("WsSQL2 returned an empty, incomplete result page");
        }
        if (!metadataOnly) {
            result.messages.push({ date: new Date(), message: `${result.results.length} rows. ExecuteMs: ${executeMs}` });
            if (truncated) result.messages.push({ date: new Date(), message: `Truncated preview at ${limit} rows; add a SQL LIMIT or increase previewLimit to see more.` });
        }
        return columns;
    }

    public async testConnection(): Promise<void> {
        await this.open();
        const [result] = await this.query("SELECT 1", {});
        if (result.error) throw result.rawError;
    }

    public async showRecords(table: NSDatabase.ITable, opt: IQueryOptions & { limit: number; page?: number }): Promise<NSDatabase.IResult[]> {
        // This is a bounded preview, not SQLTools' count/offset pagination.
        return this.query(previewSQL(logicalFileName(table), Math.min(
            positiveInteger(opt.limit, this.credentials.previewLimit ?? 1000, "limit"),
            positiveInteger(this.credentials.previewLimit, 1000, "previewLimit")
        )), opt);
    }

    private async tableColumns(table: NSDatabase.SearchableItem): Promise<NSDatabase.IColumn[]> {
        const name = logicalFileName(table);
        const result = this.newResult(`SELECT * FROM ${hpccScan(name)} LIMIT 0`, {});
        const columns = await this.executeStatement(await this.open(), result, 0, true);
        return columnsToItems(columns, fileToTable({ Name: name }));
    }

    public async getDefinitionForItem({ item }: Arg0<IConnectionDriver["getDefinitionForItem"]>): Promise<string> {
        if (item.type !== ContextValue.TABLE) return "-- Definitions are only available for HPCC logical files";
        const name = logicalFileName(item);
        const comment = (text: string) => text.replace(/[\r\n]+/g, " ");
        let columnLines: string[];
        try {
            const columns = await this.tableColumns(item);
            columnLines = ["-- Columns:", ...columns.map(column => `--   ${comment(`${column.label} ${column.dataType}`.trim())}`)];
        } catch (error) {
            columnLines = [`-- Columns unavailable: ${toError(error).message.split(/\r?\n/)[0]}`];
        }
        return [
            `-- HPCC logical file: ${comment(name)}`,
            ...columnLines,
            `${previewSQL(name, positiveInteger(this.credentials.previewLimit, 1000, "previewLimit"))};`
        ].join("\n");
    }

    public async getInsertQuery({ item }: Arg0<IConnectionDriver["getInsertQuery"]>): Promise<string> {
        return `-- INSERT is not supported: HPCC logical file ${logicalFileName(item).replace(/[\r\n]+/g, " ")} is read-only through WsSQL2`;
    }

    public async getChildrenForItem({ item, parent }: Arg0<IConnectionDriver["getChildrenForItem"]>): Promise<MConnectionExplorer.IChildItem[]> {
        // SQLTools "Generate Insert Query" asks for a synthetic column group of the selected table.
        if (item.type === ContextValue.RESOURCE_GROUP && item.childType === ContextValue.COLUMN && parent?.type === ContextValue.TABLE) {
            return this.tableColumns(parent);
        }
        switch (item.type) {
            case ContextValue.CONNECTION:
            case ContextValue.CONNECTED_CONNECTION:
                return [{
                    label: this.credentials.eclWatchUrl ? "Logical Files" : "Set eclWatchUrl to browse logical files",
                    type: ContextValue.RESOURCE_GROUP,
                    childType: this.credentials.eclWatchUrl ? ContextValue.TABLE : ContextValue.NO_CHILD,
                    iconId: "folder",
                    database: "",
                    schema: ""
                }];
            case ContextValue.RESOURCE_GROUP:
                return this.logicalFiles(item.schema || "");
            case ContextValue.TABLE:
                return this.tableColumns(item);
            default:
                return [];
        }
    }

    private async logicalFiles(scope: string): Promise<MConnectionExplorer.IChildItem[]> {
        if (!this.credentials.eclWatchUrl) throw new Error("Set eclWatchUrl to browse logical files");
        const service = this.createDFUService(this.options(httpURL(this.credentials.eclWatchUrl, "eclWatchUrl")));
        const response = await service.DFUFileView({ Scope: scope, IncludeSuperOwner: true });
        checkExceptions(response);
        return logicalFileChildren(response.DFULogicalFiles?.DFULogicalFile ?? [], scope);
    }

    public async searchItems(): Promise<NSDatabase.SearchableItem[]> {
        return [];
    }
}
