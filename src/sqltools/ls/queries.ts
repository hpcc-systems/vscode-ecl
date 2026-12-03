import type { IBaseQueries } from "@sqltools/types";
import { hpccScan, logicalFileName, previewSQL } from "./mapping";

const unsupported = () => { throw new Error("Use the Logical Files explorer; SQL catalog queries are not supported by WsSQL2"); };

const queries: IBaseQueries = {
    fetchRecords: ({ table, limit }) => previewSQL(logicalFileName(table), limit),
    describeTable: table => `DESCRIBE SELECT * FROM ${hpccScan(logicalFileName(table))}`,
    fetchColumns: unsupported,
    fetchTables: unsupported,
    countRecords: unsupported,
    searchTables: unsupported,
    searchColumns: unsupported
};

export default queries;
