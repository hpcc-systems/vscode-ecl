import { describe, expect, it } from "vitest";
import type { LaunchRequestArguments } from "../debugger/launchRequestArguments";
import { sqlBaseUrl, sqlServiceOptions } from "../sql/endpoint";

describe("WsSQL2 endpoint", () => {
    it.each([
        ["http", undefined, 8510],
        ["https", undefined, 18510],
        ["http", 9000, 9000],
        ["https", 19000, 19000]
    ] as const)("uses %s with sqlPort %s on port %s", (protocol, sqlPort, expectedPort) => {
        const args: LaunchRequestArguments = {
            name: "test",
            type: "ecl",
            request: "launch",
            protocol,
            serverAddress: "localhost",
            port: 8010,
            targetCluster: "hthor",
            path: "",
            ...(sqlPort === undefined ? {} : { sqlPort })
        };
        expect(sqlBaseUrl(args)).toBe(`${protocol}://localhost:${expectedPort}/`);
        expect(sqlServiceOptions(args, "user", "password")).toEqual({
            baseUrl: `${protocol}://localhost:${expectedPort}/`,
            userID: "user",
            password: "password",
            rejectUnauthorized: true,
            timeoutSecs: 60
        });
    });
});
