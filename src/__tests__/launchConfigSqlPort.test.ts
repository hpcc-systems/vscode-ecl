import { describe, expect, it, vi } from "vitest";
import type { LaunchRequestArguments } from "../debugger/launchRequestArguments";

const mocks = vi.hoisted(() => ({ configurations: [] as LaunchRequestArguments[] }));

vi.mock("vscode", () => ({
    workspace: {
        getConfiguration: () => ({
            inspect: () => ({ workspaceValue: mocks.configurations }),
            get: () => undefined
        })
    }
}));
vi.mock("../ecl/clientTools", () => ({ showEclStatus: vi.fn() }));
vi.mock("../util/localize", () => ({ default: (text: string) => text }));
vi.mock("../util/fs", () => ({ readFile: vi.fn() }));
vi.mock("../telemetry", () => ({ reporter: {} }));
vi.mock("../ecl/util", () => ({
    formatWorkunitURL: vi.fn(),
    formatResultURL: vi.fn(),
    formatLogicalFileURL: vi.fn(),
    setLegacyStub: vi.fn()
}));
vi.mock("../util/credentialManager", () => ({ credentialManager: {} }));

import { LaunchConfig, launchConfigurations } from "../hpccplatform/launchConfig";
import { sqlBaseUrl } from "../sql/endpoint";

describe("active launch configuration WsSQL2 port", () => {
    it.each([
        ["http", undefined, 8510],
        ["https", undefined, 18510],
        ["http", 9000, 9000],
        ["https", 19000, 19000]
    ] as const)("honors %s sqlPort %s", (protocol, sqlPort, expectedPort) => {
        mocks.configurations = [{
            name: "test",
            type: "ecl",
            request: "launch",
            protocol,
            serverAddress: "localhost",
            port: 8010,
            targetCluster: "hthor",
            path: "",
            ...(sqlPort === undefined ? {} : { sqlPort })
        }];
        launchConfigurations(true);
        const config = new LaunchConfig("test");
        expect(config.sqlPort).toBe(sqlPort);
        expect(sqlBaseUrl(config)).toBe(`${protocol}://localhost:${expectedPort}/`);
        expect(config.port).toBe(8010);
    });
});
