// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { IConnection, IExtension, IExtensionPlugin } from "@sqltools/types";

const mocks = vi.hoisted(() => ({
    getExtension: vi.fn(),
    onDidChange: vi.fn(),
    onDidChangeConfiguration: vi.fn(),
    showErrorMessage: vi.fn(),
    currentLaunchConfig: undefined as unknown,
    launchConfigPresets: vi.fn(),
    launchConfigFor: vi.fn(),
    refreshLaunchConfigurations: vi.fn(),
    sqltoolsConnections: [] as Record<string, unknown>[],
    workspaceSqltoolsConnections: undefined as Record<string, unknown>[] | undefined
}));
vi.mock("vscode", () => ({
    extensions: { getExtension: mocks.getExtension, onDidChange: mocks.onDidChange },
    window: { showErrorMessage: mocks.showErrorMessage },
    workspace: {
        getConfiguration: vi.fn(() => ({
            inspect: vi.fn(() => ({
                globalValue: mocks.sqltoolsConnections,
                workspaceValue: mocks.workspaceSqltoolsConnections
            })),
            update: vi.fn(async (_key, value, target) => {
                if (target === 2) {
                    mocks.workspaceSqltoolsConnections = value;
                } else {
                    mocks.sqltoolsConnections = value;
                }
            })
        })),
        onDidChangeConfiguration: mocks.onDidChangeConfiguration
    },
    ConfigurationTarget: { Global: 1, Workspace: 2 }
}));
vi.mock("../util/localize", () => ({
    default: (key: string, value: string) => key.replace("{0}", value)
}));
vi.mock("../sqltools/launchConfig", () => ({
    launchConfigPresets: mocks.launchConfigPresets,
    launchConfigFor: mocks.launchConfigFor,
    refreshLaunchConfigurations: mocks.refreshLaunchConfigurations
}));
import { activate } from "../sqltools/main";

function fixture() {
    let change: () => void = () => undefined;
    let configurationChange: (event: vscode.ConfigurationChangeEvent) => void = () => undefined;
    mocks.onDidChange.mockImplementation(callback => {
        change = callback;
        return { dispose() {} };
    });
    mocks.onDidChangeConfiguration.mockImplementation(callback => {
        configurationChange = callback;
        return { dispose() {} };
    });
    const resources = new Map<string, unknown>();
    const sendRequest = vi.fn(async () => undefined);
    const registerPlugin = vi.fn();
    const api = { resourcesMap: () => resources, client: { sendRequest }, registerPlugin } as IExtension;
    const sqltools = { activate: vi.fn(async () => api) };
    const subscriptions: vscode.Disposable[] = [];
    const context = {
        extension: { id: "hpcc-systems.ecl" },
        asAbsolutePath: (path: string) => `root/${path}`,
        subscriptions
    } as vscode.ExtensionContext;
    return {
        context,
        sqltools,
        api,
        registerPlugin,
        resources,
        sendRequest,
        change: () => change(),
        configurationChange: () => configurationChange({ affectsConfiguration: section => section === "launch" } as vscode.ConfigurationChangeEvent)
    };
}

