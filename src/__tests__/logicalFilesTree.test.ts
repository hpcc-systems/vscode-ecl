import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseXSD } from "@hpcc-js/comms";
import type { ExtensionContext } from "vscode";
import type { Item } from "../ecl/tree";

type CommandHandler = (item: Item) => Promise<void>;

const mocks = vi.hoisted(() => ({
    commands: new Map<string, CommandHandler>(),
    clipboard: vi.fn(),
    openExternal: vi.fn(),
    preference: { value: "v9" },
    showErrorMessage: vi.fn(),
    openTextDocument: vi.fn(),
    showTextDocument: vi.fn(),
    session: {
        name: "test",
        baseUrl: () => "http://localhost:8010/",
        fetchBuild: vi.fn(),
        launchRequestArgs: { serverAddress: "localhost" },
        fetchLogicalFileScope: vi.fn(),
        fetchLogicalFileDetail: vi.fn(),
        fetchLogicalFileSchema: vi.fn()
    }
}));

vi.mock("vscode", () => ({
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class { constructor(public id: string) { } },
    EventEmitter: class { event = vi.fn(); },
    window: {
        createTreeView: vi.fn(() => ({})),
        withProgress: vi.fn((_options, task) => task()),
        showErrorMessage: mocks.showErrorMessage,
        showTextDocument: mocks.showTextDocument
    },
    commands: {
        registerCommand: vi.fn((id, handler) => {
            mocks.commands.set(id, handler);
            return { dispose: vi.fn() };
        })
    },
    env: { clipboard: { writeText: mocks.clipboard }, openExternal: mocks.openExternal },
    Uri: { parse: (url: string) => url },
    workspace: {
        openTextDocument: mocks.openTextDocument,
        getConfiguration: () => ({ get: () => mocks.preference.value })
    }
}));
vi.mock("../hpccplatform/session", () => ({
    sessionManager: { session: mocks.session, onDidChangeSession: vi.fn() }
}));
vi.mock("../util/localize", () => ({ default: (key: string) => key }));
vi.mock("../ecl/eclWatchPanelView", () => ({ eclWatchPanelView: {} }));

import { LogicalFilesTree } from "../ecl/logicalFilesTree";

