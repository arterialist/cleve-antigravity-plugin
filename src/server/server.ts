import { readFile } from "node:fs/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  APP_TOOLS,
  type AppToolResult,
  type CleveCommentAnchor,
  type CleveDatabaseProperty,
  type CleveNoteDetail,
  type ClevePropertyInput,
  type ClevePropertyValue,
  type CleveToolError,
  type CleveUiPrefs,
  type OpenDatabasePayload,
  type OpenNotePayload,
  type OpenWorkspacePayload,
  type PreviewNotePayload,
} from "../shared/protocol.ts";
import { CleveAuthError, CleveAuthManager } from "./auth.ts";
import { CleveUpstreamClient, CleveUpstreamError } from "./cleve-client.ts";
import {
  extractCommentAnchorsFromViewNote,
  normalizeComments,
  normalizeDatabase,
  normalizeFolders,
  normalizeNoteDetail,
  normalizeNoteList,
  normalizeOrgs,
  normalizePropertyInputs,
} from "./normalize.ts";
import { ALL_TOOLS, RESOURCE_META } from "./tools.ts";
import { UiStateStore } from "./ui-state.ts";
import { mergeThreeWay } from "../shared/merge.ts";

export interface CleveServerOptions {
  dataDir: string;
  appHtmlPath: string;
  auth?: CleveAuthManager;
  cleve?: CleveUpstreamClient;
  uiState?: UiStateStore;
}

const MAX_INLINE_PREVIEW_CONTENT_CHARS = 120_000;
const DB_SCHEMA_CACHE_TTL_MS = 60_000;

interface CachedDbSchema {
  properties: CleveDatabaseProperty[];
  fetchedAt: number;
}

