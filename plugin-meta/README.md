# Cleve for Antigravity

Bring your live **Cleve** workspace directly into Antigravity. Browse folders and databases, read and edit formatted Cleve documents, manage properties and review comments, preview interactive `html cleve-block` artifacts, and collaborate with Antigravity side-by-side.

## Installation & Location

This plugin is installed locally at:

```text
~/.gemini/config/plugins/cleve/
```

Manage or toggle it in Antigravity under **Customizations / Plugins** (`cleve`). It registers a dedicated `cleve_ui` MCP App server (`mcp_config.json`), always-on knowledge-work guidance (`rules/AGENTS.md`), and the `cleve-workspace` skill (`skills/cleve-workspace/SKILL.md`) without colliding with any existing global `cleve` MCP server.

## Opening Cleve in Antigravity

- **Side Pane**: Open the side-pane **`+`** menu and select **Cleve**, or ask Antigravity to open a workspace, document, or database (`open_workspace`, `open_note`, `open_database`). Subsequent document or database launches update the same Cleve side-pane tab in place.
- **Dedicated Full-Page View**: Click **Cleve** in the Antigravity sidebar for the full 3-pane desktop workspace (workspace switcher, folder/database tree, multi-tab canvas, and outline/comments inspector).
- **Inline Chat Preview**: Ask Antigravity to preview a specific note inline (`preview_note`) to render a compact Cleve document card inside chat.

## Signing In (Clerk OAuth)

The first time you open the Cleve panel, click **Connect Cleve Account**:

1. The local `cleve_ui` server starts a standard OAuth 2.0 PKCE + Dynamic Client Registration flow against `https://clerk.cleve.ai` with an ephemeral localhost callback (`http://127.0.0.1:<port>/oauth/callback`).
2. Your browser opens to sign in and approve access to Cleve.
3. Tokens are stored privately in Antigravity's plugin data directory (`oauth.json`, file mode `0600`) and refreshed automatically. You can disconnect anytime via **Sign Out** in the Cleve panel.

## Knowledge-Work Features

- **Authentic Cleve Document Preview**: Warm paper/stone palette synced with Antigravity light/dark themes, Original (sans) and Paper (serif) styles, width toggle (`65ch` / full-width), callouts, collapsible `<details>` toggles, interactive task checkboxes, clickable wikilinks, KaTeX math, GFM tables, code blocks, and Mermaid diagrams.
- **Live Editing & Split View**: Switch between **Preview**, **Edit**, and **Split** views with eager auto-save and `Cmd/Ctrl+S` persistence.
- **Databases & Inline Properties**: Open any Cleve database in **Table**, **Board (Kanban)**, or **Calendar** view, filter entries, create new rows, and edit typed properties directly in tables or beneath document titles.
- **Threaded Comments**: Highlighted comment anchors in documents, Open/Resolved drawer filter, selection-to-comment creation, threaded replies, and thread resolution.
- **Interactive HTML Blocks**: Sandboxed auto-resizing `html cleve-block` cards with live `--cleve-*` theme sync, **Preview / Code** toggle, and inline HTML updates.
- **Antigravity Side-Pane Actions**:
  - **Attach to Chat**: Attach the open document (or a highlighted quote) directly to your next chat turn as a context pill.
  - **Ask Antigravity**: Trigger quick actions or send custom prompts about the open document straight into the active conversation.

## Rebuilding from Source

Clone the repository and build locally (requires Node.js 22+ and Bun 1.1+):

```bash
git clone https://github.com/arterialist/cleve-antigravity-plugin.git
cd cleve-antigravity-plugin
bun install
npm run install:local
```

Validate the installed plugin bundle at any time with:

```bash
agy plugin validate --strict ~/.gemini/config/plugins/cleve
```
