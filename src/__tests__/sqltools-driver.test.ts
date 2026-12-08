// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { DFUService, IOptions, WsSQL2 } from "@hpcc-js/comms";
import { ContextValue } from "@sqltools/types";
import HPCCDriver, { type HPCCConnection, type SQLService } from "../sqltools/ls/driver";
import { fileToTable } from "../sqltools/ls/mapping";

function fakeService(pages: Partial<WsSQL2.FetchResultSetResponse>[] = [{ RowsJSON: "[[1]]", Complete: true }]) {
    let page = 0;
    return {
        Ping: vi.fn<SQLService["Ping"]>(async () => ({})),
        ExecuteQuery: vi.fn<SQLService["ExecuteQuery"]>(async () => ({
            CursorId: "cursor",
            PrepareMs: 2,
            ResultSetMetadata: { Column: [{ ColumnLabel: "id", ColumnTypeName: "INTEGER" }] }
        })),
        FetchResultSet: vi.fn<SQLService["FetchResultSet"]>(async () => ({ ExecuteMs: 3, ...pages[page++] })),
        CloseResultSet: vi.fn<SQLService["CloseResultSet"]>(async () => ({ Closed: true }))
    };
}

function fixture(overrides: Partial<HPCCConnection> = {}, service = fakeService()) {
    const dfu = { DFUFileView: vi.fn<DFUService["DFUFileView"]>(async () => ({ NumFiles: 0 })) };
    const createSQL = vi.fn((_options: IOptions) => service);
    const createDFU = vi.fn((_options: IOptions) => dfu);
    class TestDriver extends HPCCDriver {
        protected createService = createSQL;
        protected createDFUService = createDFU;
    }
    const driver = new TestDriver({
        id: "conn",
        name: "test",
        driver: "HPCC SQL",
        username: "",
        sqlUrl: "http://localhost:8510",
        fetchSize: 2,
        previewLimit: 3,
        ...overrides
    }, async () => []);
    return { driver, service, dfu, createSQL, createDFU };
}