export function createCleveMcpServer(options: CleveServerOptions): {
  server: Server;
  auth: CleveAuthManager;
  cleve: CleveUpstreamClient;
  uiState: UiStateStore;
  callTool: (
    toolName: string,
    args?: Record<string, unknown>,
  ) => Promise<{
    content: Array<{ type: string; text: string }>;
    structuredContent?: unknown;
    isError?: boolean;
  }>;
  dispose: () => Promise<void>;
} {
  const uiState = options.uiState ?? new UiStateStore(options.dataDir);
  const dbSchemaCache = new Map<string, CachedDbSchema>();
  let cleveRef: CleveUpstreamClient;

  const auth =
    options.auth ??
    new CleveAuthManager({
      dataDir: options.dataDir,
      onAuthenticated: () => {
        dbSchemaCache.clear();
        void cleveRef?.reset();
      },
      onSignedOut: () => {
        dbSchemaCache.clear();
        void cleveRef?.reset();
      },
    });

  const cleve = options.cleve ?? new CleveUpstreamClient({ auth });
  cleveRef = cleve;

  const server = new Server(
    { name: "cleve-ui", version: "1.0.0" },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  // -------------------------------------------------------------------------
  // Resources (ui://cleve/workspace.html)
  // -------------------------------------------------------------------------

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_RESOURCE_URI,
        name: "Cleve Workspace",
        description: "Interactive Cleve document, database, and knowledge-work UI for Antigravity",
        mimeType: APP_MIME_TYPE,
        _meta: RESOURCE_META,
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const uri = request.params.uri;
    if (uri !== APP_RESOURCE_URI) {
      throw new McpError(ErrorCode.InvalidParams, `Unknown resource URI: ${uri}`);
    }
    const html = await loadAppHtml(options.appHtmlPath);
    return {
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: html,
          _meta: RESOURCE_META,
        },
      ],
    };
  });

  // -------------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------------

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: ALL_TOOLS,
  }));

  const callTool = async (
    toolName: string,
    rawArgs: Record<string, unknown> = {},
  ) => {
    const args = asObject(rawArgs);

    try {
      switch (toolName) {
        // --- Model-visible tools ---
        case "open_workspace":
          return await handleOpenWorkspace(args, auth, uiState);
        case "open_note":
          return await handleOpenNote(args, auth, cleve, uiState);
        case "open_database":
          return await handleOpenDatabase(args, auth, cleve, uiState);
        case "preview_note":
          return await handlePreviewNote(args, auth, cleve);

        // --- App-only Auth tools ---
        case APP_TOOLS.AUTH_STATUS: {
          const status = await auth.getStatus();
          return appOk(status);
        }
        case APP_TOOLS.AUTH_START: {
          const force = Boolean(args.force);
          const started = await auth.startAuthFlow(force);
          return appOk(started);
        }
        case APP_TOOLS.AUTH_POLL: {
          const state = optionalString(args.state);
          const polled = await auth.pollAuth(state);
          return appOk(polled);
        }
        case APP_TOOLS.AUTH_SIGN_OUT: {
          await auth.signOut();
          await cleve.reset();
          return appOk({ signedOut: true as const });
        }

        // --- App-only Workspace & Navigation tools ---
        case APP_TOOLS.BOOTSTRAP:
          return await handleBootstrap(args, auth, cleve, uiState);
        case APP_TOOLS.SWITCH_ORG:
          return await handleSwitchOrg(args, cleve, uiState);
        case APP_TOOLS.LIST_FOLDER_NOTES: {
          const folderId = requireString(args.folderId, "folderId");
          const organization = await resolveOrgArg(args.organization, uiState);
          const res = await cleve.callCleve("cleve_list_notes_in_folder", {
            folderId,
            organization,
          });
          return appOk({
            folderId,
            notes: normalizeNoteList(res.data),
          });
        }
        case APP_TOOLS.SEARCH_NOTES: {
          const query = requireString(args.query, "query");
          const searchType =
            args.searchType === "semantic" ? ("semantic" as const) : ("keyword" as const);
          const organization = await resolveOrgArg(args.organization, uiState);
          const res = await cleve.callCleve("cleve_search_notes", {
            query,
            searchType,
            folderId: optionalString(args.folderId),
            pinned: typeof args.pinned === "boolean" ? args.pinned : undefined,
            limit: typeof args.limit === "number" ? args.limit : 25,
            organization,
          });
          return appOk({
            query,
            searchType,
            notes: normalizeNoteList(res.data),
          });
        }

        // --- App-only Document tools ---
        case APP_TOOLS.READ_NOTE:
          return await handleAppReadNote(args, cleve, uiState, dbSchemaCache);
        case APP_TOOLS.CREATE_NOTE:
          return await handleAppCreateNote(args, cleve, uiState);
        case APP_TOOLS.SAVE_NOTE:
          return await handleAppSaveNote(args, cleve);
        case APP_TOOLS.REPLACE_IN_NOTE: {
          const noteId = requireString(args.noteId, "noteId");
          const oldText = requireString(args.oldText, "oldText");
          const newText = typeof args.newText === "string" ? args.newText : "";
          const res = await cleve.callCleve("cleve_replace_in_note", {
            noteId,
            oldText,
            newText,
            organization: optionalString(args.organization),
          });
          return appOk({ noteId, rawText: res.text });
        }
        case APP_TOOLS.UPDATE_HTML_BLOCK: {
          const noteId = requireString(args.noteId, "noteId");
          const html = requireString(args.html, "html");
          const res = await cleve.callCleve("cleve_update_html_block", {
            noteId,
            html,
            blockId: optionalString(args.blockId),
            index: typeof args.index === "number" ? args.index : undefined,
            title: optionalString(args.title),
            newTitle: optionalString(args.newTitle),
            organization: optionalString(args.organization),
          });
          return appOk({ noteId, rawText: res.text });
        }
        case APP_TOOLS.PIN_NOTE: {
          const noteId = requireString(args.noteId, "noteId");
          const pinned = Boolean(args.pinned);
          await cleve.callCleve(pinned ? "cleve_pin_note" : "cleve_unpin_note", {
            noteId,
            organization: optionalString(args.organization),
          });
          return appOk({ noteId, pinned });
        }
        case APP_TOOLS.DELETE_NOTE: {
          const noteId = requireString(args.noteId, "noteId");
          await cleve.callCleve("cleve_delete_note", {
            noteId,
            organization: optionalString(args.organization),
          });
          return appOk({ noteId });
        }

        // --- App-only Database tools ---
        case APP_TOOLS.READ_DATABASE: {
          const folderId = requireString(args.folderId, "folderId");
          const organization = await resolveOrgArg(args.organization, uiState);
          const res = await cleve.callCleve("cleve_read_database", {
            folderId,
            organization,
          });
          const database = normalizeDatabase(res.data, folderId);
          dbSchemaCache.set(folderId, {
            properties: database.properties,
            fetchedAt: Date.now(),
          });
          void uiState.save({ lastFolderId: folderId }).catch(() => {});
          return appOk({ database });
        }
        case APP_TOOLS.SET_DOC_PROPERTIES: {
          const noteIds = Array.isArray(args.noteIds)
            ? args.noteIds.filter((x): x is string => typeof x === "string" && x.length > 0)
            : [];
          if (noteIds.length === 0) {
            return appErr("INVALID_ARGUMENT", "noteIds must be a non-empty array of document IDs.");
          }
          const values = normalizePropertyInputs(
            args.values as ClevePropertyInput[] | Record<string, ClevePropertyValue> | undefined,
          );
          if (values.length === 0) {
            return appErr("INVALID_ARGUMENT", "values must contain at least one property update.");
          }
          const res = await cleve.callCleve("cleve_set_doc_properties", {
            noteIds,
            values,
            organization: optionalString(args.organization),
          });
          return appOk({ noteIds, rawText: res.text });
        }
        case APP_TOOLS.ADD_DATABASE_DOC: {
          const folderId = requireString(args.folderId, "folderId");
          const title = requireString(args.title, "title");
          const organization = await resolveOrgArg(args.organization, uiState);
          const values = normalizePropertyInputs(
            args.values as ClevePropertyInput[] | Record<string, ClevePropertyValue> | undefined,
          );
          const res = await cleve.callCleve("cleve_add_database_docs", {
            folderId,
            docs: [{ title, ...(values.length > 0 ? { values } : {}) }],
            organization,
          });
          const createdId = extractCreatedNoteId(res.data, res.text);
          return appOk({
            folderId,
            ...(createdId ? { noteId: createdId } : {}),
            title,
            rawText: res.text,
          });
        }

        // --- App-only Comment tools ---
        case APP_TOOLS.LIST_COMMENTS: {
          const noteId = requireString(args.noteId, "noteId");
          const status =
            args.status === "resolved" || args.status === "all" ? args.status : "open";
          const res = await cleve.callCleve("cleve_list_note_comments", {
            noteId,
            status,
            organization: optionalString(args.organization),
          });
          return appOk({
            noteId,
            ...normalizeComments(res.data),
          });
        }
        case APP_TOOLS.ADD_COMMENT: {
          const noteId = requireString(args.noteId, "noteId");
          const quote = requireString(args.quote, "quote");
          const body = requireString(args.body, "body");
          const res = await cleve.callCleve("cleve_add_comment", {
            noteId,
            quote,
            body,
            organization: optionalString(args.organization),
          });
          const rec = asObject(res.data);
          return appOk({
            ...(optionalString(rec.threadId) ? { threadId: optionalString(rec.threadId) } : {}),
            ...(optionalString(rec.quotedText)
              ? { quotedText: optionalString(rec.quotedText) }
              : {}),
            rawText: res.text,
          });
        }
        case APP_TOOLS.REPLY_COMMENT: {
          const threadId = requireString(args.threadId, "threadId");
          const body = requireString(args.body, "body");
          const res = await cleve.callCleve("cleve_reply_to_comment", {
            threadId,
            body,
            organization: optionalString(args.organization),
          });
          return appOk({ threadId, rawText: res.text });
        }
        case APP_TOOLS.RESOLVE_COMMENT: {
          const threadId = requireString(args.threadId, "threadId");
          const body = optionalString(args.body);
          const res = await cleve.callCleve("cleve_resolve_comment", {
            threadId,
            body,
            organization: optionalString(args.organization),
          });
          return appOk({ threadId, rawText: res.text });
        }

        // --- App-only Folder & UI Prefs ---
        case APP_TOOLS.CREATE_FOLDER: {
          const name = requireString(args.name, "name");
          const organization = await resolveOrgArg(args.organization, uiState);
          const res = await cleve.callCleve("cleve_create_folder", {
            name,
            parentId: optionalString(args.parentId),
            organization,
          });
          const folders = normalizeFolders(
            Array.isArray(res.data) ? res.data : res.data ? [res.data] : [],
          );
          return appOk({
            ...(folders[0] ? { folder: folders[0] } : {}),
            rawText: res.text,
          });
        }
        case APP_TOOLS.SAVE_UI_PREFS: {
          const prefs = await uiState.save(args as Partial<CleveUiPrefs>);
          return appOk({ prefs });
        }
        case APP_TOOLS.CHAT_LINKS: {
          return appOk({
            conversationId: optionalString(args.conversationId) ?? null,
            links: [],
          });
        }

        default:
          throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${toolName}`);
      }
    } catch (err) {
      if (err instanceof McpError) throw err;
      const toolError = toCleveToolError(err);
      if (toolName.startsWith("app_")) {
        return appErr(toolError.code, toolError.message, toolError.details);
      }
      return {
        content: [{ type: "text", text: `Cleve error (${toolError.code}): ${toolError.message}` }],
        structuredContent: { ok: false, error: toolError },
        isError: true,
      };
    }
  };

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    return await callTool(request.params.name, asObject(request.params.arguments));
  });

  const dispose = async () => {
    await uiState.flush();
    await auth.dispose();
    await cleve.reset();
  };

  return { server, auth, cleve, uiState, callTool, dispose };
}

// ---------------------------------------------------------------------------
// Model-Visible Tool Handlers
// ---------------------------------------------------------------------------

async function handleOpenWorkspace(
  args: Record<string, unknown>,
  auth: CleveAuthManager,
  uiState: UiStateStore,
) {
  const authenticated = await auth.isAuthenticated();
  const prefs = await uiState.load();

  const initialTarget: OpenWorkspacePayload["initialTarget"] = {};
  const noteId = optionalString(args.noteId);
  const folderId = optionalString(args.folderId);
  const databaseId = optionalString(args.databaseId);
  const organization = optionalString(args.organization);
  const searchQuery = optionalString(args.searchQuery);
  const view =
    args.view === "doc" ||
    args.view === "database" ||
    args.view === "search" ||
    args.view === "recent"
      ? args.view
      : undefined;

  if (noteId) initialTarget.noteId = noteId;
  if (folderId) initialTarget.folderId = folderId;
  if (databaseId) initialTarget.databaseId = databaseId;
  if (organization) initialTarget.organization = organization;
  if (searchQuery) initialTarget.searchQuery = searchQuery;
  if (view) initialTarget.view = view;

  const targetDesc = noteId
    ? `document ${noteId}`
    : databaseId
      ? `database ${databaseId}`
      : searchQuery
        ? `search "${searchQuery}"`
        : folderId
          ? `folder ${folderId}`
          : "workspace";

  const summary = authenticated
    ? `Opened Cleve ${targetDesc} in the interactive Cleve UI.`
    : `Opened Cleve UI. Sign in with your Cleve account inside the panel to load live workspaces and documents.`;

  const payload: OpenWorkspacePayload = {
    kind: "workspace",
    authenticated,
    initialTarget,
    summary,
    prefs,
  };

  return {
    content: [{ type: "text", text: summary }],
    structuredContent: payload,
  };
}

async function handleOpenNote(
  args: Record<string, unknown>,
  auth: CleveAuthManager,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
) {
  const authenticated = await auth.isAuthenticated();
  const noteId = optionalString(args.noteId);
  const organization = optionalString(args.organization);
  const mode =
    args.mode === "edit" || args.mode === "split" || args.mode === "preview"
      ? args.mode
      : "preview";
  const highlightQuote = optionalString(args.highlightQuote);

  let noteTitle: string | undefined;
  let noteUrl: string | undefined;

  if (authenticated && noteId) {
    try {
      const res = await cleve.callCleve("cleve_read_note", { noteId, organization });
      const detail = normalizeNoteDetail(res.data, noteId);
      if (detail) {
        noteTitle = detail.title;
        noteUrl = detail.url;
      }
      void uiState.save({ lastNoteId: noteId }).catch(() => {});
    } catch {
      // Still open the side pane; the UI will call app_read_note and display any error cleanly.
    }
  }

  const payload: OpenNotePayload = {
    kind: "note",
    authenticated,
    ...(noteId ? { noteId } : {}),
    ...(organization ? { organization } : {}),
    mode,
    ...(highlightQuote ? { highlightQuote } : {}),
    ...(noteTitle ? { noteTitle } : {}),
    ...(noteUrl ? { noteUrl } : {}),
  };

  const summary = !authenticated
    ? `Opened Cleve side pane. Sign in to Cleve inside the panel to view ${noteId ? `document ${noteId}` : "your documents"}.`
    : noteId
      ? `Opened Cleve document${noteTitle ? ` "${noteTitle}"` : ""} (${noteId}) in ${mode} mode.`
      : "Opened Cleve side pane.";

  return {
    content: [{ type: "text", text: summary }],
    structuredContent: payload,
  };
}

async function handleOpenDatabase(
  args: Record<string, unknown>,
  auth: CleveAuthManager,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
) {
  const authenticated = await auth.isAuthenticated();
  const folderId = optionalString(args.folderId);
  const organization = optionalString(args.organization);
  const view =
    args.view === "table" || args.view === "board" || args.view === "calendar"
      ? args.view
      : undefined;

  let databaseName: string | undefined;
  if (authenticated && folderId) {
    try {
      const res = await cleve.callCleve("cleve_read_database", {
        folderId,
        organization,
      });
      const db = normalizeDatabase(res.data, folderId);
      databaseName = db.name;
      void uiState.save({ lastFolderId: folderId }).catch(() => {});
    } catch {
      // Let UI fetch and surface any error.
    }
  }

  const payload: OpenDatabasePayload = {
    kind: "database",
    authenticated,
    ...(folderId ? { folderId } : {}),
    ...(organization ? { organization } : {}),
    ...(view ? { view } : {}),
    ...(databaseName ? { databaseName } : {}),
  };

  const summary = !authenticated
    ? `Opened Cleve side pane. Sign in to Cleve inside the panel to view ${folderId ? `database ${folderId}` : "your databases"}.`
    : folderId
      ? `Opened Cleve database${databaseName ? ` "${databaseName}"` : ""} (${folderId})${view ? ` in ${view} view` : ""}.`
      : "Opened Cleve side pane.";

  return {
    content: [{ type: "text", text: summary }],
    structuredContent: payload,
  };
}

async function handlePreviewNote(
  args: Record<string, unknown>,
  auth: CleveAuthManager,
  cleve: CleveUpstreamClient,
) {
  const noteId = requireString(args.noteId, "noteId");
  const organization = optionalString(args.organization);
  const authenticated = await auth.isAuthenticated();

  if (!authenticated) {
    const payload: PreviewNotePayload = {
      kind: "inline_preview",
      authenticated: false,
      noteId,
      ...(organization ? { organization } : {}),
    };
    return {
      content: [
        {
          type: "text",
          text: `Cleve preview card rendered for document ${noteId}. Sign in to Cleve in the card to view live content.`,
        },
      ],
      structuredContent: payload,
    };
  }

  try {
    const res = await cleve.callCleve("cleve_read_note", { noteId, organization });
    const note = normalizeNoteDetail(res.data, noteId);
    if (!note) {
      const payload: PreviewNotePayload = {
        kind: "inline_preview",
        authenticated: true,
        noteId,
        ...(organization ? { organization } : {}),
        error: { code: "UPSTREAM_ERROR", message: "Could not parse Cleve note payload." },
      };
      return {
        content: [{ type: "text", text: `Could not load preview for Cleve document ${noteId}.` }],
        structuredContent: payload,
      };
    }

    // Keep CallToolResult comfortably under Antigravity's 1 MiB trajectory cap.
    const compactNote: CleveNoteDetail =
      note.content.length > MAX_INLINE_PREVIEW_CONTENT_CHARS
        ? {
            ...note,
            content:
              note.content.slice(0, MAX_INLINE_PREVIEW_CONTENT_CHARS) +
              "\n\n*(Preview truncated — open in side pane for full document)*",
          }
        : note;

    let databaseProperties: CleveDatabaseProperty[] | undefined;
    if (compactNote.database?.folderId) {
      try {
        const dbRes = await cleve.callCleve("cleve_read_database", {
          folderId: compactNote.database.folderId,
          organization,
        });
        databaseProperties = normalizeDatabase(
          dbRes.data,
          compactNote.database.folderId,
        ).properties;
      } catch {
        // Non-fatal.
      }
    }

    const payload: PreviewNotePayload = {
      kind: "inline_preview",
      authenticated: true,
      noteId,
      ...(organization ? { organization } : {}),
      note: compactNote,
      ...(databaseProperties ? { databaseProperties } : {}),
    };

    return {
      content: [
        {
          type: "text",
          text: `Previewing Cleve document "${compactNote.title}" (${compactNote.url}).`,
        },
      ],
      structuredContent: payload,
    };
  } catch (err) {
    const toolError = toCleveToolError(err);
    const payload: PreviewNotePayload = {
      kind: "inline_preview",
      authenticated: toolError.code !== "NOT_AUTHENTICATED",
      noteId,
      ...(organization ? { organization } : {}),
      error: toolError,
    };
    return {
      content: [{ type: "text", text: `Failed to preview Cleve document ${noteId}: ${toolError.message}` }],
      structuredContent: payload,
    };
  }
}

// ---------------------------------------------------------------------------
// App-Only Composite Handlers
// ---------------------------------------------------------------------------

async function handleBootstrap(
  args: Record<string, unknown>,
  auth: CleveAuthManager,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
) {
  const authenticated = await auth.isAuthenticated();
  if (!authenticated) {
    return appErr(
      "NOT_AUTHENTICATED",
      "Not signed in to Cleve. Connect your Cleve account first.",
    );
  }

  const requestedOrg = optionalString(args.organization);
  const recentLimit =
    typeof args.recentLimit === "number" && args.recentLimit > 0
      ? Math.min(Math.floor(args.recentLimit), 50)
      : 25;

  // Step 1: Discover workspaces and saved UI prefs first.
  // Accounts with multiple Cleve workspaces have no default org selected on a fresh
  // OAuth client, so calling folder/note tools before resolving an org fails upstream.
  const [orgsRes, prefs] = await Promise.all([
    cleve.callCleve("cleve_list_orgs", {}),
    uiState.load(),
  ]);

  const { organizations: rawOrganizations, selectedOrgId: upstreamSelectedOrgId } =
    normalizeOrgs(orgsRes.data);

  const matchOrg = (candidate?: string): string | undefined => {
    if (!candidate) return undefined;
    const hit = rawOrganizations.find(
      (o) => o.orgId === candidate || o.name === candidate,
    );
    return hit?.orgId;
  };

  let effectiveOrgId =
    matchOrg(requestedOrg) ??
    requestedOrg ??
    upstreamSelectedOrgId ??
    matchOrg(prefs.lastOrgId ?? undefined);

  if (!effectiveOrgId && rawOrganizations.length > 0) {
    const personal = rawOrganizations.find((o) => /['’]s\s+space$/i.test(o.name));
    effectiveOrgId = (personal ?? rawOrganizations[0]).orgId;
  }

  // Persist a default workspace on the upstream OAuth client when none is selected yet.
  if (effectiveOrgId && !upstreamSelectedOrgId) {
    try {
      await cleve.callCleve("cleve_switch_org", { organization: effectiveOrgId });
    } catch {
      // Non-fatal: we still pass `organization` explicitly below.
    }
  }

  // Step 2: Load folders and recent notes scoped to the resolved workspace.
  const [foldersRes, recentRes] = await Promise.all([
    cleve.callCleve("cleve_list_folders", { organization: effectiveOrgId }),
    cleve.callCleve("cleve_list_recent_notes", {
      limit: recentLimit,
      organization: effectiveOrgId,
    }),
  ]);

  const organizations = rawOrganizations.map((org) => ({
    ...org,
    selected: effectiveOrgId ? org.orgId === effectiveOrgId : org.selected,
  }));
  const folders = normalizeFolders(foldersRes.data);
  const recentNotes = normalizeNoteList(recentRes.data);

  if (effectiveOrgId && prefs.lastOrgId !== effectiveOrgId) {
    void uiState.save({ lastOrgId: effectiveOrgId }).catch(() => {});
  }

  return appOk({
    authenticated: true as const,
    organizations,
    selectedOrgId: effectiveOrgId ?? null,
    folders,
    recentNotes,
    prefs,
  });
}

async function resolveOrgArg(
  orgArg: unknown,
  uiState: UiStateStore,
): Promise<string | undefined> {
  const explicit = optionalString(orgArg);
  if (explicit) return explicit;
  const prefs = await uiState.load();
  return prefs.lastOrgId ?? undefined;
}

async function handleSwitchOrg(
  args: Record<string, unknown>,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
) {
  const organization = requireString(args.organization, "organization");
  await cleve.callCleve("cleve_switch_org", { organization });

  const [orgsRes, foldersRes, recentRes] = await Promise.all([
    cleve.callCleve("cleve_list_orgs", {}),
    cleve.callCleve("cleve_list_folders", { organization }),
    cleve.callCleve("cleve_list_recent_notes", { limit: 25, organization }),
  ]);

  const { organizations, selectedOrgId } = normalizeOrgs(orgsRes.data);
  const folders = normalizeFolders(foldersRes.data);
  const recentNotes = normalizeNoteList(recentRes.data);

  void uiState.save({ lastOrgId: selectedOrgId ?? organization }).catch(() => {});

  return appOk({
    organizations,
    selectedOrgId: selectedOrgId ?? organization,
    folders,
    recentNotes,
  });
}

async function handleAppReadNote(
  args: Record<string, unknown>,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
  dbSchemaCache: Map<string, CachedDbSchema>,
) {
  const noteId = requireString(args.noteId, "noteId");
  const organization = optionalString(args.organization);
  const includeComments = args.includeComments !== false;
  const skipDbSchema = args.skipDbSchema === true;

  // Fetch note body and comment list in parallel (skipping heavy cleve_view_note unless comments exist!)
  const readPromise = cleve.callCleve("cleve_read_note", { noteId, organization });
  const commentsPromise = includeComments
    ? cleve
        .callCleve("cleve_list_note_comments", {
          noteId,
          status: "all",
          organization,
        })
        .catch(() => null)
    : Promise.resolve(null);

  const [readRes, commentsRes] = await Promise.all([readPromise, commentsPromise]);

  const note = normalizeNoteDetail(readRes.data, noteId);
  if (!note) {
    return appErr("UPSTREAM_ERROR", `Could not read Cleve document ${noteId}.`);
  }

  const comments = commentsRes ? normalizeComments(commentsRes.data) : undefined;
  const hasCommentThreads = Boolean(comments && comments.threads.length > 0);

  // Only fetch optional extras in parallel when genuinely needed:
  // 1) databaseProperties: serve immediately from 60s in-memory schema cache when fresh
  // 2) comment anchors via cleve_view_note: only when the doc actually has comment threads
  const dbFolderId = note.database?.folderId;
  const cachedSchema = dbFolderId ? dbSchemaCache.get(dbFolderId) : undefined;
  const schemaFresh =
    cachedSchema && Date.now() - cachedSchema.fetchedAt < DB_SCHEMA_CACHE_TTL_MS;

  let databaseProperties: CleveDatabaseProperty[] | undefined = schemaFresh
    ? cachedSchema.properties
    : undefined;

  const needDbFetch = Boolean(dbFolderId && !schemaFresh && !skipDbSchema);
  const needAnchorsFetch = Boolean(includeComments && hasCommentThreads);

  let anchors: CleveCommentAnchor[] | undefined;

  if (needDbFetch || needAnchorsFetch) {
    const [dbRes, viewRes] = await Promise.all([
      needDbFetch
        ? cleve
            .callCleve("cleve_read_database", {
              folderId: dbFolderId!,
              organization,
            })
            .catch(() => null)
        : Promise.resolve(null),
      needAnchorsFetch
        ? cleve.callCleve("cleve_view_note", { noteId, organization }).catch(() => null)
        : Promise.resolve(null),
    ]);

    if (dbRes && dbFolderId) {
      databaseProperties = normalizeDatabase(dbRes.data, dbFolderId).properties;
      dbSchemaCache.set(dbFolderId, {
        properties: databaseProperties,
        fetchedAt: Date.now(),
      });
    }

    if (viewRes) {
      const viewText =
        typeof viewRes.data === "string"
          ? viewRes.data
          : viewRes.text ||
            (typeof asObject(viewRes.data).text === "string"
              ? (asObject(viewRes.data).text as string)
              : "");
      const extractedAnchors = extractCommentAnchorsFromViewNote(viewText);
      if (extractedAnchors.length > 0) anchors = extractedAnchors;
    }
  }

  void uiState.save({ lastNoteId: note._id }).catch(() => {});

  return appOk({
    note,
    ...(comments ? { comments } : {}),
    ...(anchors ? { anchors } : {}),
    ...(databaseProperties ? { databaseProperties } : {}),
  });
}

async function handleAppCreateNote(
  args: Record<string, unknown>,
  cleve: CleveUpstreamClient,
  uiState: UiStateStore,
) {
  const title = optionalString(args.title);
  const content = optionalString(args.content);
  const folderId = optionalString(args.folderId);
  const isPinned = typeof args.isPinned === "boolean" ? args.isPinned : undefined;
  const organization = optionalString(args.organization);

  const res = await cleve.callCleve("cleve_create_note", {
    title,
    content,
    folderId,
    isPinned,
    organization,
  });

  let note = normalizeNoteDetail(res.data);
  const createdId = note?._id ?? extractCreatedNoteId(res.data, res.text);
  if (!note && createdId) {
    const readRes = await cleve.callCleve("cleve_read_note", {
      noteId: createdId,
      organization,
    });
    note = normalizeNoteDetail(readRes.data, createdId);
  }
  if (!note) {
    return appErr("UPSTREAM_ERROR", "Cleve created the document but did not return its ID.");
  }

  void uiState.save({ lastNoteId: note._id }).catch(() => {});
  return appOk({ note, rawText: res.text });
}

async function handleAppSaveNote(
  args: Record<string, unknown>,
  cleve: CleveUpstreamClient,
) {
  const noteId = requireString(args.noteId, "noteId");
  let title = optionalString(args.title);
  let content = typeof args.content === "string" ? args.content : undefined;
  const folderId =
    args.folderId === null
      ? null
      : typeof args.folderId === "string"
        ? args.folderId
        : undefined;
  const isPinned = typeof args.isPinned === "boolean" ? args.isPinned : undefined;
  const organization = optionalString(args.organization);
  const baseContent = typeof args.baseContent === "string" ? args.baseContent : undefined;
  const baseTitle = typeof args.baseTitle === "string" ? args.baseTitle : undefined;
  const expectedUpdatedAt =
    typeof args.expectedUpdatedAt === "number" ? args.expectedUpdatedAt : undefined;
  const force = args.force === true;

  let merged = false;

  // Optimistic concurrency guard + conservative 3-way merge:
  // Before calling cleve_edit_note (full-doc replace), verify whether Cleve changed
  // concurrently (by a teammate in the Cleve web app or by Antigravity MCP).
  if (!force && content !== undefined && (baseContent !== undefined || expectedUpdatedAt !== undefined)) {
    const latestRes = await cleve.callCleve("cleve_read_note", { noteId, organization });
    const remoteNote = normalizeNoteDetail(latestRes.data, noteId);

    if (remoteNote) {
      const remoteContentChanged =
        baseContent !== undefined
          ? remoteNote.content !== baseContent
          : expectedUpdatedAt !== undefined &&
            typeof remoteNote.updatedAt === "number" &&
            remoteNote.updatedAt !== expectedUpdatedAt;

      const remoteTitleChanged =
        baseTitle !== undefined && remoteNote.title !== baseTitle;
      const localTitleChanged =
        baseTitle !== undefined && title !== undefined && title !== baseTitle;

      if (remoteContentChanged || remoteTitleChanged) {
        // Resolve title cleanly if only one side edited it; conflict if both changed differently.
        let resolvedTitle = title;
        let titleConflict = false;
        if (remoteTitleChanged && localTitleChanged && title !== remoteNote.title) {
          titleConflict = true;
        } else if (remoteTitleChanged && !localTitleChanged) {
          resolvedTitle = remoteNote.title;
        }

        if (titleConflict || baseContent === undefined) {
          return appConflict(
            "This document was modified in Cleve while you were editing. Review the diff before saving.",
            remoteNote,
          );
        }

        const mergeResult = mergeThreeWay(baseContent, content, remoteNote.content);
        if (mergeResult.conflict) {
          return appConflict(
            "Overlapping edits detected with a newer version in Cleve. Review the diff before saving.",
            remoteNote,
          );
        }

        content = mergeResult.merged;
        title = resolvedTitle;
        merged = mergeResult.hadRemoteChanges || remoteTitleChanged;
      }
    }
  }

  const res = await cleve.callCleve("cleve_edit_note", {
    noteId,
    title,
    content,
    folderId,
    isPinned,
    organization,
  });

  const maybeNote = normalizeNoteDetail(res.data, noteId);
  const updatedAt = maybeNote?.updatedAt ?? Date.now();
  return appOk({
    noteId,
    ...(maybeNote
      ? {
          note: {
            ...maybeNote,
            ...(title !== undefined ? { title } : {}),
            ...(content !== undefined ? { content } : {}),
            updatedAt,
          },
        }
      : {}),
    updatedAt,
    ...(merged ? { merged: true as const } : {}),
    rawText: res.text,
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function loadAppHtml(appHtmlPath: string): Promise<string> {
  try {
    const html = await readFile(appHtmlPath, "utf8");
    if (html.trim().length > 0) return html;
  } catch (err) {
    console.error(`[cleve-ui] failed to read app.html at ${appHtmlPath}:`, err);
  }
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Cleve</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;background:#f6f5f3;color:#0b0a09">
  <h2>Cleve UI bundle missing</h2>
  <p>Expected bundled MCP App HTML at <code>${escapeHtmlSimple(appHtmlPath)}</code>. Run <code>npm run build</code> to generate <code>dist/app.html</code>.</p>
</body>
</html>`;
}

function escapeHtmlSimple(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function appOk<T extends Record<string, unknown>>(payload: T) {
  const result: AppToolResult<T> = { ok: true, ...payload };
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

function appErr(
  code: CleveToolError["code"],
  message: string,
  details?: string,
) {
  const result: AppToolResult<never> = {
    ok: false,
    error: { code, message, ...(details ? { details } : {}) },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

function appConflict(message: string, remoteNote: CleveNoteDetail) {
  const result = {
    ok: false as const,
    error: { code: "CONFLICT" as const, message },
    conflict: { remoteNote },
  };
  return {
    content: [{ type: "text", text: JSON.stringify(result) }],
    structuredContent: result,
  };
}

function asObject(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function optionalString(val: unknown): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function requireString(val: unknown, field: string): string {
  if (typeof val !== "string" || val.trim().length === 0) {
    throw new CleveUpstreamError("INVALID_ARGUMENT", `Missing required string argument: ${field}`);
  }
  return val;
}

function extractCreatedNoteId(data: unknown, text: string): string | undefined {
  const rec = asObject(data);
  const direct =
    optionalString(rec._id) ??
    optionalString(rec.noteId) ??
    optionalString(rec.id);
  if (direct) return direct;

  if (Array.isArray(rec.docs) && rec.docs.length > 0) {
    const first = asObject(rec.docs[0]);
    const id =
      optionalString(first.noteId) ??
      optionalString(first._id) ??
      optionalString(first.id);
    if (id) return id;
  }
  if (Array.isArray(rec.created) && rec.created.length > 0) {
    const first = asObject(rec.created[0]);
    const id =
      optionalString(first.noteId) ??
      optionalString(first._id) ??
      optionalString(first.id);
    if (id) return id;
  }

  const urlMatch = text.match(/\/notes\/([a-zA-Z0-9_-]+)/);
  if (urlMatch) return urlMatch[1];
  return undefined;
}

function toCleveToolError(err: unknown): CleveToolError {
  if (err instanceof CleveUpstreamError) {
    return {
      code: err.code,
      message: err.message,
      ...(err.details ? { details: err.details } : {}),
    };
  }
  if (err instanceof CleveAuthError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: "UPSTREAM_ERROR",
    message: err instanceof Error ? err.message : String(err),
  };
}
