#!/usr/bin/env node
/**
 * Build pipeline for Cleve Antigravity UI plugin:
 * 1. Bundles `src/server/index.ts` -> `dist/server.mjs` (self-contained Node ESM).
 * 2. Bundles `src/ui/main.tsx` + CSS + KaTeX CSS (with `.woff2` fonts inlined as
 *    base64 data URIs, dropping `.woff`/`.ttf`) -> single-file `dist/app.html`.
 * 3. Syncs `dist/server.mjs` and `dist/app.html` -> `~/.gemini/config/plugins/cleve/dist/`.
 * 4. Builds a clean standalone distributable copy in `dist-bundle/cleve/` from
 *    `plugin-meta/` + `dist/`.
 *
 * Flags:
 *   --server-only  Only bundle dist/server.mjs and dist/sidecar.mjs
 *   --ui-only      Only bundle dist/app.html
 *   --sync-only    Skip bundling, only sync plugin-meta + dist
 *   --bundle-only  Build + assemble dist-bundle/cleve without touching ~/.gemini/config/plugins/cleve
 *   --install      Copy the full assembled plugin (plugin-meta + dist) into ~/.gemini/config/plugins/cleve
 *   --no-sync      Bundle dist/ locally and assemble dist-bundle/cleve without installing globally
 */

import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(__dirname, "..");
const DIST_DIR = join(PROJECT_ROOT, "dist");
const TMP_UI_DIR = join(PROJECT_ROOT, ".tmp-ui-build");
const PLUGIN_META_DIR = join(PROJECT_ROOT, "plugin-meta");
const DIST_BUNDLE_DIR = join(PROJECT_ROOT, "dist-bundle", "cleve");
const INSTALLED_PLUGIN_DIR = join(homedir(), ".gemini", "config", "plugins", "cleve");
const INSTALLED_DIST_DIR = join(INSTALLED_PLUGIN_DIR, "dist");

const MAX_APP_HTML_BYTES = 10 * 1024 * 1024; // 10 MiB Antigravity MCP App cap

const args = new Set(process.argv.slice(2));
const serverOnly = args.has("--server-only");
const uiOnly = args.has("--ui-only");
const syncOnly = args.has("--sync-only");
const bundleOnly = args.has("--bundle-only");
const noSync = args.has("--no-sync");
const shouldInstall = args.has("--install") || (!noSync && !bundleOnly);

const bunBin = resolveBunBin();

async function main() {
  await mkdir(DIST_DIR, { recursive: true });

  const shouldBuildServer = !syncOnly && !uiOnly;
  const shouldBuildUi = !syncOnly && !serverOnly;

  if (shouldBuildServer) {
    await buildServer();
    await buildSidecar();
  }

  if (shouldBuildUi) {
    const uiEntry = join(PROJECT_ROOT, "src", "ui", "main.tsx");
    if (existsSync(uiEntry)) {
      await buildUi(uiEntry);
    } else {
      console.log("[build] src/ui/main.tsx not found yet — skipping UI bundle.");
    }
  }

  await assembleDistBundle();

  if (shouldInstall) {
    await installFullPlugin();
  }
}

function resolveBunBin() {
  const candidates = [
    process.env.BUN_BIN,
    join(homedir(), ".bun", "bin", "bun"),
    "bun",
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["--version"], { stdio: "ignore" });
      return candidate;
    } catch {
      // Try next.
    }
  }
  throw new Error("Could not find `bun` binary on PATH or at ~/.bun/bin/bun.");
}

async function buildServer() {
  const entry = join(PROJECT_ROOT, "src", "server", "index.ts");
  const outFile = join(DIST_DIR, "server.mjs");

  execFileSync(
    bunBin,
    [
      "build",
      entry,
      "--target=node",
      "--format=esm",
      "--outfile",
      outFile,
      "--minify-syntax",
      "--minify-whitespace",
    ],
    { cwd: PROJECT_ROOT, stdio: "inherit" },
  );

  // Ensure shebang is present for direct invocation if needed, while remaining valid ESM for `node`.
  const info = await stat(outFile);
  console.log(`[build] dist/server.mjs built (${formatBytes(info.size)})`);
}

async function buildSidecar() {
  const entry = join(PROJECT_ROOT, "src", "sidecar", "index.ts");
  if (!existsSync(entry)) return;
  const outFile = join(DIST_DIR, "sidecar.mjs");

  execFileSync(
    bunBin,
    [
      "build",
      entry,
      "--target=node",
      "--format=esm",
      "--external",
      "sidecar_sdk",
      "--outfile",
      outFile,
      "--minify-syntax",
      "--minify-whitespace",
    ],
    { cwd: PROJECT_ROOT, stdio: "inherit" },
  );

  const info = await stat(outFile);
  console.log(`[build] dist/sidecar.mjs built (${formatBytes(info.size)})`);
}

