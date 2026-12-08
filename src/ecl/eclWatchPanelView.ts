import * as vscode from "vscode";
import { send } from "@hpcc-js/comms";
import { hashSum } from "@hpcc-js/util";
import { LaunchRequestArguments } from "../debugger/launchRequestArguments";
import { espUrl, logicalFileUrl, wuDetailsUrl, wuResultUrl } from "../hpccplatform/launchConfig";
import { sessionManager } from "../hpccplatform/session";
import type { Messages } from "../eclwatch/messages";
import type { SQLRange, SQLRunState } from "../sql/types";
import { credentialManager } from "../util/credentialManager";
import localize from "../util/localize";

interface NavigateParams extends LaunchRequestArguments {
    wuid: string;
    resultName?: string;
    logicalFile?: string;
    nodeGroup?: string;
    show: boolean;
}

export interface SqlRunSource {
    readonly runId: string;
    state(): SQLRunState;
    fetchRange(statementId: number, start: number, end: number): Promise<SQLRange>;
    cancel(): Promise<void>;
    onDidUpdate(listener: (state: SQLRunState) => void): { dispose: () => void };
}

export let eclWatchPanelView: ECLWatchPanelView;
export class ECLWatchPanelView implements vscode.WebviewViewProvider {

    public static readonly viewType = "ecl.watch.lite";

    protected _ctx: vscode.ExtensionContext;
    private readonly _extensionUri: vscode.Uri;
    private _webviewView?: vscode.WebviewView;
    private _currParams: NavigateParams;
    private _abortControllers = new Map<number, AbortController>();
    private _mode: "wu" | "sql" = "wu";
    private _sqlRun?: SqlRunSource;
    private _sqlRunListener?: { dispose: () => void };

    private constructor(ctx: vscode.ExtensionContext) {
        this._ctx = ctx;
        this._extensionUri = this._ctx.extensionUri;

        ctx.subscriptions.push(vscode.window.registerWebviewViewProvider(ECLWatchPanelView.viewType, this, {
            webviewOptions: {
                retainContextWhenHidden: false
            }
        }));

        sessionManager.onDidChangeSession(launchRequestArgs => {
            this.navigateTo(launchRequestArgs, undefined, undefined, false);
        });

        vscode.commands.registerCommand("ecl.watch.lite.openECLWatchExternal", async () => {
            if (this._currParams) {
                if (this._currParams.logicalFile) {
                    vscode.env.openExternal(vscode.Uri.parse(await logicalFileUrl(this._currParams, this._currParams.logicalFile, this._currParams.nodeGroup)));
                } else if (this._currParams.resultName === undefined) {
                    vscode.env.openExternal(vscode.Uri.parse(await wuDetailsUrl(this._currParams, this._currParams.wuid)));
                } else {
                    vscode.env.openExternal(vscode.Uri.parse(await wuResultUrl(this._currParams, this._currParams.wuid, this._currParams.resultName)));
                }
            }
        });
    }

    static attach(ctx: vscode.ExtensionContext): ECLWatchPanelView {
        if (!eclWatchPanelView) {
            eclWatchPanelView = new ECLWatchPanelView(ctx);
        }
        return eclWatchPanelView;
    }

