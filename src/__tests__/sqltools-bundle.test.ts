// @vitest-environment node
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("loads a self-contained Node bundle without vscode and executes over HTTP", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "hpcc-sqltools-"));
    const requests: { operation: string; auth?: string; body: string }[] = [];
    const server = createServer(async (req, res) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        const operation = req.url!.split("/").pop()!.split(".")[0];
        requests.push({ operation, auth: req.headers.authorization, body });
        const responses: Record<string, unknown> = {
            Ping: { WsSQL2PingResponse: {} },
            ExecuteQuery: {
                ExecuteQueryResponse: {
                    CursorId: "cursor",
                    PrepareMs: 1,
                    ResultSetMetadata: { Column: [{ ColumnLabel: "connected", ColumnTypeName: "INTEGER" }] }
                }
            },
            FetchResultSet: { FetchResultSetResponse: { RowsJSON: "[[1]]", Complete: false, ExecuteMs: 2 } },
            CloseResultSet: { CloseResultSetResponse: { Closed: true } }
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(responses[operation]));
    });
    try {
        const outfile = path.join(directory, "plugin.cjs");
        const built = await build({
            entryPoints: [path.resolve("src/sqltools/ls/plugin.ts")],
            outfile,
            bundle: true,
            platform: "node",
            format: "cjs",
            target: "node20",
            external: ["cpu-features", "*.node"],
            define: { "process.env.PRODUCT": '"ls"' },
            metafile: true
        });
        const inputs = Object.keys(built.metafile!.inputs).map(p => p.replace(/\\/g, "/"));
        expect(inputs.some(p => /^node_modules\/@hpcc-js\/comms\/dist\/node\/index\.(cjs|js)$/.test(p))).toBe(true);
        expect(inputs.some(p => p.includes("@hpcc-js/comms/dist/browser/"))).toBe(false);
        expect(Object.values(built.metafile!.outputs).flatMap(o => o.imports).some(i => i.path === "vscode")).toBe(false);
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing HTTP listener address");
        const script = `
            const assert = require("node:assert/strict");
            const drivers = new Map();
            require(process.argv[1]).default.register({ getContext: () => ({ drivers }) });
            const Driver = drivers.get("HPCC SQL");
            const driver = new Driver({
                id: "test", name: "test", driver: "HPCC SQL", sqlUrl: process.argv[2],
                user: "test-user", password: "test-password", previewLimit: 1
            }, async () => []);
            (async () => {
                const [result] = await driver.query("SELECT 1 AS connected", { requestId: "test" });
                assert.equal(result.error, undefined);
                assert.deepEqual(result.results, [{ connected: 1 }]);
                assert.ok(result.messages.some(m => m.message.includes("Truncated preview")));
                await driver.close();
            })().catch(error => { console.error(error); process.exitCode = 1; });
        `;
        // The bundle lives outside the repository, so runtime npm dependencies cannot resolve by accident.
        await promisify(execFile)(process.execPath, ["-e", script, outfile, `http://127.0.0.1:${address.port}`]);
        expect(requests.map(r => r.operation)).toEqual(["Ping", "ExecuteQuery", "FetchResultSet", "CloseResultSet"]);
        expect(requests.every(r => r.auth === `Basic ${Buffer.from("test-user:test-password").toString("base64")}`)).toBe(true);
        expect(new URLSearchParams(requests[2].body).get("RowCount")).toBe("1");
    } finally {
        try {
            if (server.listening) {
                server.closeAllConnections();
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 30000);
