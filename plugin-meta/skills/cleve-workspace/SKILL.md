---
name: cleve-workspace
description: Interactive Cleve workspace and knowledge-work workflows in Antigravity. Use when opening, browsing, previewing, drafting, editing, reviewing, or organizing Cleve documents, folders, databases, comment threads, or interactive HTML blocks visually alongside chat via the cleve_ui MCP App and Cleve MCP tools.
---

# Cleve Workspace

Use this skill to combine the interactive **Cleve UI** (`cleve_ui` MCP App) with **Cleve MCP tools** (`cleve_*`) for live visual knowledge work in Antigravity.

## Tool Architecture

This plugin runs a dedicated `cleve_ui` MCP App server that coexists cleanly alongside any global `cleve` MCP server.

### Model-Visible UI Tools (`cleve_ui`)

| Tool | Surface | When to Use |
| :--- | :--- | :--- |
| `open_workspace` | Side pane (`aux_pane`, shared tab) & full-page sidebar (`global`) | Open the Cleve browser, folder/database tree, recent notes, search results, or an initial target (`noteId`, `folderId`, `databaseId`, `organization`, `searchQuery`, `view`). All parameters are optional. |
| `open_note` | Side pane (`aux_pane`, shared tab) | Open or refresh a specific Cleve document live beside chat (`noteId`, optional `organization`, `mode`: `"preview" \| "edit" \| "split"`, `highlightQuote`). |
| `open_database` | Side pane (`aux_pane`, shared tab) | Open or refresh a Cleve database folder (`folderId`, optional `organization`, `view`: `"table" \| "board" \| "calendar"`). |
| `preview_note` | Inline chat card | Render a compact interactive Cleve document preview directly inside a chat turn (`noteId`, optional `organization`). |

### Data & Authoring Tools (`cleve_*`)

Use Cleve's MCP tools for searching, reading, writing, organizing, commenting, and database updates, then reflect changes live in the side pane with `open_note` or `open_database`.

---

## Runbook 1: Opening & Navigating Cleve Visually

1. **Open the workspace**:
   - Call `open_workspace({})` when the user wants to browse their Cleve workspace, or pass `searchQuery`, `folderId`, `databaseId`, `noteId`, or `organization` to land directly on the target.
   - Users can also launch Cleve manually at any time from the side-pane **`+`** menu (**Cleve**) or the dedicated **Cleve** icon in the Antigravity sidebar.
2. **Navigate directly to a doc or database**:
   - Call `open_note({ noteId, mode: "preview" })` for reading/reviewing, `mode: "edit"` for focused editing, or `mode: "split"` for side-by-side Markdown + live preview.
   - Call `open_database({ folderId, view: "table" })` (or `"board"` / `"calendar"`) for database folders (`isDatabase: true`).
   - All `open_*` tools share a single `aux_pane` tab (`tabKey: "resourceUri"`), so repeated calls update the open pane smoothly in place rather than spawning duplicate tabs.
3. **Inline chat previews**:
   - Call `preview_note({ noteId })` when summarizing or referencing a note in chat so the user gets a rich paper-styled card with quick actions (**Open in Side Pane**, **Attach to Chat**, **Open in Cleve**).
4. **Canonical links**:
   - Always format Cleve URLs as `https://app.cleve.ai/notes/<noteId>` and `https://app.cleve.ai/folders/<folderId>`.

---

## Runbook 2: Collaborative Knowledge-Work Loop (Read -> Edit -> Refresh)

### 1. Gather Context First
- If the user belongs to multiple workspaces, call `cleve_list_orgs` and confirm the target `organization` (org ID or exact name).
- Search with `cleve_search_notes(query, searchType="semantic"|"keyword", folderId?, pinned?, limit?, organization?)`, browse with `cleve_list_recent_notes` / `cleve_list_folders` / `cleve_list_notes_in_folder`.
- Read full content with `cleve_read_note(noteId)` for context, or `cleve_view_note(noteId, viewRange?)` when preparing edits or checking inline comments.

### 2. Edit Safely & Precisely
- **Creating a new doc**:
  1. Call `cleve_create_note({ title, content, folderId?, isPinned?, organization? })`.
  2. Immediately call `open_note({ noteId, mode: "preview" })` so the user can inspect the formatted document live.
- **Refining an existing doc**:
  1. **Always call `cleve_view_note(noteId)` first** to inspect exact line-numbered Markdown.
  2. Make targeted edits with `cleve_replace_in_note(noteId, oldText, newText)` (omit line numbers from `oldText`) or `cleve_insert_in_note(noteId, afterLine, text)`.
  3. Avoid full-body overwrites with `cleve_edit_note` unless the user explicitly wants a full rewrite. Never copy the `## Open comments` appendix from `cleve_view_note` back into the note body.
  4. Call `open_note({ noteId })` afterward so the live side pane refreshes to the updated content.
- **Interactive side-pane collaboration**:
  - Users can select text or click **Attach to Chat** inside the Cleve side pane to attach the active doc or a quoted passage as a chat context pill, or click **Ask Antigravity** to send a request about the open document directly into chat.

### 3. Author Clean Cleve-Flavor Markdown
Cleve renders rich Markdown natively — use these constructs when drafting polished docs:
- **Title & structure**: Start with `# Document Title` (`H1`–`H4` populate the Outline rail).
- **Callouts**: `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]`.
- **Collapsible toggles**:
  ```markdown
  <details>
  <summary>Section Summary</summary>

  Body content in Markdown.

  </details>
  ```