describe("HPCC SQLTools driver", () => {
    it("pings once, maps results and timings, and reopens after close", async () => {
        const { driver, service, createSQL } = fixture({ user: "alice", password: "prompted", rejectUnauthorized: false });
        const [result] = await driver.query("SELECT 1", { requestId: "request" });
        expect(result).toMatchObject({ connId: "conn", requestId: "request", cols: ["id"], results: [{ id: 1 }], query: "SELECT 1" });
        expect(result.error).toBeUndefined();
        expect(result.messages).toEqual(expect.arrayContaining([
            expect.objectContaining({ message: "PrepareMs: 2" }),
            expect.objectContaining({ message: "1 rows. ExecuteMs: 3" })
        ]));
        expect(service.CloseResultSet).not.toHaveBeenCalled();
        expect(createSQL).toHaveBeenCalledWith(expect.objectContaining({ userID: "alice", password: "prompted", rejectUnauthorized: false }));
        await driver.open();
        expect(service.Ping).toHaveBeenCalledTimes(1);
        await driver.close();
        await driver.open();
        expect(service.Ping).toHaveBeenCalledTimes(2);
    });

    it("bounds fetch sizes, reports truncation, and closes the remaining cursor", async () => {
        const service = fakeService([
            { RowsJSON: "[[1],[2]]", Complete: false },
            { RowsJSON: "[[3]]", Complete: false }
        ]);
        const { driver } = fixture({}, service);
        const [result] = await driver.query("SELECT * FROM x", {});
        expect(result.results).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
        expect(service.FetchResultSet.mock.calls.map(([r]) => r.RowCount)).toEqual([2, 1]);
        expect(result.messages).toContainEqual(expect.objectContaining({ message: expect.stringContaining("Truncated preview at 3") }));
        expect(service.CloseResultSet).toHaveBeenCalledExactlyOnceWith({ CursorId: "cursor" });
        expect(result).not.toHaveProperty("page");
        expect(result).not.toHaveProperty("total");
    });

    it("caps oversized final pages without claiming server pagination", async () => {
        const { driver, service } = fixture({}, fakeService([{ RowsJSON: "[[1],[2],[3],[4]]", Complete: true }]));
        const [result] = await driver.query("SELECT 1", {});
        expect(result.results).toHaveLength(3);
        expect(result.messages).toContainEqual(expect.objectContaining({ message: expect.stringContaining("Truncated") }));
        expect(service.CloseResultSet).not.toHaveBeenCalled();
    });

    it.each([
        { Exceptions: { Exception: [{ Code: "42", Message: "fetch failed" }] } },
        { RowsJSON: "invalid", Complete: false },
        { RowsJSON: "[{}]", Complete: false },
        { RowsJSON: "[]", Complete: false },
        { RowsJSON: "[[1]]" }
    ])("maps fetch errors and always closes live cursors: %j", async page => {
        const { driver, service } = fixture({}, fakeService([page]));
        const [result] = await driver.query("SELECT 1", {});
        expect(result.error).toBe(true);
        expect(result.rawError).toBeInstanceOf(Error);
        expect(result.messages).toContainEqual(expect.objectContaining({ message: result.rawError!.message }));
        expect(service.CloseResultSet).toHaveBeenCalledExactlyOnceWith({ CursorId: "cursor" });
    });

    it("closes a cursor returned alongside ExecuteQuery exceptions", async () => {
        const { driver, service } = fixture();
        service.ExecuteQuery.mockResolvedValue({
            CursorId: "cursor",
            Exceptions: { Exception: [{ Message: '42: {"exception_type":"Binder","exception_message":"bad column"}' }] }
        });
        const [result] = await driver.query("SELECT missing", {});
        expect(result).toMatchObject({ error: true, rawError: expect.objectContaining({ message: "Binder Error: bad column" }) });
        expect(service.FetchResultSet).not.toHaveBeenCalled();
        expect(service.CloseResultSet).toHaveBeenCalledOnce();
    });

    it("retains both query and cleanup failures", async () => {
        const { driver, service } = fixture({}, fakeService([{ Complete: false, RowsJSON: "bad" }]));
        service.CloseResultSet.mockRejectedValue(new Error("close failed"));
        const [result] = await driver.query("SELECT 1", {});
        expect(result.error).toBe(true);
        expect(result.rawError).toBeInstanceOf(AggregateError);
        expect(result.rawError!.message).toContain("close failed");
    });

    it("surfaces unconfirmed cursor closure as an error", async () => {
        const { driver, service } = fixture({}, fakeService([{ Complete: false, RowsJSON: "[[1],[2],[3]]" }]));
        service.CloseResultSet.mockResolvedValue({ Closed: false });
        expect((await driver.query("SELECT 1", {}))[0]).toMatchObject({ error: true, rawError: expect.objectContaining({ message: expect.stringContaining("closure") }) });
    });

    it("does not close a server-released cursor even if final JSON is malformed", async () => {
        const { driver, service } = fixture({}, fakeService([{ Complete: true, RowsJSON: "bad" }]));
        expect((await driver.query("SELECT 1", {}))[0].error).toBe(true);
        expect(service.CloseResultSet).not.toHaveBeenCalled();
    });

    it("splits combined statements, including semicolons in strings and comments", async () => {
        const { driver, service } = fixture();
        service.FetchResultSet.mockResolvedValue({ RowsJSON: "[[1]]", Complete: true });
        const results = await driver.query("SELECT ';'; -- ;\n SELECT 2; /* ignored ; */", {});
        expect(results).toHaveLength(2);
        expect(service.ExecuteQuery.mock.calls.map(([r]) => r.SQLText)).toEqual(["SELECT ';'", "-- ;\n SELECT 2"]);
        expect(new Set(results.map(r => r.resultId)).size).toBe(2);
    });

    it("reports per-statement execution failures and continues", async () => {
        const { driver, service } = fixture();
        service.ExecuteQuery.mockRejectedValueOnce(new Error("transport failed"));
        const results = await driver.query("SELECT bad; SELECT 1", {});
        expect(results[0].error).toBe(true);
        expect(results[1].results).toEqual([{ id: 1 }]);
    });

    it("retries opening after Ping failure and rejects invalid settings", async () => {
        const { driver, service } = fixture();
        service.Ping.mockRejectedValueOnce(new Error("offline"));
        await expect(driver.open()).rejects.toThrow("offline");
        await expect(driver.open()).resolves.toBe(service);
        await expect(fixture({ fetchSize: 0 }).driver.open()).rejects.toThrow("fetchSize");
        await expect(fixture({ sqlUrl: "file:///test" }).driver.open()).rejects.toThrow("HTTP");
    });

    it("tests with Ping and SELECT 1, propagating SQL errors", async () => {
        const { driver, service } = fixture();
        await driver.testConnection();
        expect(service.Ping).toHaveBeenCalledOnce();
        expect(service.ExecuteQuery).toHaveBeenCalledWith({ SQLText: "SELECT 1", IncludeResultSetMetadata: true });
        service.ExecuteQuery.mockRejectedValue(new Error("SQL failed"));
        await expect(driver.testConnection()).rejects.toThrow("SQL failed");
    });

    it("builds safe show-records and describe queries without count queries", async () => {
        const { driver, service } = fixture();
        await driver.showRecords(fileToTable({ Name: "scope::O'Brien" }), { limit: 100 });
        expect(service.ExecuteQuery).toHaveBeenCalledExactlyOnceWith({ SQLText: "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 3", IncludeResultSetMetadata: true });
        service.FetchResultSet.mockResolvedValue({ RowsJSON: "[[1]]", Complete: true });
        await driver.describeTable(fileToTable({ Name: "scope::file" }), {});
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "DESCRIBE SELECT * FROM hpcc_scan('scope::file')", IncludeResultSetMetadata: true });
    });

    it("provides an explorer setup hint when ESP is not configured", async () => {
        const { driver, createDFU } = fixture();
        expect(await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "conn" }), type: ContextValue.CONNECTION } })).toEqual([
            expect.objectContaining({ label: expect.stringContaining("eclWatchUrl"), childType: ContextValue.NO_CHILD })
        ]);
        expect(createDFU).not.toHaveBeenCalled();
    });

    it("loads only the requested scope, starting at empty root, independently of previewLimit", async () => {
        const { driver, dfu, createDFU } = fixture({ eclWatchUrl: "http://localhost:8010" });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope", isDirectory: true }, { Directory: "other", isDirectory: true }] } });
        const items = await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP } });
        expect(items.map(i => i.label)).toEqual(["other", "scope"]);
        expect(dfu.DFUFileView).toHaveBeenCalledExactlyOnceWith({ Scope: "", IncludeSuperOwner: true });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [
            { Directory: "nested", isDirectory: true },
            { Name: "scope::a" }, { Name: "scope::b" }, { Name: "scope::e" }
        ] } });
        const children = await driver.getChildrenForItem({ item: items[1] });
        expect(children.map(i => i.label)).toEqual(["nested", "a", "b", "e"]);
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Name: "scope::nested::c" }, { Name: "scope::nested::d" }] } });
        const nested = await driver.getChildrenForItem({ item: children[0] });
        expect(nested.map(i => i.label)).toEqual(["c", "d"]);
        expect(dfu.DFUFileView.mock.calls.map(([r]) => r)).toEqual([
            { Scope: "", IncludeSuperOwner: true },
            { Scope: "scope", IncludeSuperOwner: true },
            { Scope: "scope::nested", IncludeSuperOwner: true }
        ]);
        expect(createDFU).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: "http://localhost:8010", rejectUnauthorized: true }));
    });

    it("reloads only the expanded scope rather than caching the entire catalog", async () => {
        const { driver, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        const root = { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP };
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope", isDirectory: true }] } });
        const [scope] = await driver.getChildrenForItem({ item: root });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Name: "scope::a" }] } });
        expect((await driver.getChildrenForItem({ item: scope })).map(i => i.label)).toEqual(["a"]);
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Name: "scope::b" }] } });
        expect((await driver.getChildrenForItem({ item: scope })).map(i => i.label)).toEqual(["b"]);
        expect(dfu.DFUFileView.mock.calls.map(([r]) => r.Scope)).toEqual(["", "scope", "scope"]);
    });

    it("propagates scope errors and supports retrying and empty scopes", async () => {
        const { driver, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        const root = { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP };
        dfu.DFUFileView.mockResolvedValueOnce({ Exceptions: { Exception: [{ Message: "no access" }] } });
        await expect(driver.getChildrenForItem({ item: root })).rejects.toThrow("no access");
        dfu.DFUFileView.mockRejectedValueOnce(new Error("offline"));
        await expect(driver.getChildrenForItem({ item: root })).rejects.toThrow("offline");
        dfu.DFUFileView.mockResolvedValueOnce({});
        expect(await driver.getChildrenForItem({ item: root })).toEqual([]);
    });

    it("does not cap immediate children in any scope", async () => {
        const { driver, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope", isDirectory: true }, { Directory: "other", isDirectory: true }] } });
        const [, scope] = await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP } });
        expect(scope.schema).toBe("scope");
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope::nested", isDirectory: true }, { Name: "scope::unmatched" }] } });
        const [nested] = await driver.getChildrenForItem({ item: scope });
        expect(nested.schema).toBe("scope::nested");
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: Array.from({ length: 101 }, (_, i) => ({ Name: `scope::nested::file${i}` })) } });
        expect(await driver.getChildrenForItem({ item: nested })).toHaveLength(101);
    });

    it("does not fetch child scopes when loading the root", async () => {
        const { driver, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope", isDirectory: true }, { Name: "::root.json" }] } });
        const items = await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP } });
        expect(items.map(i => i.label)).toEqual(["scope", "root.json"]);
        expect(dfu.DFUFileView).toHaveBeenCalledExactlyOnceWith({ Scope: "", IncludeSuperOwner: true });
    });

    it("requests the literal dot scope only when its folder is expanded", async () => {
        const { driver, dfu, service } = fixture({ eclWatchUrl: "http://localhost:8010" });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: ".", isDirectory: true }] } });
        const [dot] = await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP } });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Name: ".::books.json" }] } });
        const [file] = await driver.getChildrenForItem({ item: dot });
        expect(file.label).toBe("books.json");
        expect(dfu.DFUFileView.mock.calls.map(([r]) => r.Scope)).toEqual(["", "."]);
        await driver.showRecords({ ...fileToTable({ Name: ".::books.json" }), ...file }, { limit: 1 });
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "SELECT * FROM hpcc_scan('.::books.json') LIMIT 1", IncludeResultSetMetadata: true });
    });

    it("uses full logical names for nested leaf previews, descriptions and columns", async () => {
        const { driver, service, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        service.FetchResultSet.mockResolvedValue({ RowsJSON: "[[1]]", Complete: true });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Directory: "scope", isDirectory: true }] } });
        const [scope] = await driver.getChildrenForItem({ item: { ...fileToTable({ Name: "Logical Files" }), type: ContextValue.RESOURCE_GROUP } });
        dfu.DFUFileView.mockResolvedValueOnce({ DFULogicalFiles: { DFULogicalFile: [{ Name: "scope::O'Brien" }] } });
        const [leaf] = await driver.getChildrenForItem({ item: scope });
        const table = { ...fileToTable({ Name: "scope::O'Brien" }), ...leaf };
        expect(table.label).toBe("O'Brien");
        await driver.showRecords(table, { limit: 2 });
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 2", IncludeResultSetMetadata: true });
        await driver.describeTable(table, {});
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "DESCRIBE SELECT * FROM hpcc_scan('scope::O''Brien')", IncludeResultSetMetadata: true });
        const columns = await driver.getChildrenForItem({ item: leaf });
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 0", IncludeResultSetMetadata: true });
        expect(columns[0]).toMatchObject({ table: expect.objectContaining({ label: "scope::O'Brien" }) });
    });

    it("uses zero-row result metadata for columns and closes without fetching", async () => {
        const { driver, service } = fixture();
        const columns = await driver.getChildrenForItem({ item: fileToTable({ Name: "scope::file" }) });
        expect(columns).toEqual([expect.objectContaining({ label: "id", dataType: "INTEGER" })]);
        expect(service.ExecuteQuery).toHaveBeenCalledWith({ SQLText: "SELECT * FROM hpcc_scan('scope::file') LIMIT 0", IncludeResultSetMetadata: true });
        expect(service.FetchResultSet).not.toHaveBeenCalled();
        expect(service.CloseResultSet).toHaveBeenCalledOnce();
        service.ExecuteQuery.mockResolvedValue({ CursorId: "cursor", Exceptions: { Exception: [{ Message: "no access" }] } });
        await expect(driver.getChildrenForItem({ item: fileToTable({ Name: "private" }) })).rejects.toThrow("no access");
        expect(service.CloseResultSet).toHaveBeenCalledTimes(2);
    });

    function nestedLeaf() {
        return { ...fileToTable({ Name: "scope::O'Brien" }), label: "O'Brien", logicalName: "scope::O'Brien" };
    }

    it("generates a definition query for explorer leaves using full logical names", async () => {
        const { driver, service, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        service.ExecuteQuery.mockResolvedValue({
            CursorId: "cursor",
            ResultSetMetadata: { Column: [{ ColumnLabel: "id", ColumnTypeName: "INTEGER" }, { ColumnLabel: "name\nx", ColumnTypeName: "VARCHAR" }] }
        });
        const definition = await driver.getDefinitionForItem({ item: nestedLeaf() });
        expect(service.ExecuteQuery).toHaveBeenLastCalledWith({ SQLText: "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 0", IncludeResultSetMetadata: true });
        expect(dfu.DFUFileView).not.toHaveBeenCalled();
        expect(definition).toBe([
            "-- HPCC logical file: scope::O'Brien",
            "-- Columns:",
            "--   id INTEGER",
            "--   name x VARCHAR",
            "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 3;"
        ].join("\n"));
    });

    it("still generates a definition query when column metadata is unavailable", async () => {
        const { driver, service } = fixture();
        service.ExecuteQuery.mockResolvedValue({ Exceptions: { Exception: [{ Message: "Binder Error: Unsupported record layout\n\nLINE 1: ..." }] } });
        await expect(driver.getDefinitionForItem({ item: nestedLeaf() })).resolves.toBe([
            "-- HPCC logical file: scope::O'Brien",
            "-- Columns unavailable: Binder Error: Unsupported record layout",
            "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 3;"
        ].join("\n"));
    });

    it("returns table columns for the SQLTools generate-insert column request without browsing scopes", async () => {
        const { driver, dfu } = fixture({ eclWatchUrl: "http://localhost:8010" });
        const columns = await driver.getChildrenForItem({
            item: { type: ContextValue.RESOURCE_GROUP, childType: ContextValue.COLUMN } as never,
            parent: nestedLeaf()
        });
        expect(dfu.DFUFileView).not.toHaveBeenCalled();
        expect(columns).toEqual([expect.objectContaining({ type: ContextValue.COLUMN, label: "id" })]);
        await expect(driver.getInsertQuery({ item: nestedLeaf(), columns: columns as never })).resolves.toMatch(/^-- INSERT is not supported/);
    });
});
