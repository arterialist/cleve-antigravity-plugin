# Contributing to Cleve for Antigravity

Thank you for contributing! This guide covers local setup, fast iteration, architecture guardrails, and verification before opening a pull request.

## Prerequisites

- **Node.js 22+** (runtime for bundled ESM server, sidecar, and `node --test`)
- **Bun 1.1+** (bundler for `dist/server.mjs`, `dist/sidecar.mjs`, and `dist/app.html`)
- **Google Antigravity** (App and/or `agy` CLI for `agy plugin validate --strict`)

## Setup

```bash
git clone https://github.com/arterialist/cleve-antigravity-plugin.git
cd cleve-antigravity-plugin
bun install
```

## Development Workflow

1. **Edit source files**:
   - Shared tool/payload schemas: `src/shared/protocol.ts`
   - MCP App server & OAuth: `src/server/*`
   - Sidecar HTTP backend & chat link scanner: `src/sidecar/*`
   - React/TS UI & Cleve styling: `src/ui/*`
   - Plugin metadata, rules, skills, sidecar manifest, and logo: `plugin-meta/*`
2. **Typecheck & build**:
   ```bash
   npm run typecheck
   npm run build            # builds dist/ and dist-bundle/cleve/ locally
   npm run install:local    # builds AND installs into ~/.gemini/config/plugins/cleve/
   ```
3. **Fast UI iteration**:
   Set `CLEVE_APP_HTML=/path/to/cleve-antigravity-plugin/dist/app.html` when running `dist/server.mjs`, then run `npm run build:ui` and reopen the Cleve view to pick up UI changes without restarting the server.
4. **Run tests & strict plugin validation**:
   ```bash
   npm test
   npm run validate
   ```

## Antigravity Plugin Guardrails

Please preserve these invariants in every PR:

- **Zero stdout pollution in `src/server/`**: The MCP server uses `stdio` transport; all logs must go to `stderr` (`console.error`).
- **64-character MCP tool name limit**: Every tool name is prefixed `mcp_cleve_ui_<name>` (13 chars), leaving at most 51 characters per tool name matching `^[a-zA-Z0-9_-]{1,64}$`.
- **Single-file self-contained `dist/app.html` (< 10 MiB)**: All JS, CSS, and KaTeX `.woff2` fonts must be inlined with zero external `<script src="http...">` or `<link href="http...">` tags.
- **No `jsxDEV` in production bundles**: Always build the UI with `NODE_ENV=production` and `--production`.
- **Capability gating**: Register `ontoolinput`, `ontoolresult`, `ontoolcancelled`, and `onhostcontextchanged` before calling `await app.connect()`, and gate chat-only actions (`sendMessage`, `updateModelContext`) on `app.getHostCapabilities()`.
- **Eager persistence**: Antigravity does not emit `ui/resource-teardown`, and iframe `localStorage` is ephemeral. Persist edits and UI preferences through server tools (`app_save_note`, `app_save_ui_prefs`).
- **Never commit user data or secrets**: Keep `.env`, `oauth.json`, `ui-state.json`, personal Cleve note/org IDs, and local absolute paths out of source files and tests.
