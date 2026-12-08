import * as vscode from "vscode";
import type { IDriverExtensionApi, IConnection, IExtension, IExtensionPlugin } from "@sqltools/types";
import { launchConfigFor, launchConfigPresets, refreshLaunchConfigurations } from "./launchConfig";
import type { LaunchConfigPreset } from "./launchConfig";
import localize from "../util/localize";
import { DRIVER_ALIASES } from "./constants";

type HPCCConnection = IConnection & { eclLaunchConfig?: string, sqlUrl?: string, eclWatchUrl?: string, user?: string };

function launchConfigConnectionName(preset: LaunchConfigPreset): string {
    return `HPCC: ${preset.name}`;
}

function selectedLaunchConfig(connInfo: HPCCConnection): { config: ReturnType<typeof launchConfigFor>, preset?: LaunchConfigPreset } {
    const presets = launchConfigPresets();
    const preset = presets.find(item => item.name === connInfo.eclLaunchConfig);
    const config = preset && launchConfigFor(preset.name);
    return { config, preset };
}

async function withLaunchConfigDefaults(connInfo: IConnection): Promise<IConnection> {
    const hpccConnection = connInfo as HPCCConnection;
    const { preset } = selectedLaunchConfig(hpccConnection);
    if (preset) {
        return {
            ...connInfo,
            name: connInfo.name || launchConfigConnectionName(preset),
            sqlUrl: hpccConnection.sqlUrl || preset.sqlUrl,
            eclWatchUrl: hpccConnection.eclWatchUrl || preset.eclWatchUrl,
            user: hpccConnection.user || hpccConnection.username || preset.user,
            rejectUnauthorized: connInfo.rejectUnauthorized ?? preset.rejectUnauthorized,
            connectionTimeout: connInfo.connectionTimeout ?? preset.connectionTimeout,
            askForPassword: false
        };
    }
    return connInfo;
}

async function launchCredentials(connInfo: IConnection) {
    const hpccConnection = connInfo as HPCCConnection;
    const { config } = selectedLaunchConfig(hpccConnection);
    if (config) {
        const user = hpccConnection.user || hpccConnection.username;
        return user === config.user ? config.getStoredCredentials(user) : undefined;
    }
    return undefined;
}

async function forConnectionEdit(connInfo: IConnection): Promise<IConnection> {
    const updated = await withLaunchConfigDefaults(connInfo);
    if (!updated.password) {
        const credentials = await launchCredentials(updated);
        if (credentials?.password) updated.password = credentials.password;
    }
    return updated;
}

async function forConnectionSave(connInfo: IConnection): Promise<IConnection> {
    const updated = await withLaunchConfigDefaults(connInfo);
    if (updated.password) {
        const credentials = await launchCredentials(updated);
        if (credentials?.password === updated.password) delete updated.password;
    }
    return updated;
}

async function resolveConnection(connInfo: IConnection): Promise<IConnection> {
    const updated = await withLaunchConfigDefaults(connInfo);
    if (updated.password) return updated;
    const credentials = await launchCredentials(updated);
    return credentials?.password
        ? { ...updated, password: credentials.password, isPasswordResolved: true }
        : updated;
}

function launchConfigChanged(event: vscode.ConfigurationChangeEvent, syncConnections: () => Promise<void>, reportError: (error: unknown) => void): void {
    if (event.affectsConfiguration("launch")) {
        refreshLaunchConfigurations();
        void syncConnections().catch(reportError);
    }
}