async function buildUi(uiEntry) {
  await rm(TMP_UI_DIR, { recursive: true, force: true });
  await mkdir(TMP_UI_DIR, { recursive: true });

  try {
    execFileSync(
      bunBin,
      [
        "build",
        uiEntry,
        "--target=browser",
        "--format=iife",
        "--production",
        "--outdir",
        TMP_UI_DIR,
        "--entry-naming=bundle.[ext]",
        "--asset-naming=[name].[ext]",
        "--minify",
        "--define",
        'process.env.NODE_ENV="production"',
      ],
      {
        cwd: PROJECT_ROOT,
        stdio: "inherit",
        env: { ...process.env, NODE_ENV: "production" },
      },
    );

    const jsPath = join(TMP_UI_DIR, "bundle.js");
    const cssPath = join(TMP_UI_DIR, "bundle.css");

    const jsCode = await readFile(jsPath, "utf8");
    if (/\bjsxDEV\b/.test(jsCode)) {
      throw new Error(
        "dist/app.html JS bundle still references `jsxDEV` — ensure production JSX transform is active.",
      );
    }
    const appCss = existsSync(cssPath) ? await readFile(cssPath, "utf8") : "";
    const katexCss = await buildInlinedKatexCss();

    // Prevent `</script>` or `</style>` literals inside bundled strings from prematurely closing tags.
    const safeJs = jsCode.replace(/<\/(script)/gi, "<\\/$1");
    const safeCss = `${katexCss}\n${appCss}`.replace(/<\/(style)/gi, "<\\/$1");

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Cleve</title>
  <style>
${safeCss}
  </style>
</head>
<body>
  <div id="root"></div>
  <script>
${safeJs}
  </script>
</body>
</html>
`;

    const outHtml = join(DIST_DIR, "app.html");
    await writeFile(outHtml, html, "utf8");
    const info = await stat(outHtml);

    if (info.size >= MAX_APP_HTML_BYTES) {
      throw new Error(
        `dist/app.html is ${formatBytes(info.size)}, exceeding Antigravity's 10 MiB limit!`,
      );
    }

    // Sanity check: zero external <script src="http..."> or <link href="http...">
    if (/<script[^>]+src\s*=\s*["']https?:/i.test(html) || /<link[^>]+href\s*=\s*["']https?:/i.test(html)) {
      throw new Error("dist/app.html contains external <script> or <link> references which break under default CSP.");
    }

    console.log(`[build] dist/app.html built (${formatBytes(info.size)})`);
  } finally {
    await rm(TMP_UI_DIR, { recursive: true, force: true });
  }
}

/**
 * Reads `node_modules/katex/dist/katex.min.css`, replaces `.woff2` font URLs with
 * inline `data:font/woff2;base64,...`, and strips `.woff` / `.ttf` fallback entries
 * so KaTeX renders with zero external network requests or CSP violations.
 */
async function buildInlinedKatexCss() {
  const katexDir = join(PROJECT_ROOT, "node_modules", "katex", "dist");
  const katexCssPath = join(katexDir, "katex.min.css");
  if (!existsSync(katexCssPath)) {
    return "";
  }

  let css = await readFile(katexCssPath, "utf8");

  // Rewrite each `src:...` inside @font-face to keep ONLY the woff2 entry, inlined as base64.
  const fontCache = new Map();
  const woff2Regex = /url\((["']?)(fonts\/[^)"']+\.woff2)\1\)\s*format\((["']?)woff2\3\)/gi;

  // Replace entire @font-face src list with the single inlined woff2 source when present.
  const srcBlockRegex = /src:[^;}]+/gi;
  const matches = [...css.matchAll(srcBlockRegex)];
  for (const m of matches) {
    const fullSrc = m[0];
    woff2Regex.lastIndex = 0;
    const woff2Match = woff2Regex.exec(fullSrc);
    if (!woff2Match) continue;
    const relFontPath = woff2Match[2];
    if (!fontCache.has(relFontPath)) {
      const absFontPath = join(katexDir, relFontPath);
      if (existsSync(absFontPath)) {
        const b64 = (await readFile(absFontPath)).toString("base64");
        fontCache.set(relFontPath, `src:url(data:font/woff2;base64,${b64}) format("woff2")`);
      }
    }
    const replacement = fontCache.get(relFontPath);
    if (replacement) {
      css = css.replace(fullSrc, replacement);
    }
  }

  // Verify no leftover relative `url(fonts/...)` remain.
  if (/url\([^)]*fonts\//i.test(css)) {
    css = css.replace(/,?\s*url\([^)]*fonts\/[^)]*\)\s*format\([^)]*\)/gi, "");
  }

  return css;
}

async function installFullPlugin() {
  await mkdir(INSTALLED_PLUGIN_DIR, { recursive: true });
  if (existsSync(PLUGIN_META_DIR)) {
    await cp(PLUGIN_META_DIR, INSTALLED_PLUGIN_DIR, { recursive: true, force: true });
  }
  await mkdir(INSTALLED_DIST_DIR, { recursive: true });
  const copied = [];

  for (const file of ["server.mjs", "sidecar.mjs", "app.html"]) {
    const src = join(DIST_DIR, file);
    if (existsSync(src)) {
      const dst = join(INSTALLED_DIST_DIR, file);
      await cp(src, dst, { force: true });
      copied.push(file);
    }
  }

  console.log(`[build] installed plugin (${copied.join(", ")}) -> ${INSTALLED_PLUGIN_DIR}`);
}

async function assembleDistBundle() {
  if (!existsSync(PLUGIN_META_DIR)) return;
  await rm(DIST_BUNDLE_DIR, { recursive: true, force: true });
  await mkdir(DIST_BUNDLE_DIR, { recursive: true });
  await cp(PLUGIN_META_DIR, DIST_BUNDLE_DIR, { recursive: true });
  const bundleDistDir = join(DIST_BUNDLE_DIR, "dist");
  await mkdir(bundleDistDir, { recursive: true });
  for (const file of ["server.mjs", "sidecar.mjs", "app.html"]) {
    const src = join(DIST_DIR, file);
    if (existsSync(src)) {
      await cp(src, join(bundleDistDir, file), { force: true });
    }
  }
  console.log(`[build] assembled standalone bundle -> ${DIST_BUNDLE_DIR}`);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

main().catch((err) => {
  console.error("[build] error:", err);
  process.exit(1);
});