describe("logical-file commands and fields", () => {
    let file: Item;
    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.clipboard.mockResolvedValue(undefined);
        mocks.session.fetchLogicalFileScope.mockResolvedValue([{ Name: "scope::people", NodeGroup: "thor" }]);
        const tree = LogicalFilesTree.attach({ subscriptions: [] } as unknown as ExtensionContext);
        [file] = await tree.scopeChildren("scope");
    });

    it("copies the fully qualified logical filename without fetching a record", async () => {
        await mocks.commands.get("hpccResources.logicalFiles.copyName")!(file);
        expect(mocks.clipboard).toHaveBeenCalledWith("scope::people");
        expect(mocks.session.fetchLogicalFileDetail).not.toHaveBeenCalled();
    });

    it.each([
        ["v5", "http://localhost:8010/esp/files/stub.htm?Widget=LFDetailsWidget&Name=progguide%3A%3Aexampledata%3A%3Apeople&NodeGroup=mythor#/stub/Summary"],
        ["v9", "http://localhost:8010/esp/files/index.html#/files/mythor/progguide::exampledata::people"]
    ])("opens logical-file details in %s ECL Watch", async (preference, expectedUrl) => {
        mocks.preference.value = preference;
        mocks.session.fetchBuild.mockResolvedValue("community_10.6.0-1");
        mocks.session.fetchLogicalFileScope.mockResolvedValue([
            { Name: "progguide::exampledata::people", NodeGroup: "mythor" }
        ]);
        const tree = LogicalFilesTree.attach({ subscriptions: [] } as unknown as ExtensionContext);
        const [logicalFile] = await tree.scopeChildren("progguide::exampledata");
        await mocks.commands.get("hpccResources.logicalFiles.browse")!(logicalFile);
        expect(mocks.openExternal).toHaveBeenCalledWith(expectedUrl);
        expect(mocks.session.fetchLogicalFileDetail).not.toHaveBeenCalled();
    });

    it("copies only the platform ECL record definition", async () => {
        const record = "RECORD\n  STRING name;\nEND;\n";
        mocks.session.fetchLogicalFileDetail.mockResolvedValue({ Ecl: record });
        await mocks.commands.get("hpccResources.logicalFiles.copyRecord")!(file);
        expect(mocks.session.fetchLogicalFileDetail).toHaveBeenCalledWith("scope::people");
        expect(mocks.clipboard).toHaveBeenCalledWith(record);
    });

    it("opens generated ECL using the same record-fetching operation", async () => {
        const record = "RECORD\n  STRING name;\nEND;\n";
        const document = { languageId: "ecl" };
        mocks.session.fetchLogicalFileDetail.mockResolvedValue({ Ecl: record });
        mocks.openTextDocument.mockResolvedValue(document);
        await mocks.commands.get("hpccResources.logicalFiles.openECL")!(file);
        expect(mocks.session.fetchLogicalFileDetail).toHaveBeenCalledWith("scope::people");
        expect(mocks.openTextDocument).toHaveBeenCalledWith({
            language: "ecl",
            content: expect.stringContaining(`Layout := ${record.trim()}`)
        });
        expect(mocks.showTextDocument).toHaveBeenCalledWith(document);
    });

    it("opens a bounded SQL preview without fetching file metadata", async () => {
        const document = { languageId: "sql" };
        mocks.openTextDocument.mockResolvedValue(document);
        await mocks.commands.get("hpccResources.logicalFiles.openSQL")!(file);
        expect(mocks.openTextDocument).toHaveBeenCalledWith({
            language: "sql",
            content: "SELECT * FROM hpcc_scan('scope::people') LIMIT 50;\n"
        });
        expect(mocks.showTextDocument).toHaveBeenCalledWith(document);
        expect(mocks.session.fetchLogicalFileDetail).not.toHaveBeenCalled();
        expect(mocks.session.fetchLogicalFileSchema).not.toHaveBeenCalled();
    });

    it("escapes quotes in the full filename when opening SQL", async () => {
        mocks.session.fetchLogicalFileScope.mockResolvedValue([{ Name: "scope::O'Brien" }]);
        const tree = LogicalFilesTree.attach({ subscriptions: [] } as unknown as ExtensionContext);
        const [quotedFile] = await tree.scopeChildren("scope");
        await mocks.commands.get("hpccResources.logicalFiles.openSQL")!(quotedFile);
        expect(mocks.openTextDocument).toHaveBeenCalledWith({
            language: "sql",
            content: "SELECT * FROM hpcc_scan('scope::O''Brien') LIMIT 50;\n"
        });
    });

    it("reports SQL document failures", async () => {
        mocks.openTextDocument.mockRejectedValueOnce(new Error("Cannot open document"));
        await mocks.commands.get("hpccResources.logicalFiles.openSQL")!(file);
        expect(mocks.showErrorMessage).toHaveBeenCalledWith("Cannot open document");
        expect(mocks.showTextDocument).not.toHaveBeenCalled();
    });

    it("loads field names and types lazily, including nested fields and sets", async () => {
        const schema = parseXSD(`<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
            <xs:element name="Dataset"><xs:complexType><xs:sequence>
                <xs:element name="Row"><xs:complexType><xs:sequence>
                    <xs:element name="id" type="xs:unsignedInt"/>
                    <xs:element name="name" type="string20"/>
                    <xs:element name="address"><xs:complexType><xs:sequence>
                        <xs:element name="street" type="xs:string"/>
                    </xs:sequence></xs:complexType></xs:element>
                    <xs:element name="tags"><xs:complexType><xs:sequence>
                        <xs:element name="All"/>
                        <xs:element name="Item" type="xs:string"/>
                    </xs:sequence></xs:complexType></xs:element>
                </xs:sequence></xs:complexType></xs:element>
            </xs:sequence></xs:complexType></xs:element>
        </xs:schema>`);
        mocks.session.fetchLogicalFileSchema.mockResolvedValue(schema);
        expect(file.initialCollapseState()).toBe(1);
        expect(mocks.session.fetchLogicalFileSchema).not.toHaveBeenCalled();
        const fields = await file.getChildren();
        expect(mocks.session.fetchLogicalFileSchema).toHaveBeenCalledWith("scope::people", "thor");
        expect(fields.map(field => [field.getLabel(), field.getDescription()])).toEqual([
            ["id", "xs:unsignedInt"],
            ["name", "string20"],
            ["address", "RECORD"],
            ["tags", "SET OF xs:string"]
        ]);
        expect(fields[0].hasChildren()).toBe(false);
        expect(fields[0].contextValue()).toBe("LogicalFileField");
        expect(fields[0].command()).toBeUndefined();
        expect(fields[0].getTooltip()).toBe("id: xs:unsignedInt");
        expect(fields[0].iconPath()).toEqual({ id: "symbol-field" });
        expect(fields[2].hasChildren()).toBe(true);
        const nested = await fields[2].getChildren();
        expect(nested.map(field => [field.getLabel(), field.getDescription()])).toEqual([["street", "xs:string"]]);
        expect(mocks.session.fetchLogicalFileSchema).toHaveBeenCalledTimes(1);
        expect(file.command()?.command).toBe("hpccResources.logicalFiles.view");
    });

    it.each([null, { fields: () => [] }])("shows a clear message when the field schema is unavailable (%s)", async schema => {
        mocks.session.fetchLogicalFileSchema.mockResolvedValue(schema);
        const [error] = await file.getChildren();
        expect(error.contextValue()).toBe("LogicalFileError");
        expect(error.getLabel()).toBe("Fields are not available for this logical file");
    });

    it("shows schema-fetch errors in the tree and allows retrying", async () => {
        mocks.session.fetchLogicalFileSchema.mockRejectedValueOnce(new Error("Schema connection failed"));
        const [error] = await file.getChildren();
        expect(error.getLabel()).toBe("Schema connection failed");
        mocks.session.fetchLogicalFileSchema.mockResolvedValue({ fields: () => [] });
        await file.getChildren();
        expect(mocks.session.fetchLogicalFileSchema).toHaveBeenCalledTimes(2);
    });

    it.each([undefined, "", " \n "])("reports an unavailable record (%s) without changing the clipboard", async Ecl => {
        mocks.session.fetchLogicalFileDetail.mockResolvedValue({ Ecl });
        await mocks.commands.get("hpccResources.logicalFiles.copyRecord")!(file);
        expect(mocks.clipboard).not.toHaveBeenCalled();
        expect(mocks.showErrorMessage).toHaveBeenCalledWith("Record definition is not available for this logical file");
    });

    it("reports record-fetch failures without changing the clipboard", async () => {
        mocks.session.fetchLogicalFileDetail.mockRejectedValue(new Error("Connection failed"));
        await mocks.commands.get("hpccResources.logicalFiles.copyRecord")!(file);
        expect(mocks.clipboard).not.toHaveBeenCalled();
        expect(mocks.showErrorMessage).toHaveBeenCalledWith("Connection failed");
    });

    it.each(["copyName", "copyRecord"])("reports clipboard failures for %s", async command => {
        mocks.session.fetchLogicalFileDetail.mockResolvedValue({ Ecl: "RECORD STRING name; END;" });
        mocks.clipboard.mockRejectedValue(new Error("Clipboard unavailable"));
        await mocks.commands.get(`hpccResources.logicalFiles.${command}`)!(file);
        expect(mocks.showErrorMessage).toHaveBeenCalledWith("Clipboard unavailable");
    });
});