function connectionId(connection: IConnection): string {
    if (typeof connection.id === "string" && connection.id) return connection.id;
    const parts: (string | number | undefined)[] = [connection.name, connection.driver];
    if (connection.connectString) {
        parts.push(connection.connectString);
    } else {
        parts.push(connection.server, connection.database);
    }
    return parts.join("|").replace(/\./g, ":").replace(/\//g, "\\");
}

function connectionForPreset(preset: LaunchConfigPreset, existing?: HPCCConnection): HPCCConnection {
    const connection: HPCCConnection = {
        ...existing,
        id: "",
        name: launchConfigConnectionName(preset),
        driver: DRIVER_ALIASES[0].value,
        server: "",
        database: "",
        connectString: undefined,
        username: preset.user,
        user: preset.user,
        isConnected: false,
        isActive: false,
        sqlUrl: preset.sqlUrl,
        eclWatchUrl: preset.eclWatchUrl,
        eclLaunchConfig: preset.name,
        askForPassword: false,
        rejectUnauthorized: preset.rejectUnauthorized,
        connectionTimeout: preset.connectionTimeout
    };
    delete connection.password;
    return connection;
}

function syncConnectionList(existing: HPCCConnection[], presets: LaunchConfigPreset[]): HPCCConnection[] {
    const managed = existing.filter(connection => connection.eclLaunchConfig);
    const unmanaged = existing.filter(connection => !connection.eclLaunchConfig);
    const synced = presets.map(preset => {
        const previous = managed.find(connection => connection.eclLaunchConfig === preset.name) ??
            unmanaged.find(connection => connectionId(connection) === connectionId(connectionForPreset(preset)));
        return { previous, connection: connectionForPreset(preset, previous) };
    });
    const adopted = new Set(synced.map(item => item.previous).filter((connection): connection is HPCCConnection => !!connection));
    return [
        ...unmanaged.filter(connection => !adopted.has(connection)),
        ...synced.map(item => item.connection)
    ];
}

export function activate(context: vscode.ExtensionContext): IDriverExtensionApi {
    let registered: vscode.Extension<IExtension> | undefined;
    let registering = false;
    let syncingConnections = false;
    let syncRequested = false;
    let disposed = false;
    const reportError = (error: unknown) => {
        console.error("SQLTools driver registration failed", error);
        void vscode.window.showErrorMessage(localize("Unable to register the HPCC SQLTools driver: {0}", error instanceof Error ? error.message : String(error)));
    };
    const reportSyncError = (error: unknown) => {
        console.error("SQLTools launch configuration synchronization failed", error);
        void vscode.window.showErrorMessage(localize("Unable to synchronize ECL launch configurations with SQLTools: {0}", error instanceof Error ? error.message : String(error)));
    };
    const syncConnections = async (): Promise<void> => {
        syncRequested = true;
        if (syncingConnections) return;

        syncingConnections = true;
        try {
            do {
                syncRequested = false;
                if (disposed) return;
                const sqltools = vscode.extensions.getExtension("mtxr.sqltools");
                if (!sqltools) return;
                await sqltools.activate();
                if (disposed) return;

                const settings = vscode.workspace.getConfiguration("sqltools");
                const configured = settings.inspect<HPCCConnection[]>("connections");
                const presets = launchConfigPresets();
                const globalConnections = configured?.globalValue ?? [];
                const syncedGlobalConnections = syncConnectionList(globalConnections, presets.filter(preset => preset.scope === "global"));
                if (JSON.stringify(globalConnections) !== JSON.stringify(syncedGlobalConnections)) {
                    await settings.update("connections", syncedGlobalConnections, vscode.ConfigurationTarget.Global);
                }

                const workspaceConnections = configured?.workspaceValue;
                if (workspaceConnections) {
                    const syncedWorkspaceConnections = syncConnectionList(workspaceConnections, presets);
                    if (JSON.stringify(workspaceConnections) !== JSON.stringify(syncedWorkspaceConnections)) {
                        await settings.update("connections", syncedWorkspaceConnections, vscode.ConfigurationTarget.Workspace);
                    }
                }
            } while (syncRequested);
        } finally {
            syncingConnections = false;
        }
    };
    const plugin: IExtensionPlugin = {
        extensionId: context.extension.id,
        name: "HPCC SQL",
        type: "driver",
        async register(extension) {
            try {
                for (const { value } of DRIVER_ALIASES) {
                    const resources = extension.resourcesMap();
                    resources.set(`driver/${value}/extension-id`, context.extension.id);
                    resources.set(`driver/${value}/icons`, {
                        default: context.asAbsolutePath("resources/sqltools/default.png"),
                        active: context.asAbsolutePath("resources/sqltools/active.png"),
                        inactive: context.asAbsolutePath("resources/sqltools/inactive.png")
                    });
                    resources.set(`driver/${value}/connection-schema`, context.asAbsolutePath("sqltools/connection.schema.json"));
                    resources.set(`driver/${value}/ui-schema`, context.asAbsolutePath("sqltools/ui.schema.json"));
                }
                await extension.client.sendRequest("ls/RegisterPlugin", { path: context.asAbsolutePath("dist/sqltools-plugin.js") });
            } catch (error) {
                registered = undefined;
                throw error;
            }
        }
    };
    const register = async () => {
        const sqltools = vscode.extensions.getExtension<IExtension>("mtxr.sqltools");
        if (disposed || registering || !sqltools || registered === sqltools) return;
        registering = true;
        try {
            const api = await sqltools.activate();
            if (!disposed) {
                registered = sqltools;
                api.registerPlugin(plugin);
                void syncConnections().catch(reportSyncError);
            }
        } catch (error) {
            registered = undefined;
            reportError(error);
        } finally {
            registering = false;
        }
    };
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(event => launchConfigChanged(event, syncConnections, reportSyncError)),
        vscode.extensions.onDidChange(() => { void register(); }),
        { dispose() { disposed = true; } }
    );
    // SQLTools may itself be waiting for our activation while discovering drivers.
    void register();
    return {
        driverName: DRIVER_ALIASES[0].displayName,
        driverAliases: DRIVER_ALIASES,
        parseBeforeSaveConnection: ({ connInfo }) => forConnectionSave(connInfo),
        parseBeforeEditConnection: ({ connInfo }) => forConnectionEdit(connInfo),
        resolveConnection: ({ connInfo }) => resolveConnection(connInfo)
    };
}
