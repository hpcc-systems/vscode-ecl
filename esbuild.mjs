import * as esbuild from "esbuild";
import copyStaticFiles from "esbuild-copy-static-files";
import process from "node:process";
import path from "node:path";
import { problemMatcher, nodeTpl } from "@hpcc-js/esbuild-plugins";
import tsconfigNode from "./tsconfig.json" with {"type": "json"};
import tsconfigBrowser from "./tsconfig.webview.json" with {"type": "json"};

const outputDirectory = "dist";
const watch = process.argv.includes("--watch");
const production = !watch && process.argv.includes("--production");

console.log(`Build:  watch: ${watch}, production: ${production}`);

async function bundle(tsconfigRaw, entryPoint, platform, format, plugins = [], { entryNames, define, external = [] } = {}) {
    const ctx = await esbuild.context({
        tsconfigRaw,
        entryPoints: [entryPoint],
        outdir: outputDirectory,
        entryNames,
        define,
        bundle: true,
        format,
        minify: production,
        sourcemap: !production ? "linked" : false,
        platform,
        target: platform === "node" ? "node20" : "es2022",
        external: ["child_process", "crypto", "fs", "https", "node:*", "os", "http", "vscode", "zlib", ...external],
        logLevel: production ? "silent" : "info",
        plugins: [
            ...plugins,
            problemMatcher(),
        ]
    });
    if (watch) {
        await ctx.watch();
    } else {
        await ctx.rebuild();
        await ctx.dispose();
    }
}

(async () => {
    await Promise.all([
        bundle(tsconfigNode, "./src/extension.ts", "node", "cjs", [
            // copyStaticFiles({
            //     src: "./node_modules/@hpcc-js/ddl-shim/schema/v2.json",
            //     dest: path.join(outputDirectory, "v2.json"),
            // }),
            copyStaticFiles({
                src: "./util/docs.vecdb",
                dest: path.join(outputDirectory, "docs.vecdb"),
            })
        ], {
            // unzipper's optional S3 adapter is not used by the extension.
            external: ["@aws-sdk/client-s3"]
        }),
        bundle(tsconfigBrowser, "./src/notebook/renderers/wuRenderer.tsx", "browser", "esm"),
        bundle(tsconfigBrowser, "./src/notebook/renderers/ojsRenderer.ts", "browser", "esm"),
        bundle(tsconfigBrowser, "./src/eclwatch.tsx", "browser", "iife"),
        bundle(tsconfigBrowser, "./src/web-extension.ts", "browser", "iife"),
        bundle(tsconfigNode, "./src/sqltools/ls/plugin.ts", "node", "cjs", [], {
            entryNames: "sqltools-plugin",
            define: { "process.env.PRODUCT": '"ls"' },
            // SQLTools includes SSH's optional native accelerators; WsSQL2 needs neither.
            external: ["cpu-features", "*.node"]
        }),
        nodeTpl("./util/index-docs.ts", "./dist-util/index-docs")
    ]);
})().catch(e => {
    console.error(e);
    process.exit(1);
});
