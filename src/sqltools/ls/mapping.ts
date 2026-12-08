import type { WsDfu, WsSQL2 } from "@hpcc-js/comms";
import { ContextValue, type MConnectionExplorer, type NSDatabase } from "@sqltools/types";
import { hpccScan } from "../../util/sql";

export { hpccScan, positiveInteger, previewSQL } from "../../util/sql";

export interface LogicalFileTable extends NSDatabase.ITable {
    logicalName?: string;
}

export function logicalFileName(table: NSDatabase.SearchableItem): string {
    return "logicalName" in table && typeof table.logicalName === "string" ? table.logicalName : table.label;
}

export function columnLabels(columns: WsSQL2.Column[]): string[] {
    const used = new Set<string>();
    return columns.map((column, i) => {
        const base = column.ColumnLabel || `column${i + 1}`;
        let label = base;
        let suffix = 2;
        while (used.has(label)) label = `${base}_${suffix++}`;
        used.add(label);
        return label;
    });
}

export function rowsToRecords(rowsJSON: string | undefined, labels: string[]): Record<string, unknown>[] {
    const rows: unknown = JSON.parse(rowsJSON || "[]");
    if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.length === labels.length)) {
        throw new Error("WsSQL2 RowsJSON must contain arrays matching the result columns");
    }
    return rows.map(row => Object.fromEntries(labels.map((label, i) => [label, row[i]])));
}

export function fileToTable(file: WsDfu.DFULogicalFile): NSDatabase.ITable {
    if (!file.Name) throw new Error("DFUFileView returned a logical file without a name");
    return {
        label: file.Name,
        type: ContextValue.TABLE,
        childType: ContextValue.COLUMN,
        database: "",
        schema: "",
        isView: false,
        iconName: "table",
        // SQLTools treats snippets as SnippetString, so escape its metacharacters.
        snippet: hpccScan(file.Name).replace(/[\\$}]/g, "\\$&")
    };
}

export function logicalFileChildren(files: WsDfu.DFULogicalFile[], scope = ""): MConnectionExplorer.IChildItem[] {
    const folders = new Map<string, MConnectionExplorer.IChildItem>();
    const tables = new Map<string, LogicalFileTable>();
    const prefix = scope ? `${scope}::` : "";
    for (const file of files) {
        const fullName = file.isDirectory ? file.Directory : file.Name;
        if (!fullName) throw new Error(`DFUFileView returned ${file.isDirectory ? "a directory without a scope" : "a logical file without a name"}`);
        const normalized = fullName.replace(/^::/, "");
        const name = file.isDirectory && prefix && !normalized.startsWith(prefix) ? `${prefix}${normalized}` : normalized;
        if (!name.startsWith(prefix)) continue;
        const remainder = name.substring(prefix.length);
        const separator = remainder.indexOf("::");
        if (file.isDirectory || separator >= 0) {
            const label = separator >= 0 ? remainder.substring(0, separator) : remainder;
            const folderScope = `${prefix}${label}`;
            folders.set(folderScope, {
                label,
                schema: folderScope,
                database: "",
                type: ContextValue.RESOURCE_GROUP,
                childType: ContextValue.TABLE,
                iconId: "folder"
            });
        } else {
            tables.set(file.Name, {
                ...fileToTable(file),
                label: remainder,
                logicalName: file.Name
            });
        }
    }
    const byLabel = (left: MConnectionExplorer.IChildItem, right: MConnectionExplorer.IChildItem) => left.label.localeCompare(right.label);
    return [...[...folders.values()].sort(byLabel), ...[...tables.values()].sort(byLabel)];
}

export function columnsToItems(columns: WsSQL2.Column[], table: NSDatabase.ITable): NSDatabase.IColumn[] {
    const labels = columnLabels(columns);
    return columns.map((column, i) => ({
        label: labels[i],
        type: ContextValue.COLUMN,
        childType: ContextValue.NO_CHILD,
        database: table.database,
        schema: table.schema,
        dataType: column.ColumnTypeName || "",
        // WsSQL2 does not report nullability; do not imply a NOT NULL constraint.
        isNullable: true,
        size: column.Precision,
        table,
        iconName: "column"
    }));
}
