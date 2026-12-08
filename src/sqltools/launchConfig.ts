import { LaunchConfig, launchConfigurationOrigin, launchConfigurations, NO_SELECTION } from "../hpccplatform/launchConfig";
import { sqlBaseUrl } from "../sql/endpoint";

export interface LaunchConfigPreset {
    name: string;
    sqlUrl: string;
    eclWatchUrl: string;
    user: string;
    rejectUnauthorized: boolean;
    connectionTimeout: number;
    scope: "global" | "workspace";
}

export function refreshLaunchConfigurations(): void {
    launchConfigurations(true);
}

export function launchConfigFor(name: string): LaunchConfig | undefined {
    if (!name || name === NO_SELECTION || !launchConfigurations().some(config => config.name === name)) {
        return undefined;
    }
    return new LaunchConfig(name);
}

export function launchConfigPresets(): LaunchConfigPreset[] {
    return launchConfigurations()
        .filter(config => config.type === "ecl" && config.name !== NO_SELECTION)
        .map(({ name }) => {
            const config = launchConfigFor(name);
            if (!config || !config.protocol || !config.serverAddress || !config.port) return undefined;
            return {
                name: config.name,
                sqlUrl: sqlBaseUrl(config).replace(/\/$/, ""),
                eclWatchUrl: `${config.protocol}://${config.serverAddress}:${config.port}`,
                user: config.user,
                rejectUnauthorized: config.rejectUnauthorized ?? true,
                connectionTimeout: config.timeoutSecs ?? 60,
                scope: launchConfigurationOrigin(name) ?? "workspace"
            };
        })
        .filter((preset): preset is LaunchConfigPreset => !!preset);
}
