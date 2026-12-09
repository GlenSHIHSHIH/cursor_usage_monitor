import * as esbuild from "esbuild";
import { createGenerator, presetUno } from "unocss";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const rootDir = dirname(fileURLToPath(import.meta.url));
const distDir = join(rootDir, "dist");
const webviewOnly = process.argv.includes("--webview");

const extensionEntry = join(rootDir, "src", "extension.ts");
const menubarServerEntry = join(rootDir, "src", "menubar", "server.ts");
const webviewEntry = join(rootDir, "src", "ui", "webview", "app", "index.tsx");
const webviewDir = join(rootDir, "src", "ui", "webview", "app");

function copySqlWasm() {
  const source = require.resolve("sql.js/dist/sql-wasm.wasm");
  mkdirSync(distDir, { recursive: true });
  copyFileSync(source, join(distDir, "sql-wasm.wasm"));
}

async function buildExtension() {
  if (!existsSync(extensionEntry)) {
    console.log("extension bundle skipped: src/extension.ts is outside the Phase 1 contract");
    return;
  }

  await esbuild.build({
    entryPoints: [extensionEntry],
    outfile: join(distDir, "extension.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    external: ["vscode"],
    sourcemap: true,
    legalComments: "none",
    banner: {
      js: 'const __bundledImportMetaUrl = require("node:url").pathToFileURL(__filename).href;',
    },
    define: {
      "import.meta.url": "__bundledImportMetaUrl",
    },
  });
}

async function buildMenuBarServer() {
  if (!existsSync(menubarServerEntry)) {
    return;
  }

  await esbuild.build({
    entryPoints: [menubarServerEntry],
    outfile: join(distDir, "menubar-server.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node18",
    sourcemap: true,
    legalComments: "none",
    banner: {
      js: 'const __bundledImportMetaUrl = require("node:url").pathToFileURL(__filename).href;',
    },
    define: {
      "import.meta.url": "__bundledImportMetaUrl",
    },
  });
}

async function buildCss() {
  const sources = readdirSync(webviewDir)
    .filter((name) => name.endsWith(".tsx") || name.endsWith(".ts"))
    .map((name) => readFileSync(join(webviewDir, name), "utf8"));
  const baseCss = readFileSync(join(webviewDir, "styles.css"), "utf8");
  const generator = await createGenerator({ presets: [presetUno()] });
  const generated = await generator.generate(sources.join("\n"));
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, "webview.css"), `${baseCss}\n${generated.css}`);
}

async function buildWebview() {
  if (!existsSync(webviewEntry)) {
    console.log("webview bundle skipped: src/ui/webview/app/index.tsx is missing");
    return;
  }

  await buildCss();
  await esbuild.build({
    entryPoints: [webviewEntry],
    outfile: join(distDir, "webview.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
    target: "es2022",
    jsx: "automatic",
    jsxImportSource: "preact",
    sourcemap: true,
    legalComments: "none",
  });
}

if (webviewOnly) {
  await buildWebview();
} else {
  copySqlWasm();
  await buildExtension();
  await buildMenuBarServer();
  await buildWebview();
}