describe("optional SQLTools registration", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.currentLaunchConfig = undefined;
        mocks.sqltoolsConnections = [];
        mocks.workspaceSqltoolsConnections = undefined;
        mocks.launchConfigPresets.mockReturnValue([{
            name: "production",
            sqlUrl: "https://hpcc.example.com:18510",
            eclWatchUrl: "https://hpcc.example.com:18010",
            user: "alice",
            rejectUnauthorized: false,
            connectionTimeout: 30,
            scope: "global"
        }]);
        mocks.launchConfigFor.mockImplementation(name => name === "production" ? mocks.currentLaunchConfig : undefined);
    });

    it("exports aliases and hooks without SQLTools installed, then registers on installation", async () => {
        const f = fixture();
        const exported = activate(f.context);
        expect(exported.driverAliases).toEqual([{ displayName: "HPCC Systems (WsSQL2)", value: "HPCC SQL" }]);
        expect(mocks.showErrorMessage).not.toHaveBeenCalled();
        expect(f.registerPlugin).not.toHaveBeenCalled();
        mocks.getExtension.mockReturnValue(f.sqltools);
        f.change();
        await vi.waitFor(() => expect(f.registerPlugin).toHaveBeenCalledOnce());
        const plugin: IExtensionPlugin = f.registerPlugin.mock.calls[0][0];
        await plugin.register(f.api);
        expect(f.sendRequest).toHaveBeenCalledWith("ls/RegisterPlugin", { path: "root/dist/sqltools-plugin.js" });
        const schemaPath = f.resources.get("driver/HPCC SQL/connection-schema") as string;
        expect(schemaPath).toBe("root/sqltools/connection.schema.json");
        expect(f.resources.get("driver/HPCC SQL/extension-id")).toBe("hpcc-systems.ecl");
        await vi.waitFor(() => expect(mocks.sqltoolsConnections).toHaveLength(1));
        expect(mocks.sqltoolsConnections[0]).toMatchObject({
            name: "HPCC: production",
            driver: "HPCC SQL",
            username: "alice",
            sqlUrl: "https://hpcc.example.com:18510",
            eclWatchUrl: "https://hpcc.example.com:18010",
            eclLaunchConfig: "production",
            askForPassword: false,
            rejectUnauthorized: false
        });
        expect(mocks.sqltoolsConnections[0]).not.toHaveProperty("password");
        f.change();
        await Promise.resolve();
        expect(f.registerPlugin).toHaveBeenCalledOnce();
    });

    it("does not wait for SQLTools activation or register twice while activation is pending", async () => {
        const f = fixture();
        let finish!: (value: IExtension) => void;
        f.sqltools.activate.mockReturnValue(new Promise(resolve => { finish = resolve; }));
        mocks.getExtension.mockReturnValue(f.sqltools);
        expect(activate(f.context).driverAliases).toHaveLength(1);
        f.change();
        expect(f.sqltools.activate).toHaveBeenCalledOnce();
        finish(f.api);
        await vi.waitFor(() => expect(f.registerPlugin).toHaveBeenCalledOnce());
    });

    it("reports activation and language-server registration failures without blocking ECL", async () => {
        const f = fixture();
        const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
        mocks.getExtension.mockReturnValue(f.sqltools);
        f.sqltools.activate.mockRejectedValueOnce(new Error("disabled"));
        expect(activate(f.context).driverAliases).toHaveLength(1);
        await vi.waitFor(() => expect(mocks.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("disabled")));
        f.change();
        await vi.waitFor(() => expect(f.registerPlugin).toHaveBeenCalledOnce());
        f.sendRequest.mockRejectedValueOnce(new Error("LS failed"));
        await expect(f.registerPlugin.mock.calls[0][0].register(f.api)).rejects.toThrow("LS failed");
        log.mockRestore();
    });

    it("does not register after disposal", async () => {
        const f = fixture();
        activate(f.context);
        f.context.subscriptions.forEach(d => d.dispose());
        mocks.getExtension.mockReturnValue(f.sqltools);
        f.change();
        expect(f.sqltools.activate).not.toHaveBeenCalled();
    });

    it("synchronizes changed and removed launch profiles without replacing unrelated SQLTools connections", async () => {
        mocks.sqltoolsConnections = [
            { name: "manual", driver: "PostgreSQL", username: "bob" },
            { name: "removed", driver: "HPCC SQL", eclLaunchConfig: "removed" },
            {
                name: "production",
                driver: "HPCC SQL",
                server: "",
                database: "",
                sqlUrl: "http://old.example.com",
                previewLimit: 50,
                password: "must-not-be-saved"
            }
        ];
        const f = fixture();
        mocks.getExtension.mockReturnValue(f.sqltools);
        activate(f.context);
        await vi.waitFor(() => expect(mocks.sqltoolsConnections.some(connection => connection.name === "HPCC: production")).toBe(true));
        expect(mocks.sqltoolsConnections[0]).toEqual({ name: "manual", driver: "PostgreSQL", username: "bob" });
        expect(mocks.sqltoolsConnections[1]).toMatchObject({
            name: "production",
            sqlUrl: "http://old.example.com",
            password: "must-not-be-saved"
        });
        expect(mocks.sqltoolsConnections[2]).toMatchObject({
            name: "HPCC: production",
            sqlUrl: "https://hpcc.example.com:18510",
        });
        expect(mocks.sqltoolsConnections[2]).not.toHaveProperty("password");

        mocks.launchConfigPresets.mockReturnValue([
            {
                name: "production",
                sqlUrl: "https://hpcc-new.example.com:18510",
                eclWatchUrl: "https://hpcc-new.example.com:18010",
                user: "alice",
                rejectUnauthorized: true,
                connectionTimeout: 45,
                scope: "global"
            },
            {
                name: "test",
                sqlUrl: "http://test.example.com:8510",
                eclWatchUrl: "http://test.example.com:8010",
                user: "tester",
                rejectUnauthorized: true,
                connectionTimeout: 60,
                scope: "global"
            }
        ]);
        f.configurationChange();
        await vi.waitFor(() => expect(mocks.sqltoolsConnections).toHaveLength(4));
        expect(mocks.refreshLaunchConfigurations).toHaveBeenCalledOnce();
        expect(mocks.sqltoolsConnections.map(connection => connection.name)).toEqual(["manual", "production", "HPCC: production", "HPCC: test"]);
        expect(mocks.sqltoolsConnections[2]).toMatchObject({
            sqlUrl: "https://hpcc-new.example.com:18510",
            user: "alice",
            connectionTimeout: 45
        });
    });

    it("syncs launch profiles into the workspace list that shadows global SQLTools connections", async () => {
        mocks.sqltoolsConnections = [{ name: "global-manual", driver: "PostgreSQL", username: "global" }];
        mocks.workspaceSqltoolsConnections = [{ name: "workspace-manual", driver: "PostgreSQL", username: "workspace" }];
        const f = fixture();
        mocks.getExtension.mockReturnValue(f.sqltools);
        activate(f.context);

        await vi.waitFor(() => expect(mocks.workspaceSqltoolsConnections).toHaveLength(2));
        expect(mocks.workspaceSqltoolsConnections?.[0]).toEqual({
            name: "workspace-manual",
            driver: "PostgreSQL",
            username: "workspace"
        });
        expect(mocks.workspaceSqltoolsConnections?.[1]).toMatchObject({
            name: "HPCC: production",
            driver: "HPCC SQL",
            sqlUrl: "https://hpcc.example.com:18510",
            eclLaunchConfig: "production"
        });
        expect(mocks.sqltoolsConnections).toHaveLength(2);
        expect(mocks.sqltoolsConnections[0]).toEqual({
            name: "global-manual",
            driver: "PostgreSQL",
            username: "global"
        });
        expect(mocks.sqltoolsConnections[1]).toMatchObject({
            name: "HPCC: production",
            eclLaunchConfig: "production"
        });

        mocks.launchConfigPresets.mockReturnValue([
            {
                name: "production",
                sqlUrl: "https://hpcc-updated.example.com:18510",
                eclWatchUrl: "https://hpcc-updated.example.com:18010",
                user: "alice",
                rejectUnauthorized: true,
                connectionTimeout: 45,
                scope: "global"
            }
        ]);
        f.configurationChange();
        await vi.waitFor(() => expect(mocks.workspaceSqltoolsConnections?.[1]).toMatchObject({
            sqlUrl: "https://hpcc-updated.example.com:18510",
            connectionTimeout: 45
        }));
    });

    it("does not synchronize workspace launch profiles into global SQLTools connections", async () => {
        const globalConnection = { name: "global-managed", driver: "HPCC SQL", eclLaunchConfig: "global-managed" };
        mocks.sqltoolsConnections = [globalConnection];
        mocks.workspaceSqltoolsConnections = [];
        mocks.launchConfigPresets.mockReturnValue([
            {
                name: "global-managed",
                sqlUrl: "https://global.example.com:18510",
                eclWatchUrl: "https://global.example.com:18010",
                user: "global",
                rejectUnauthorized: true,
                connectionTimeout: 60,
                scope: "global"
            },
            {
                name: "workspace-only",
                sqlUrl: "https://workspace.example.com:18510",
                eclWatchUrl: "https://workspace.example.com:18010",
                user: "workspace",
                rejectUnauthorized: true,
                connectionTimeout: 60,
                scope: "workspace"
            }
        ]);
        const f = fixture();
        mocks.getExtension.mockReturnValue(f.sqltools);
        activate(f.context);

        await vi.waitFor(() => {
            expect(mocks.sqltoolsConnections[0]).toHaveProperty("sqlUrl", "https://global.example.com:18510");
            expect(mocks.workspaceSqltoolsConnections?.map(connection => connection.eclLaunchConfig)).toEqual(["global-managed", "workspace-only"]);
        });
        expect(mocks.sqltoolsConnections.map(connection => connection.eclLaunchConfig)).toEqual(["global-managed"]);
    });

    it("resolves stored passwords for synchronized launch profiles", async () => {
        const getStoredCredentials = vi.fn(async () => ({ password: "ecl-secret" }));
        mocks.currentLaunchConfig = {
            name: "production",
            user: "alice",
            getStoredCredentials
        };
        const exported = activate(fixture().context);
        const connInfo = {
            id: "connection",
            name: "",
            driver: "HPCC SQL",
            username: "",
            eclLaunchConfig: "production"
        } as IConnection;
        const saved = await exported.parseBeforeSaveConnection!({ connInfo });
        expect(saved).toMatchObject({
            name: "HPCC: production",
            sqlUrl: "https://hpcc.example.com:18510",
            eclWatchUrl: "https://hpcc.example.com:18010",
            user: "alice",
            rejectUnauthorized: false,
            connectionTimeout: 30,
            askForPassword: false
        });
        const resolved = await exported.resolveConnection!({ connInfo: saved });
        expect(resolved).toMatchObject({ password: "ecl-secret", isPasswordResolved: true });
        expect(getStoredCredentials).toHaveBeenCalledWith("alice");
    });

});
