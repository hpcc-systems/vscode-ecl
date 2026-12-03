import * as vscode from "vscode";
import { scopedLogger } from "@hpcc-js/util";
import { ECLCommands } from "./command";
import { ECLDiagnostic } from "./diagnostic";
import { ECLDocumentSymbolProvider } from "./documentSymbolProvider";
import { ECLEditor } from "./editor";
import { ECLStatusBar } from "./status";
import { ECLTerminal } from "./terminal";
import { initLogger, Level } from "./util";
import { ECLWatchTree } from "./eclWatchTree";
import { ECLWatchPanelView } from "./eclWatchPanelView";
import { HPCCResources } from "./hpccResources";
import { ECLLMTools } from "./lm/tools";
import { SessionManager } from "../hpccplatform/session";

const eclConfig = vscode.workspace.getConfiguration("ecl");
const logger = scopedLogger("ecl/main.ts");

export function activate(ctx: vscode.ExtensionContext): void {
    initLogger(ctx, eclConfig.get<boolean>("debugLogging") ? Level.debug : Level.info);
    logger.debug("Activating SessionManager");
    SessionManager.attach(ctx);
    logger.debug("Activating ECLDiagnostic");
    ECLDiagnostic.attach(ctx);
    logger.debug("Activating ECLCommands");
    ECLCommands.attach(ctx);
    logger.debug("Activating ECLEditor");
    ECLEditor.attach(ctx);
    logger.debug("Activating ECLStatusBar");
    ECLStatusBar.attach(ctx);
    logger.debug("Activating ECLDocumentSymbolProvider");
    ECLDocumentSymbolProvider.attach(ctx);
    logger.debug("Activating ECLWatchTree");
    ECLWatchTree.attach(ctx);
    logger.debug("Activating ECLWatchPanelView");
    ECLWatchPanelView.attach(ctx);
    logger.debug("Activating SQL");
    import("../sql/main").then(({ activate }) => activate(ctx)).catch(e => logger.error(`Failed to activate SQL: ${e}`));
    logger.debug("Activating ECLTerminal");
    ECLTerminal.attach(ctx);
    logger.debug("Activating HPCCResources");
    HPCCResources.attach(ctx);
    logger.debug("Activating LM Tools");
    ECLLMTools.attach(ctx);
}
