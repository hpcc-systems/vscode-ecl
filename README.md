# ECL for Visual Studio Code

_For list of latest changes, please see the [Change Log](https://github.com/hpcc-systems/vscode-ecl/blob/main/CHANGELOG.md) at the main [GitHub](https://github.com/hpcc-systems/vscode-ecl) repository._

This extension adds rich language support for [HPCC Systems](https://hpccsystems.com/) [ECL language](https://hpccsystems.com/training/documentation/ecl-language-reference/html) (for the [HPCC-Platform](https://github.com/hpcc-systems/HPCC-Platform)) to VS Code, including:

- Syntax highlighting
- Auto completion
- Client tools discovery and integration
- HPCC-Platform server support
- Integrated result viewer

## SQLTools (experimental)

Install [SQLTools](https://marketplace.visualstudio.com/items?itemName=mtxr.sqltools)
(`mtxr.sqltools`) alongside this extension. SQLTools is optional and is not
required for ECL features. This integration is available in desktop VS Code,
not the browser extension.

Configured ECL launch profiles are synchronized into SQLTools'
`sqltools.connections` setting. Profiles are written globally, and also into
an existing workspace-level connection list because SQLTools uses that list in
preference to the global one. Profiles are added, updated, or removed when
launch configurations change, while unrelated connections at each scope are
preserved. The SQL URL uses each profile's `sqlPort` (defaulting to 8510 for
HTTP or 18510 for HTTPS); the ECL Watch URL uses its ESP port. Passwords are
retrieved from VS Code secret storage when connecting and are not written into
SQLTools settings.

```sql
SELECT 1 AS connected;
SELECT * FROM hpcc_scan('scope::logical_file') LIMIT 100;
```

Queries use the server's DuckDB-style SQL dialect. Multiple statements produce
separate results. `fetchSize` controls WsSQL2 fetch batches (default 100);
`previewLimit` caps rows retained per statement (driver default 1000; SQLTools'
connection form may supply its own default). Capped results display a
**Truncated preview** message, not a next-page control. Refine the query or raise
`previewLimit` to see more. Remaining server cursors are closed on completion,
truncation, and errors.

The explorer loads from the root scope and loads folders lazily using ESP
`DFUFileView`: the root request uses `Scope: ""`, and expanding a folder
requests only that scope.
The `"."` folder is a literal scope, requested as `Scope: "."` when expanded.
There is no full-catalog fetch or explorer cap; `previewLimit` applies only to
query results. Refresh a folder to reload its immediate children. Queries and
column lookups retain each file's full logical name. Column types come from
zero-row query metadata, not from parsing ECL records. **Generate Definition
Query** opens the file's columns as comments plus a runnable bounded
`hpcc_scan` query (files without runtime record metadata still get the query);
**Generate Insert Query** reports that logical files are read-only. Without `eclWatchUrl`,
queries still work and the explorer displays a setup hint. SQL completions and
an Explain command are not included.

### Debugging the driver

1. Install and enable `mtxr.sqltools` in your development VS Code profile.
2. Select **SQLTools: Launch HPCC Driver** in Run and Debug and press F5.
   The launch builds the development bundles, keeps other extensions enabled,
   opens [the sample SQL file](ecl-sample/ProgGuide/CrossTab.sql), and auto-attaches child
   processes (including SQLTools' language server).
3. In the Extension Development Host, add an HPCC connection as above, test
   the connection, and run `SELECT 1 AS connected`.
4. Set breakpoints in `src/sqltools/main.ts` for registration or
   `src/sqltools/ls/driver.ts` for query/explorer code. The latter runs in the
   SQLTools language-server process, not the extension host.

The standalone Node/CJS plugin is built to `dist/sqltools-plugin.js` and ships
with its connection schemas and icons. No runtime driver dependency installation
or separate HPCC SQLTools extension is needed. The bundle targets Node 20;
explicit resource management (`await using`) is lowered by esbuild rather than
requiring runtime support for that syntax.

## Recent Highlights

### v2.42.1

- Fixed ECL Watch v5 URL selection: HPCC Platform versions older than 10.8.0 use `stub.htm`; 10.8.0 and newer use `stub.html`.
- Added expandable field names and types beneath logical files in the HPCC Resources view, including nested fields.

### v2.42.0

- Refreshed the documentation vector database used by the ECL assistant.
- Fixed logical-file and workunit previews to preserve configured server paths.

### v2.41.0

- Added a "Logical Files" tree to the HPCC Resources view (above Bundles). It browses DFU scopes lazily for the current launch configuration. Each file can:
  - View Content - display the first rows in the "HPCC" panel.
  - Open ECL - open a new ECL document with the record definition and a preview query for up to 50 records (using `DATASET` or `INDEX` as appropriate).
  - Open SQL - open a new SQL document with `SELECT * FROM hpcc_scan('scope::file') LIMIT 50`.
  - Expand a file to load its field names and types. Nested fields can also be expanded.

### v2.38.x

- Improved KEL client-tool discovery, including installations found in HPCC Systems locations and the local Maven repository.
- Improved preferred KEL installation selection using the existing `kel.kelPath` setting.
- Added clearer progress, completion, failure, and diagnostic feedback for KEL syntax checking and ECL generation.

### v2.30.x

- Added `ecl.preferredECLWatch` setting, allows user to nominate preferred version of ECL Watch when opening "external" pages.

### v2.24.x

- Added context menu to ECL bundles and ECL Client Tools
- Added `ecl.WUShowResults` setting, allows user to control how results are displayed after submitting a workunit.

### v2.23.x

- Added `ecl.submitNoArchive` command, submits raw content of editor to server without creating an archive first.
- Added `ecl.pingInterval` setting, allows user to change or disable the "server alive" ping.
- Updated shift+F1 help to use new HPCC Systems website and include the Standard Library.

### v2.19.x

- Added `ecl.saveOnSyntaxCheck` and `ecl.saveOnSubmit` option to ECL Settings (defaulting to off to match ECL IDE behaviour).

### v2.16.x

- Add `path` option to launch configuration (to assist with proxy servers).

### v2.15.x

- Add `Copy WUID` context menu.

### v2.13.x

- Add `ecl.forceProxySupport` setting.

### v2.12.x

- Added extra support for Trustwave CA authority.
- Fixed issue with `rejectUnauthorized: false` being ignored.
- Updated translations, added FR locale.
- Added "Copy as ECL ID" command to explorer and editor tab context menus.

![Version 2.12](resources/readme-v2_12.gif)

### v2.11.x

- Added "Import MOD file" command

### v2.10.x

- Enhanced digital signature support:
  - ECL: Verify ECL Signature

### v2.9.x

- KEL:
  - Optionally use grammar for syntax as you type checking (now off by default).
  - Improved syntax highlighting
  - Default syntax checking "on open" to `true`

### v2.8.x

- Added digital signature support:
  - ECL: Sign ECL

### v2.7.x

- Preliminary localisation support:
  - en
  - zh
  - pt-br
  - es

![Version 2.7](resources/readme-v2_7.png)

### v2.6.0

- Added HPCC resources page:
  - List of available bundles:
    - Install
    - Uninstall
    - Open homepage
  - List of available client tools
    - Select (force) specific version
    - Deselect forced version
    - Open terminal for specific version
    - Open download page for Client Tools

![Version 2.6](resources/readme-v2_6.gif)

### v2.5.0

- Added context menu items for Workunits in the Workunit Tree:
  - Abort Workunit (only available for running WUs)
  - Delete Workunit (Only available for completed WUs)

![Version 2.5](resources/readme-v2_5.gif)

### v2.4.0

- Added result viewer to bottom pane
- Added "Copy Results as ECL"

![Version 2.4](resources/readme-v2_4.gif)

### v2.3.0

- Added list of "found" logical files to Insert Record Definition

![Version 2.3](resources/readme-v2_3.gif)

### v2.2.0

- Added Insert Record Definition menu item

### v2.1.0

Reworked submission process:

- Launch configuration:
  - Simplified
  - Can be selected from the status bar
  - Can be pinned to specific ECL files
- Target Cluster:
  - Can be selected from the status bar
  - Can be pinned to specific ECL files
- Submit / Compile now available from:
  - Context menu
  - Top of editor
- Recent Workunits:
  - Tree view of recent workunits
  - Toggle between "Mine" and "All"
  - Open in external browser icon added to several locations

## Quick Start

_Version 2.x introduces a new streamlined submission process. The "old" Run/Debug pane support has been deprecated and will be removed in the future._

![Quick Start](resources/QuickStart.gif)

1. Open folder
2. Open ECL file
3. Create Launch Configuration (if needed)
4. Select the target by:
   - Clicking the "Launch Configuration" in the status bar
   - Optionally clicking on the "Target Cluster" in the status bar
5. Monitor Workunit in the "Workunit History" pane
6. Click on Workunit to view results / issues in the bottom pane

## ECL

## Secure Credential Storage

**Important:** As of version 2.33.0, the extension now uses VS Code's secure storage for HPCC Platform credentials instead of storing passwords in plaintext in your launch configuration files.

### What This Means for You

- **Your passwords are now encrypted** using your operating system's native credential manager (Windows Credential Manager, macOS Keychain, or Linux Secret Service)
- **No more plaintext passwords** in workspace files that could accidentally be committed to version control
- **Automatic migration**: Existing passwords are automatically moved to secure storage on first use
- **Stay logged in** across VS Code sessions without re-entering credentials

### What You Need to Do

**Nothing!** The migration happens automatically. When you connect to an HPCC Platform:

1. If a password exists in your launch configuration, it will be securely stored and removed from the file
2. For new connections, you'll be prompted for credentials which will be securely saved
3. Your credentials persist across VS Code restarts

You can safely remove any `"password"` fields from your `launch.json` files if you prefer.

## AI / Chat Integration

The extension contributes Language Model tools for use in VS Code Copilot Chat. Chat participants are deprecated, so there is no longer an `@ecl` prefix; ask ECL questions directly and Copilot can use the tools provided by this extension.

Available tools include:

- `eclDocsLookup` – Search the HPCC Systems ECL language and standard library documentation.
- `syntaxCheck` – Check supplied ECL source using the HPCC Platform compiler.
- `findLogicalFiles` – Search logical files on the connected platform.
- `findWorkunits`, `getWorkunitErrors`, `getWorkunitECL`, and `getWorkunitMetrics` – Find workunits and inspect their source, errors, and metrics.

The tools are declared under `contributes.languageModelTools` in `package.json` and registered in `src/ecl/lm/tools.ts`. Reference an individual tool in chat when you want to invoke it explicitly.

### ECL Commands

The following ECL specific commands are available. Note: These commands will **not** be active until an ECL file has been opened (as this triggers the extension to load). To activate a command either use its associated hotkey or press `ctrl/cmd+shift+p` and type `ECL` this will present a filtered list of the ECL specific commands:

#### Global:

| Command                    |  Shortcut   | Description                                                  |
| -------------------------- | :---------: | ------------------------------------------------------------ |
| Syntax Check All Files     |  shift+F7   | Save All + check syntax of all files.                        |
| Syntax Clear               | ctrl/cmd+F7 | Clear all previously reported ECL Syntax Check results       |
| Import '.mod' file         |             | Import MOD file into workspace                               |
| Language Reference Website |             | Opens the ECL language reference website in external browser |
| Terminal                   |             | Opens ECL Client Tools Terminal Session                      |

#### Within the ECL Code Editor:

| Command                                                     |  Shortcut   | Description                                                               |
| ----------------------------------------------------------- | :---------: | ------------------------------------------------------------------------- |
| ![Submit](resources/light-png/play.png) Submit              |     F5      | Submit ECL                                                                |
| ![Compile](resources/light-png/build.png) Compile           |             | Compile ECL                                                               |
| ![Syntax Check](resources/light-png/check.png) Syntax Check |     F7      | Save and check syntax of current file                                     |
| Submit (No Archive)                                         | ctrl/cmd+F5 | Submit raw ECL without creating an archive                                |
| Verify ECL Signature                                        |             | Verify ECL Digital Signature                                              |
| Language Reference Lookup                                   |  shift+F1   | For the currently selected text, search the online ECL language reference |
| Insert Record Definition                                    | ctrl/cmd+R  | Fetches record definition for given logical file                          |

#### Within the ECL Code Editor Tab Context Menu:

| Command | Shortcut | Description |
| ------- | :------: | ----------- |
| Copy as ECL ID | | Copy path as Qualified ECL ID |

#### Within the Workunit Tree Title Bar:

| Command                                                              | Shortcut | Description                                          |
| -------------------------------------------------------------------- | :------: | ---------------------------------------------------- |
| ![My Workunits](resources/light-png/person.png) My workunits         |          | Toggle between "My" and "All" Workunits              |
| ![All Workunits](resources/light-png/organization.png) All workunits |          | Toggle between "My" and "All" Workunits              |
| ![Refresh](resources/light-png/refresh.png) Refresh                  |          | Refresh Tree                                         |
| ![ECL Watch](resources/light-png/globe.png) ECL Watch                |          | Launch ECL Watch in external browser                 |
| ![Switch](resources/light-png/server-process.png) Switch Platform    |          | Switch HPCC Platform instance (launch configuration) |

#### Within the Workunit Tree:

| Command         | Shortcut | Description                   |
| --------------- | :------: | ----------------------------- |
| Copy WUID       |          | Copy workunit ID to clipboard |
| Abort Workunit  |          | Abort running workunit        |
| Delete Workunit |          | Delete completed workunit     |

#### Within the Explorer Tree Context Menu (ecl files only):

| Command        | Shortcut | Description                   |
| -------------- | :------: | ----------------------------- |
| Copy as ECL ID |          | Copy path as Qualified ECL ID |

#### Within the Status Bar

| Command              | Shortcut | Description                                                             |
| -------------------- | :------: | ----------------------------------------------------------------------- |
| Launch Configuration |          | Click to select launch configuration                                    |
| Target Cluster       |          | Click to select target cluster                                          |
| Pin                  |          | Pin current launch configuration and target cluster to current document |
| Client Tools         |          | Click to select client tools version                                    |

#### Within the Result View

All commands in the Result View are available via context menu.

| Command                | Notes                                       |
| ---------------------- | ------------------------------------------- |
| Copy Column as ECL Set | Right Click on Column Header                |
| Copy Row as ECL        | Right Click in Result Body                  |
| Copy All as ECL        | Right Click in Column Header or Result Body |

## Testing

### Unit Tests (Vitest)

Purpose: Validate logic (utilities, transformations) quickly without starting a VS Code Extension Host.

Run in watch mode:

```
npm run test-vitest
```

Run once:

```
npm run test-run
```

Run with coverage:

```
npm run test-coverage
```

Run the VS Code integration tests:

```
npm run test-integration
```

Configuration lives in `vitest.config.ts` (jsdom environment). Avoid importing heavy VS Code APIs directly—wrap them so they can be mocked for unit tests.

Place new unit tests in `src/__tests__/` using `*.test.ts` or `*.spec.ts`. Vitest discovers these alongside the existing unit tests in `test/`; Extension Host tests in `test/integration/` remain separate.

### Manifest Assertions

`test/manifest.test.ts` validates that required activation events and core commands are present in `package.json` without launching VS Code.

### Full Pipeline

Runs lint -> build -> unit tests.

```
npm test
```

#### ECL Settings

The following Visual Studio Code settings are available for the ECL extension. These can be set in user preferences (`ctrl/cmd+,`) or directly in your current workspace (`.vscode/settings.json`):

```typescript

  // Override eclcc auto detection.
  "ecl.eclccPath": ""

  // eclcc arguments.
  "ecl.eclccArgs": [],

  // eclcc syntax check arguments.
  "ecl.eclccSyntaxArgs": [],

  // Write eclcc log file to specified file.
  "ecl.eclccLogFile": ""

  // Run 'eclcc -syntax' on save.
  "ecl.syntaxCheckOnSave": true

  // Run 'eclcc -syntax' on load.
  "ecl.syntaxCheckOnLoad": true

  // Additional folders to use when resolving IMPORT statements.
  "ecl.includeFolders": []

  // Add '-legacy' argument to eclcc.
  "ecl.legacyMode": false

  // Debug level logging (requires restart).
  "ecl.debugLogging": false

  // Show results after submitting a workunit.
  "ecl.WUShowResults": internal | external | disabled

  // Force global 'proxySupport' to 'fallback'
  "ecl.forceProxySupport": false

  // Save file prior to syntax check
  "ecl.saveOnSyntaxCheck": false

  // Save file prior to submission
  "ecl.saveOnSubmit": false

  // Preferred version of ECL Watch (default v9).
  "ecl.preferredECLWatch": v9 | v5
```

#### ECL Launch Settings

Submitting ECL using VS-Code requires specifying the target environment within the VS Code `launch.json` (pressing `F5` will prompt you to auto create a skeleton file if none exists):

```typescript
// Default ECL Launch Configuration
{
  "name": "localhost",
  "type": "ecl",
  "request": "launch",
  "protocol": "http",
  "serverAddress": "localhost",
  "port": 8010,
  "sqlPort": 8510,
  "targetCluster": "hthor",
  "path": "",
  "abortSubmitOnError": true,
  "rejectUnauthorized": true,
  "resultLimit": 100,
  "timeoutSecs": 60,
  "user": "vscode_user",
  "password": ""
}
```

#### SQL Submission (WsSQL2)

SQL files (`.sql`) can be submitted directly to an HPCC Platform that exposes the WsSQL2 service. It uses the active ECL launch configuration, with the same protocol, server address, credentials and TLS settings, and connects to its optional `sqlPort` (default `8510` for HTTP or `18510` for HTTPS). Set `sqlPort` to override the WsSQL2 port independently of the ECL Watch `port`.

- Press `F5`, use the editor title "Submit SQL" button, or right-click and choose "Submit SQL". If there is a selection, only the selection is submitted; otherwise the whole file is.
- Multiple `;` separated statements each get their own result tab in the ECL Watch panel. A statement only runs when its tab is first shown, so you can go straight to any result without waiting for the others, and a failing statement does not affect the others. Errors appear once the failing statement's tab has been opened. Statements are split by the server's DuckDB parser (WsSQL2 `SplitQuery`). If the server can't split the text (for example because of a syntax error, or on an older server), a local splitter is used so the valid statements still run.
- Errors appear in the panel's "Issues" tab and as diagnostics (squiggles) in the editor at the reported line/column.
- Results are paged on demand from a server-side cursor, so there is no workunit to create or monitor. Use "Cancel SQL" to stop a running query and release its cursors.
  Cancellation marks statements cancelled immediately and waits for in-flight
  requests to settle before finishing cursor cleanup, including cursors returned
  after cancellation. Late fetch responses do not add rows to cancelled results.

```typescript
  // Number of rows fetched per SQL result page
  "ecl.sql.fetchSize": 1000

  // Maximum number of SQL rows buffered per statement (results are marked truncated beyond this)
  "ecl.sql.maxBufferedRows": 100000
```

## KEL

_KEL is an optional language that can generate ECL._

### KEL Commands

The following KEL specific commands are available. Note: These commands will **not** be active until a KEL file has been opened (as this triggers the extension to load). To activate a command either use its associated hotkey or press `ctrl/cmd+shift+p` and type `KEL` this will present a filtered list of the KEL specific commands:

#### Within the KEL Code Editor:

- Syntax Check **[F7]** - _Save + check syntax of current file._
- Generate ECL **[F5]** - _Save + generate ECL files._
- Reveal Generated ECL - _Open the generated ECL folder in the file explorer._

#### Within the Status Bar

_Click on KEL Client Tools Version_

- Select Client Tools Version - Select Client Tools Version from available options.

#### KEL Settings

The following Visual Studio Code settings are available for the KEL extension. These can be set in user preferences (`ctrl/cmd+,`) or directly in your current workspace (`.vscode/settings.json`):

KEL is auto-detected from supported HPCC Systems installations and the local Maven repository. Set `kel.kelPath` to use a specific `KEL.jar`; selecting a client-tools version also stores that preferred path.

```javascript
  // Java runtime arguments (e.g. -Xmx12G).
  "kel.javaArgs": []

  // Override KEL auto detection with a preferred KEL.jar path.
  "kel.kelPath": ""

  // Check syntax on save.
  "kel.syntaxCheckOnSave": true

  // Generated ECL location (Same Folder | Child Folder)."
  "kel.generateLocation": "Same Folder"

  // "Generate ECL on save."
  "kel.generateOnSave": false

  // Check syntax on load.
  "kel.syntaxCheckOnLoad": true

  // Check syntax with KEL grammar (fast)
  "kel.syntaxCheckFromGrammar": false
```

## Building and Debugging the Extension

To set up a development environment for debugging the ECL for VS Code extension:

```bash
cd /Some/Dev/Folder/
git clone https://github.com/hpcc-systems/vscode-ecl
cd vscode-ecl
git submodule update --init --recursive
npm install
```

At which point you can open the `vscode-ecl` folder within VS Code.

Next start the background build process by pressing `ctrl+shift+b` (which will run the default build command in .vscode/tasks.json)

At which point you can edit the sources and launch debug sessions via **F5** and included launch configurations.

## License

[Apache-2.0](LICENSE)
