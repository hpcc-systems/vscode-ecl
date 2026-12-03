import type { IOptions } from "@hpcc-js/comms";
import type { LaunchRequestArguments } from "../debugger/launchRequestArguments";

export const DEFAULT_SQL_PORT = 8510;
export const DEFAULT_SQL_HTTPS_PORT = 18510;

export function sqlBaseUrl(args: Pick<LaunchRequestArguments, "protocol" | "serverAddress" | "sqlPort">): string {
    const defaultPort = args.protocol === "https" ? DEFAULT_SQL_HTTPS_PORT : DEFAULT_SQL_PORT;
    return `${args.protocol}://${args.serverAddress}:${args.sqlPort ?? defaultPort}/`;
}

export function sqlServiceOptions(args: LaunchRequestArguments, user?: string, password?: string): IOptions {
    return {
        baseUrl: sqlBaseUrl(args),
        userID: user,
        password,
        rejectUnauthorized: args.rejectUnauthorized ?? true,
        timeoutSecs: args.timeoutSecs ?? 60
    };
}
