// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ContextValue } from "@sqltools/types";
import { columnLabels, columnsToItems, fileToTable, hpccScan, logicalFileChildren, logicalFileName, positiveInteger, previewSQL, rowsToRecords } from "../sqltools/ls/mapping";
import queries from "../sqltools/ls/queries";

describe("SQLTools mappings", () => {
    it("escapes logical names as SQL literals, not identifiers", () => {
        expect(hpccScan("scope::O'Brien")).toBe("hpcc_scan('scope::O''Brien')");
        expect(previewSQL("x'); DROP TABLE t; --", 25)).toBe("SELECT * FROM hpcc_scan('x''); DROP TABLE t; --') LIMIT 25");
        expect(() => hpccScan("")).toThrow();
        expect(() => hpccScan("x\0")).toThrow();
        expect(() => previewSQL("x", -1)).toThrow();
    });

    it("preserves duplicate/unnamed columns and arbitrary JSON values", () => {
        const labels = columnLabels([{ ColumnLabel: "a" }, { ColumnLabel: "a" }, {}, { ColumnLabel: "__proto__" }]);
        expect(labels).toEqual(["a", "a_2", "column3", "__proto__"]);
        const [record] = rowsToRecords('[[null,{"x":1},[2],"value"]]', labels);
        expect(record).toEqual({ a: null, a_2: { x: 1 }, column3: [2], ["__proto__"]: "value" });
        expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
    });

    it("rejects malformed or mismatched rows instead of losing data", () => {
        for (const json of ["{}", "[{}]", "[[1,2]]", "not-json"]) {
            expect(() => rowsToRecords(json, ["a"])).toThrow();
        }
        expect(rowsToRecords(undefined, ["a"])).toEqual([]);
    });

    it("maps files and columns into SQLTools explorer items", () => {
        const table = fileToTable({ Name: "scope::file" });
        expect(table).toMatchObject({ label: "scope::file", type: ContextValue.TABLE, childType: ContextValue.COLUMN, isView: false });
        expect(columnsToItems([{ ColumnLabel: "id", ColumnTypeName: "BIGINT", Precision: 19 }], table)).toEqual([
            expect.objectContaining({ label: "id", dataType: "BIGINT", size: 19, table, type: ContextValue.COLUMN, childType: ContextValue.NO_CHILD })
        ]);
        expect(() => fileToTable({})).toThrow("without a name");
        expect(fileToTable({ Name: "scope::$x}" }).snippet).toBe("hpcc_scan('scope::\\$x\\}')");
    });

    it("validates limits and builds show/describe queries", () => {
        expect(positiveInteger(undefined, 100, "limit")).toBe(100);
        for (const value of [0, -1, 1.5, Infinity, NaN, 0x100000000]) {
            expect(() => positiveInteger(value, 100, "limit")).toThrow("limit");
        }
        const table = fileToTable({ Name: "scope::O'Brien" });
        expect(String(queries.fetchRecords({ table, limit: 5, offset: 0 }))).toBe("SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 5");
        expect(String(queries.describeTable(table))).toBe("DESCRIBE SELECT * FROM hpcc_scan('scope::O''Brien')");
    });

    it.each([
        ["scope::${1:field}", "hpcc_scan('scope::\\${1:field\\}')"],
        ["scope::$0}", "hpcc_scan('scope::\\$0\\}')"],
        ["scope::O'Brien\\$0}", String.raw`hpcc_scan('scope::O''Brien\\\$0\}')`]
    ])("escapes snippet metacharacters without altering SQL escaping: %s", (name, snippet) => {
        expect(fileToTable({ Name: name }).snippet).toBe(snippet);
    });

    it("groups nested scopes, sorts folders before files, and preserves full names", () => {
        const files = [
            { Name: "scope::nested::b" }, { Name: "scope::nested::a" },
            { Name: "scope::O'Brien" }, { Name: "scope" }, { Name: "other::a" },
            { Name: "::root.json" }, { Name: "scope::nested::a" }
        ];
        const root = logicalFileChildren(files);
        expect(root.map(item => [item.label, item.type])).toEqual([
            ["other", ContextValue.RESOURCE_GROUP], ["scope", ContextValue.RESOURCE_GROUP],
            ["root.json", ContextValue.TABLE], ["scope", ContextValue.TABLE]
        ]);
        const scope = logicalFileChildren(files, "scope");
        expect(scope.map(item => item.label)).toEqual(["nested", "O'Brien"]);
        expect(scope[0]).toMatchObject({ schema: "scope::nested", iconId: "folder" });
        const nested = logicalFileChildren(files, scope[0].schema);
        expect(nested.map(item => item.label)).toEqual(["a", "b"]);
        expect(logicalFileName(nested[0])).toBe("scope::nested::a");
        expect(logicalFileName(root[2])).toBe("::root.json");
        expect(logicalFileChildren(files, "missing")).toEqual([]);
        expect(logicalFileChildren([], "scope")).toEqual([]);
        expect(() => logicalFileChildren([{}])).toThrow("without a name");
    });

    it("maps DFUFileView directory scopes and dot-root files", () => {
        const root = logicalFileChildren([
            { Directory: "scope", isDirectory: true },
            { Name: "::root.json" }
        ], "");
        expect(root.map(item => item.label)).toEqual(["scope", "root.json"]);
        expect(root[0]).toMatchObject({ schema: "scope", type: ContextValue.RESOURCE_GROUP });
        const children = logicalFileChildren([
            { Directory: "scope::nested", isDirectory: true },
            { Name: "scope::file" }
        ], "scope");
        expect(children.map(item => item.label)).toEqual(["nested", "file"]);
        expect(children[0].schema).toBe("scope::nested");
        expect(logicalFileName(children[1])).toBe("scope::file");
        expect(() => logicalFileChildren([{ isDirectory: true }])).toThrow("directory without a scope");
    });

    it("matches ECL Watch responses: relative directories and a literal dot scope", () => {
        const [root] = logicalFileChildren([{ Directory: ".", isDirectory: true }], "");
        expect(root.schema).toBe(".");
        const [file] = logicalFileChildren([{ Name: ".::books.json" }], ".");
        expect(file.label).toBe("books.json");
        expect(logicalFileName(file)).toBe(".::books.json");
        const [nested] = logicalFileChildren([{ Directory: "exampledata", isDirectory: true }], "progguide");
        expect(nested).toMatchObject({ label: "exampledata", schema: "progguide::exampledata" });
        const [keys] = logicalFileChildren([{ Directory: "keys", isDirectory: true }], nested.schema);
        expect(keys.schema).toBe("progguide::exampledata::keys");
    });

    it("uses full logical names in generated queries when leaf labels are shortened", () => {
        const [table] = logicalFileChildren([{ Name: "scope::O'Brien" }], "scope");
        if (table.type !== ContextValue.TABLE) throw new Error("Expected table");
        const metadata = { ...fileToTable({ Name: "scope::O'Brien" }), ...table };
        expect(metadata.label).toBe("O'Brien");
        expect(String(queries.fetchRecords({ table: metadata, limit: 5, offset: 0 }))).toBe("SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 5");
        expect(String(queries.describeTable(metadata))).toBe("DESCRIBE SELECT * FROM hpcc_scan('scope::O''Brien')");
        expect(metadata.snippet).toBe("hpcc_scan('scope::O''Brien')");
    });
});
