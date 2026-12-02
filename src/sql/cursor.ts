import type { WsSQL2 } from "@hpcc-js/comms";
import { normalizeException } from "./parse";

export interface SQLCursorService {
    ExecuteQuery(request: WsSQL2.ExecuteQueryRequest, abortSignal?: AbortSignal): Promise<WsSQL2.ExecuteQueryResponse>;
    FetchResultSet(request: WsSQL2.FetchResultSetRequest, abortSignal?: AbortSignal): Promise<WsSQL2.FetchResultSetResponse>;
    CloseResultSet(request: WsSQL2.CloseResultSetRequest, abortSignal?: AbortSignal): Promise<WsSQL2.CloseResultSetResponse>;
}

export class SQLCursorError extends Error {
    constructor(readonly exceptions: WsSQL2.Exception[]) {
        super(exceptions.map(exception => normalizeException(exception).Message).join("; "));
    }
}

function checkExceptions(response: { Exceptions?: { Exception?: WsSQL2.Exception[] } }): void {
    const exceptions = response.Exceptions?.Exception;
    if (exceptions?.length) throw new SQLCursorError(exceptions);
}

export class SQLCursor implements AsyncDisposable {
    private constructor(
        private readonly _service: SQLCursorService,
        private _cursorId: string | undefined,
        readonly response: WsSQL2.ExecuteQueryResponse
    ) { }

    static async execute(service: SQLCursorService, sql: string, abortSignal?: AbortSignal): Promise<SQLCursor> {
        const request = { SQLText: sql, IncludeResultSetMetadata: true };
        const response = abortSignal
            ? await service.ExecuteQuery(request, abortSignal)
            : await service.ExecuteQuery(request);
        const cursor = new SQLCursor(service, response.CursorId || undefined, response);
        try {
            checkExceptions(response);
            if (!cursor._cursorId) throw new Error("WsSQL2 response is missing CursorId");
            return cursor;
        } catch (error) {
            try {
                await cursor[Symbol.asyncDispose]();
            } catch (cleanupError) {
                const queryError = error instanceof Error ? error.message : String(error);
                const closeError = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                throw new AggregateError([error, cleanupError], `${queryError}; cursor cleanup failed: ${closeError}`, { cause: cleanupError });
            }
            throw error;
        }
    }

    get active(): boolean {
        return !!this._cursorId;
    }

    async fetch(rowCount: number, abortSignal?: AbortSignal): Promise<WsSQL2.FetchResultSetResponse> {
        if (!this._cursorId) throw new Error("SQL cursor is not active");
        const request = { CursorId: this._cursorId, RowCount: rowCount };
        const response = abortSignal
            ? await this._service.FetchResultSet(request, abortSignal)
            : await this._service.FetchResultSet(request);
        if (response.Complete === true) this._cursorId = undefined;
        checkExceptions(response);
        if (typeof response.Complete !== "boolean") {
            throw new Error("WsSQL2 fetch response is missing Complete");
        }
        return response;
    }

    async [Symbol.asyncDispose](): Promise<void> {
        const cursorId = this._cursorId;
        this._cursorId = undefined;
        if (!cursorId) return;

        const response = await this._service.CloseResultSet({ CursorId: cursorId });
        checkExceptions(response);
        if (response.Closed !== true) throw new Error("WsSQL2 did not confirm cursor closure");
    }
}
