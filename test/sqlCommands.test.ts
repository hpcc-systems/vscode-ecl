// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as vscode from "vscode";

const mocks = vi.hoisted(() => ({
    executeCommand: vi.fn(),
    ping: vi.fn(),
    getStoredCredentials: vi.fn(),
    sessionManager: { session: undefined as any, onDidChangeSession: vi.fn() },
    resolveEditor: vi.fn()
}));

vi.mock("vscode", () => ({
    commands: { executeCommand: mocks.executeCommand, registerCommand: vi.fn(() => ({ dispose() { } })) },
    languages: { createDiagnosticCollection: vi.fn(() => ({ dispose() { } })) },
    workspace: {
        onDidCloseTextDocument: vi.fn(() => ({ dispose() { } })),
        onDidChangeTextDocument: vi.fn(() => ({ dispose() { } }))
    },
    window: { get activeTextEditor() { return mocks.resolveEditor(); } }
}));
vi.mock("@hpcc-js/comms", () => ({
    SQL2Service: class { Ping = mocks.ping; }
}));
vi.mock("../src/hpccplatform/session", () => ({ sessionManager: mocks.sessionManager }));
vi.mock("../src/ecl/eclWatchPanelView", () => ({ eclWatchPanelView: undefined }));
vi.mock("../src/sql/executor", () => ({ SQLRun: vi.fn() }));
vi.mock("../src/util/localize", () => ({ default: (text: string) => text }));

import { SQLCommands } from "../src/sql/main";

const availability = () => mocks.executeCommand.mock.calls
    .filter(([command, key]) => command === "setContext" && key === "ecl.sql.available")
    .map(([, , value]) => value);

const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };

describe("SQL command availability", () => {
    let context: vscode.ExtensionContext;

    beforeEach(() => {
        vi.clearAllMocks();
        context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
        mocks.sessionManager.session = {
            launchRequestArgs: { protocol: "http", serverAddress: "localhost", sqlPort: 8510 },
            getStoredCredentials: mocks.getStoredCredentials
        };
        mocks.sessionManager.onDidChangeSession.mockReturnValue({ dispose() { } });
        mocks.getStoredCredentials.mockResolvedValue({ user: "user", password: "password" });
        mocks.ping.mockResolvedValue({});
    });

    it("disables submit until the initial ping succeeds", async () => {
        let complete!: (response: object) => void;
        mocks.ping.mockReturnValue(new Promise(resolve => complete = resolve));
        SQLCommands.attach(context);
        expect(availability()).toEqual([false]);
        await settle();
        expect(mocks.ping).toHaveBeenCalledOnce();
        expect(availability()).toEqual([false]);
        complete({});
        await settle();
        expect(availability()).toEqual([false, true]);
    });

    it("disables submit immediately on switching environments and keeps it disabled if ping fails", async () => {
        SQLCommands.attach(context);
        await settle();
        mocks.ping.mockRejectedValue(new Error("Service unavailable"));
        mocks.sessionManager.onDidChangeSession.mock.calls[0][0]();
        expect(availability()).toEqual([false, true, false]);
        await settle();
        expect(availability().at(-1)).toBe(false);
    });

    it("ignores a successful ping from the previous environment", async () => {
        let complete!: (response: object) => void;
        mocks.ping.mockReturnValueOnce(new Promise(resolve => complete = resolve));
        SQLCommands.attach(context);
        await settle();
        mocks.ping.mockRejectedValue(new Error("Service unavailable"));
        mocks.sessionManager.onDidChangeSession.mock.calls[0][0]();
        await settle();
        complete({});
        await settle();
        expect(availability()).toEqual([false, false]);
    });

    it("stays disabled without an active environment", async () => {
        mocks.sessionManager.session = undefined;
        SQLCommands.attach(context);
        await settle();
        expect(availability()).toEqual([false]);
        expect(mocks.ping).not.toHaveBeenCalled();
    });

    it("enables submit after switching to an environment with the service", async () => {
        mocks.ping.mockRejectedValueOnce(new Error("Service unavailable"));
        SQLCommands.attach(context);
        await settle();
        mocks.sessionManager.onDidChangeSession.mock.calls[0][0]();
        await settle();
        expect(availability()).toEqual([false, false, true]);
    });

    it("keeps submit disabled when ping returns no response", async () => {
        mocks.ping.mockResolvedValue(undefined);
        SQLCommands.attach(context);
        await settle();
        expect(availability()).toEqual([false]);
    });

    it("pings unauthenticated services without prompting for credentials", async () => {
        mocks.getStoredCredentials.mockResolvedValue(undefined);
        SQLCommands.attach(context);
        await settle();
        expect(mocks.ping).toHaveBeenCalledWith({});
        expect(availability()).toEqual([false, true]);
    });

    it("ignores a pending ping after disposal", async () => {
        let complete!: (response: object) => void;
        mocks.ping.mockReturnValue(new Promise(resolve => complete = resolve));
        SQLCommands.attach(context);
        await settle();
        for (const subscription of context.subscriptions) subscription.dispose();
        complete({});
        await settle();
        expect(availability()).toEqual([false]);
    });

    it("rejects programmatic submission while unavailable", async () => {
        mocks.ping.mockRejectedValue(new Error("Service unavailable"));
        const commands = SQLCommands.attach(context);
        await settle();
        await commands.submit();
        expect(mocks.resolveEditor).not.toHaveBeenCalled();
    });
});