    public resolveWebviewView(webviewView: vscode.WebviewView, context: vscode.WebviewViewResolveContext<any>, _token: vscode.CancellationToken) {
        if (this._webviewView === undefined) {

            const handle = webviewView.onDidDispose(() => {
                for (const controller of this._abortControllers.values()) {
                    controller.abort();
                }
                this._abortControllers.clear();
                if (this._webviewView === webviewView) {
                    delete this._webviewView;
                }
                handle.dispose();
            });

        }
        this._webviewView = webviewView;
        this._webviewView.webview.options = {
            enableScripts: true,
            enableCommandUris: true,
            localResourceRoots: [
                this._extensionUri
            ]
        };

        this._webviewView.webview.onDidReceiveMessage(async (message: Messages) => {
            switch (message.command) {
                case "loaded":
                    // A hidden webview can be recreated without resolving the provider again.
                    this._prevHash = undefined;
                    if (this._mode === "sql" && this._sqlRun) {
                        this.postSqlState(this._sqlRun.state());
                    } else if (this._currParams) {
                        this._navigate(this._currParams);
                    } else {
                        this._webviewView.title = this.title();
                        vscode.commands.executeCommand("setContext", "ecl.watch.lite.hasWuid", this.hasTarget());
                    }
                    break;
                case "proxySend":
                    if (message.canAbort) {
                        this._abortControllers.set(message.id, new AbortController());
                    }
                    const cred = await credentialManager.getCredentials(message.params.opts.baseUrl, message.params.opts.userID);
                    const controller = this._abortControllers.get(message.id);
                    const opts = { ...message.params.opts, password: cred?.password };
                    const request = controller ? { ...message.params.request, abortSignal_: controller.signal } : message.params.request;

                    try {
                        const response = await send(opts, message.params.action, request, message.params.responseType, message.params.header);
                        await this._webviewView?.webview.postMessage({
                            command: "proxyResponse",
                            id: message.id,
                            response
                        } as Messages);
                    } catch (error) {
                        await this._webviewView?.webview.postMessage({
                            command: "proxyResponse",
                            id: message.id,
                            error: error instanceof Error ? error.message : String(error)
                        } as Messages);
                    } finally {
                        this._abortControllers.delete(message.id);
                    }
                    break;
                case "proxyCancel":
                    this._abortControllers.get(message.id)?.abort();
                    break;
                case "sqlFetch": {
                    const run = this._sqlRun;
                    try {
                        if (!run || run.runId !== message.runId) {
                            throw new Error(localize("Results are no longer available, please resubmit"));
                        }
                        const range = await run.fetchRange(message.statementId, message.start, message.end);
                        await this._webviewView?.webview.postMessage({ command: "sqlFetchResponse", id: message.id, range } as Messages);
                    } catch (error) {
                        await this._webviewView?.webview.postMessage({
                            command: "sqlFetchResponse",
                            id: message.id,
                            error: error instanceof Error ? error.message : String(error)
                        } as Messages);
                    }
                    break;
                }
                case "sqlCancel":
                    if (this._sqlRun?.runId === message.runId) {
                        await this._sqlRun.cancel();
                    }
                    break;
            }
        });

        if (!this._currParams && context.state) {
            this._currParams = context.state;
        }

        this._webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);
    }

    private _prevHash: string;
    navigateTo(launchRequestArgs: LaunchRequestArguments, wuid: string, resultName?: string, show = true) {
        const { protocol, serverAddress, port, path, user, password, rejectUnauthorized, name, type, targetCluster } = launchRequestArgs;
        if (this._mode === "sql" && !wuid) {
            // Session changes should not replace SQL results.
            return;
        }
        this.releaseSqlRun();
        this._mode = "wu";
        this._navigate({ protocol, serverAddress, port, path, user, password, rejectUnauthorized, name, type, targetCluster, wuid, resultName, show });
    }

    private releaseSqlRun() {
        this._sqlRunListener?.dispose();
        this._sqlRunListener = undefined;
        this._sqlRun = undefined;
    }

    navigateToLogicalFile(launchRequestArgs: LaunchRequestArguments, logicalFile: string, nodeGroup?: string, show = true) {
        const { protocol, serverAddress, port, path, user, password, rejectUnauthorized, name, type, targetCluster } = launchRequestArgs;
        this.releaseSqlRun();
        this._mode = "wu";
        this._navigate({ protocol, serverAddress, port, path, user, password, rejectUnauthorized, name, type, targetCluster, wuid: "", logicalFile, nodeGroup, show });
    }

    private title(): string | undefined {
        return this._currParams?.logicalFile || this._currParams?.wuid;
    }

    private hasTarget(): boolean {
        return !!(this._currParams?.logicalFile || this._currParams?.wuid);
    }

    private _navigate(params: NavigateParams) {
        this._currParams = params;
        const show = params.show;
        if (!this._webviewView) {
            if (show) {
                vscode.commands.executeCommand("ecl.watch.lite.focus");
            }
        } else {
            const hash = hashSum(this._currParams);
            if (this._prevHash !== hash) {
                this._prevHash = hash;
                this._webviewView.title = this.title();
                this._webviewView.webview.postMessage({
                    command: "navigate",
                    data: {
                        baseUrl: espUrl(this._currParams),
                        userID: this._currParams.user,
                        rejectUnauthorized: this._currParams.rejectUnauthorized,
                        timeoutSecs: this._currParams.timeoutSecs,
                        wuid: this._currParams.wuid,
                        resultName: this._currParams.resultName,
                        logicalFile: this._currParams.logicalFile,
                        nodeGroup: this._currParams.nodeGroup
                    }
                } as Messages);
                vscode.commands.executeCommand("setContext", "ecl.watch.lite.hasWuid", this.hasTarget());
            }
            if (show) {
                this._webviewView.show(true);
            }
        }
    }

    navigateSql(run: SqlRunSource, show = true) {
        this._mode = "sql";
        this._prevHash = undefined;
        this.releaseSqlRun();
        this._sqlRun = run;
        this._sqlRunListener = run.onDidUpdate(state => this.postSqlState(state));
        vscode.commands.executeCommand("setContext", "ecl.watch.lite.hasWuid", false);
        if (!this._webviewView) {
            //  State is posted once the webview reports "loaded"
            if (show) {
                vscode.commands.executeCommand("ecl.watch.lite.focus");
            }
        } else {
            this.postSqlState(run.state());
            if (show) {
                this._webviewView.show(true);
            }
        }
    }

    private postSqlState(state: SQLRunState) {
        if (this._mode !== "sql" || this._sqlRun?.runId !== state.runId || !this._webviewView) return;
        this._webviewView.title = state.title;
        this._webviewView.webview.postMessage({ command: "navigateSql", data: state } as Messages);
    }

    private _getHtmlForWebview(webview: vscode.Webview) {
        // Get the local path to main script run in the webview, then convert it to a uri we can use in the webview.
        const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "dist", "eclwatch.js"));
        const stylesheetUri = webview.asWebviewUri(vscode.Uri.joinPath(this._extensionUri, "dist", "eclwatch.css"));

        // Use a nonce to only allow a specific script to be run.
        const nonce = getNonce();
        // Define a strict Content Security Policy leveraging the nonce.  This significantly
        // reduces the risk of script injection inside the webview.  Note we allow inline
        // styles (unsafe-inline) because this webview currently embeds a <style> block. If
        // desired, that could be refactored and the 'unsafe-inline' removed in future.
        const csp = [
            "default-src 'none'",
            // Allow images (incl. data uris if needed add: data:). Keeping https: for any external logos.
            `img-src ${webview.cspSource} https:`,
            // Allow fonts packaged with the extension.
            `font-src ${webview.cspSource}`,
            // Allow styles from the extension plus current inline styles.
            `style-src ${webview.cspSource} 'unsafe-inline'`,
            // Only scripts that present the matching nonce attribute may execute.
            `script-src 'nonce-${nonce}'`
        ].join("; ");

        return `\
<!DOCTYPE html>
<html>

<head>
    <meta charset="utf-8">
    <title>HPCC</title>
    <style>
        body {
            padding:0px; 
            margin:0px; 
        }
       
        body.vscode-light {
        }
        
        body.vscode-dark {
        }
        
        body.vscode-high-contrast {
        }    

        #placeholder, .placeholder {
            position: absolute;
            left:4px;
            top:4px;
            right:4px;
            bottom:4px;
        }
    </style>
    <link rel="stylesheet" type="text/css" href="${stylesheetUri}">
</head>

<body>
    <div id="placeholder"></div>
    <script nonce="${nonce}" src="${scriptUri}"></script>
</body>

</html>
`;
    }
}

function getNonce() {
    let text = "";
    const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}