- **Task lists**: `- [ ]` and `- [x]` (interactive and auto-saved in the Cleve UI).
- **Wikilinks**: `[[Document Title|/notes/<noteId>]]` and `[[Folder Name|/folders/<folderId>]]`.
- **Highlights & emphasis**: `==highlighted text==`, `++underlined++`, `~~strikethrough~~`, inline `$E = mc^2$` and block `$$ ... $$` KaTeX math, GFM tables, and fenced ```` ```mermaid ```` diagrams.

---

## Runbook 3: Cleve Databases & Inline Properties

1. **Discover databases**: Call `cleve_list_folders(organization?)` and look for entries with `isDatabase: true`.
2. **Inspect schema & rows**: Call `cleve_read_database(folderId)` to retrieve `properties` (types: `text`, `number`, `select`, `multiSelect`, `status`, `date`, `person`, `url`, `checkbox`), configured `views` (`table`, `board` with `groupBy`, `calendar` with `dateProperty`), and existing docs with property values.
3. **Open visually**: Call `open_database({ folderId, view: "table" | "board" | "calendar" })` so the user can filter, sort, switch views, and edit inline status/select/checkbox properties live.
4. **Batch-create or update entries**:
   - Add rows: `cleve_add_database_docs(folderId, docs)` (up to 50 items, each `{ title, values? }`).
   - Update properties: `cleve_set_doc_properties(noteIds, values)` where `values` is `[{ name, value }]` (format `date` values as `YYYY-MM-DD`; match existing `status`/`select` option names from `cleve_read_database`).
   - Modify schema/views only when asked: `cleve_edit_database(folderId, ...)`.
5. **Refresh live view**: Call `open_database({ folderId })` (or `open_note({ noteId })` for a specific row's document and inline property bar).

---

## Runbook 4: Review Threads & Comments

1. **Inspect existing feedback**:
   - Call `cleve_list_note_comments(noteId, status="open"|"resolved"|"all")` to read threads, anchored quotes, and replies.
   - Call `cleve_view_note(noteId)` to see exact inline `<span data-comment-thread="THREAD_ID">...</span>` anchors in context.
2. **Add, reply, or resolve**:
   - New anchored comment: `cleve_add_comment(noteId, quote, body)` — `quote` must match verbatim text in the note.
   - Reply in thread: `cleve_reply_to_comment(threadId, body)`.
   - Resolve thread: `cleve_resolve_comment(threadId, body?)` — only resolve threads after addressing the feedback or confirming with the user.
3. **Show comments live**: Call `open_note({ noteId, highlightQuote: quote })` so the user sees the highlighted quote in amber and can continue the thread in the right-hand Comments drawer.

---

## Runbook 5: Interactive `html cleve-block` Visual Artifacts

Cleve supports rich interactive HTML cards embedded directly inside documents (diagrams, calculators, comparison tables, interactive dashboards, visual prototypes, up to 100 KB per block).

1. **Block format**:
   ````markdown
   ```html cleve-block id="hb_unique_id" title="Descriptive Block Title"
   <!doctype html>
   <html>
     ...
   </html>
   ```
   ````
2. **Updating an existing block**:
   - Prefer `cleve_update_html_block(noteId, html, blockId|index|title, newTitle?)` rather than rewriting the surrounding document.
   - Refresh with `open_note({ noteId })` so the user sees the sandboxed live preview immediately (with Preview/Code toggle).
3. **Theme-native & sandbox-safe authoring**:
   - Style against Cleve's 15 injected CSS custom properties so the block matches both light and dark modes automatically:
     `--cleve-bg`, `--cleve-page`, `--cleve-fg`, `--cleve-muted`, `--cleve-surface`, `--cleve-border`, `--cleve-accent`, `--cleve-primary`, `--cleve-primary-fg`, `--cleve-ring`, and `--cleve-chart-1` through `--cleve-chart-5`.
   - React to live theme switches via `[data-theme="dark"]` / `.dark` CSS selectors and `window.addEventListener("cleve:themechange", ...)`.
   - Keep HTML blocks self-contained: sandbox CSP blocks `fetch`, `XMLHttpRequest`, and `WebSocket` calls inside the block iframe. Inline CSS/JS cleanly and avoid external runtime API calls.

---

## Runbook 6: Troubleshooting First-Time Cleve OAuth Sign-In

The `cleve_ui` MCP App authenticates directly with Cleve (`https://app.cleve.ai/mcp`) via standard Clerk OAuth 2.0 PKCE + Dynamic Client Registration (`https://clerk.cleve.ai`), storing tokens locally in Antigravity plugin data (`oauth.json`, mode `0600`).

- **Panel shows "Connect Cleve Account"**:
  1. Ask the user to click **Connect Cleve Account** inside the Cleve side pane or full-page view.
  2. Antigravity opens the Clerk sign-in page in the user's browser; after approval, the temporary loopback callback (`http://127.0.0.1:<port>/oauth/callback`) confirms sign-in and the Cleve panel loads automatically.
- **Browser did not open or callback timed out**:
  - Have the user click **Connect Cleve Account** again (or open the sign-in link shown in the panel manually in their browser) and ensure local loopback connections to `127.0.0.1` are not blocked.
- **Wrong account or expired session**:
  - Use the workspace switcher at the top of the Cleve sidebar to change organizations, or click **Sign Out** in the Cleve panel and reconnect with the desired Cleve account.
- **Tools missing or server not responding after an update**:
  - Verify the **Cleve** plugin is enabled in Antigravity **Customizations / Plugins** (`customization://cleve`) and refresh MCP servers (or toggle the plugin off and back on).
- **Never** ask the user to paste API keys, OAuth tokens, or browser cookies into chat, and never hand-edit `~/.gemini/config/config.json`.
