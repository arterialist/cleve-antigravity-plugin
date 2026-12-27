/**
 * Shared protocol contract between the Cleve Antigravity MCP server (`src/server/`)
 * and the Cleve MCP App UI (`src/ui/`).
 *
 * Single source of truth for resource URIs, normalized Cleve domain models,
 * model-visible tool structuredContent payloads, and app-only tool I/O.
 */

export const APP_RESOURCE_URI = "ui://cleve/workspace.html" as const;
export const APP_MIME_TYPE = "text/html;profile=mcp-app" as const;
export const CLEVE_WEB_BASE_URL = "https://app.cleve.ai" as const;

export const CLEVE_CSP_RESOURCE_DOMAINS = [
  "https://app.cleve.ai",
  "https://*.cleve.ai",
  "https://cdnjs.cloudflare.com",
  "https://cdn.jsdelivr.net",
  "https://unpkg.com",
] as const;

// ---------------------------------------------------------------------------
// Error Model
// ---------------------------------------------------------------------------

export type CleveErrorCode =
  | "NOT_AUTHENTICATED"
  | "UPSTREAM_ERROR"
  | "NETWORK_ERROR"
  | "INVALID_ARGUMENT"
  | "AUTH_IN_PROGRESS"
  | "AUTH_FAILED"
  | "CONFLICT";

export interface CleveToolError {
  code: CleveErrorCode;
  message: string;
  details?: string;
}

export type AppToolResult<T extends Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; error: CleveToolError };

// ---------------------------------------------------------------------------
// Normalized Cleve Domain Types
// ---------------------------------------------------------------------------

export interface CleveOrg {
  orgId: string;
  name: string;
  role?: string;
  selected?: boolean;
}

export interface CleveFolder {
  _id: string;
  name: string;
  parentId?: string | null;
  isDatabase?: boolean;
  orgId?: string;
  userId?: string;
  url: string;
  isPublic?: boolean;
  isPublished?: boolean;
  _creationTime?: number;
}

export type ClevePropertyValue = string | number | boolean | string[] | null;

export interface CleveNoteSummary {
  _id: string;
  title: string;
  contentPreview?: string;
  folderId?: string | null;
  isPinned?: boolean;
  kind?: string;
  orgId?: string;
  updatedAt?: number | string;
  _creationTime?: number;
  url: string;
}

export interface CleveNoteDetail {
  _id: string;
  title: string;
  content: string;
  folderId?: string | null;
  isPinned?: boolean;
  kind?: string;
  permission?: string;
  canManageSharing?: boolean;
  updatedAt?: number | string;
  _creationTime?: number;
  orgId?: string;
  url: string;
  properties?: Record<string, ClevePropertyValue>;
  database?: {
    folderId: string;
    name: string;
  };
  workspace?: {
    orgId?: string;
    name?: string;
    member?: boolean;
    note?: string;
  };
}

export interface CleveCommentReply {
  id?: string;
  body: string;
  authorName?: string;
  authorId?: string;
  createdAt?: number | string;
}

export interface CleveCommentThread {
  threadId: string;
  quote?: string;
  status: "open" | "resolved";
  orphaned?: boolean;
  authorName?: string;
  createdAt?: number | string;
  resolvedAt?: number | string;
  body?: string;
  replies: CleveCommentReply[];
}

export interface CleveCommentAnchor {
  threadId: string;
  quote: string;
}

export type CleveDatabasePropertyType =
  | "text"
  | "number"
  | "select"
  | "multiSelect"
  | "status"
  | "date"
  | "person"
  | "url"
  | "checkbox"
  | string;

export interface CleveDatabasePropertyOption {
  name: string;
  color?: string;
}

export interface CleveDatabaseProperty {
  name: string;
  type: CleveDatabasePropertyType;
  options?: CleveDatabasePropertyOption[];
}

export interface CleveDatabaseView {
  name: string;
  type: "table" | "board" | "calendar" | string;
  groupBy?: string;
  dateProperty?: string;
}

export interface CleveDatabaseRow {
  noteId: string;
  title: string;
  url: string;
  values: Record<string, ClevePropertyValue>;
}

export interface CleveDatabase {
  canEdit: boolean;
  folderId: string;
  name: string;
  properties: CleveDatabaseProperty[];
  views: CleveDatabaseView[];
  rows: CleveDatabaseRow[];
}

export interface ClevePropertyInput {
  name: string;
  value: ClevePropertyValue;
}

// ---------------------------------------------------------------------------
// Persisted UI State (stored server-side in `${dataDir}/ui-state.json`)
// ---------------------------------------------------------------------------

export interface CleveOpenTab {
  id: string;
  kind: "note" | "database";
  title: string;
  folderId?: string | null;
}

export interface CleveChatLink {
  kind: "note" | "folder";
  id: string;
  url: string;
  title?: string;
  mentionCount: number;
}

export type CleveThemeVariant = "original" | "paper" | "calm";

export interface CleveUiPrefs {
  themeVariant?: CleveThemeVariant;
  fullWidth?: boolean;
  sidebarCollapsed?: boolean;
  lastOrgId?: string | null;
  lastNoteId?: string | null;
  lastFolderId?: string | null;
  openTabs?: CleveOpenTab[];
  activeTabId?: string | null;
}

// ---------------------------------------------------------------------------
// Model-Visible Tool Structured Payloads (delivered via app.ontoolresult)
// ---------------------------------------------------------------------------

export interface OpenWorkspacePayload {
  kind: "workspace";
  authenticated: boolean;
  initialTarget: {
    noteId?: string;
    folderId?: string;
    databaseId?: string;
    organization?: string;
    searchQuery?: string;
    view?: "doc" | "database" | "search" | "recent";
  };
  summary: string;
  prefs?: CleveUiPrefs;
}

export interface OpenNotePayload {
  kind: "note";
  authenticated: boolean;
  noteId?: string;
  organization?: string;
  mode?: "preview" | "edit" | "split";
  highlightQuote?: string;
  noteTitle?: string;
  noteUrl?: string;
}

export interface OpenDatabasePayload {
  kind: "database";
  authenticated: boolean;
  folderId?: string;
  organization?: string;
  view?: "table" | "board" | "calendar";
  databaseName?: string;
}

export interface PreviewNotePayload {
  kind: "inline_preview";
  authenticated: boolean;
  noteId: string;
  organization?: string;
  note?: CleveNoteDetail;
  databaseProperties?: CleveDatabaseProperty[];
  error?: CleveToolError;
}

export type CleveHostToolPayload =
  | OpenWorkspacePayload
  | OpenNotePayload
  | OpenDatabasePayload
  | PreviewNotePayload;

// ---------------------------------------------------------------------------
// App-Only Tool Names, Arguments, and Structured Results
// ---------------------------------------------------------------------------

export const APP_TOOLS = {
  AUTH_STATUS: "app_auth_status",
  AUTH_START: "app_auth_start",
  AUTH_POLL: "app_auth_poll",
  AUTH_SIGN_OUT: "app_auth_sign_out",
  BOOTSTRAP: "app_bootstrap",
  SWITCH_ORG: "app_switch_org",
  LIST_FOLDER_NOTES: "app_list_folder_notes",
  SEARCH_NOTES: "app_search_notes",
  READ_NOTE: "app_read_note",
  CREATE_NOTE: "app_create_note",
  SAVE_NOTE: "app_save_note",
  REPLACE_IN_NOTE: "app_replace_in_note",
  UPDATE_HTML_BLOCK: "app_update_html_block",
  PIN_NOTE: "app_pin_note",
  DELETE_NOTE: "app_delete_note",
  READ_DATABASE: "app_read_database",
  SET_DOC_PROPERTIES: "app_set_doc_properties",
  ADD_DATABASE_DOC: "app_add_database_doc",
  LIST_COMMENTS: "app_list_comments",
  ADD_COMMENT: "app_add_comment",
  REPLY_COMMENT: "app_reply_comment",
  RESOLVE_COMMENT: "app_resolve_comment",
  CREATE_FOLDER: "app_create_folder",
  SAVE_UI_PREFS: "app_save_ui_prefs",
  CHAT_LINKS: "app_chat_links",
} as const;

export type AppToolName = (typeof APP_TOOLS)[keyof typeof APP_TOOLS];

export interface AppToolMap {
  app_auth_status: {
    args: Record<string, never>;
    result: AppToolResult<{
      authenticated: boolean;
      accountHint?: string;
      expiresAt?: number;
      pendingAuth?: {
        authUrl: string;
        startedAt: number;
      };
    }>;
  };
  app_auth_start: {
    args: { force?: boolean };
    result: AppToolResult<{
      authUrl: string;
      state: string;
      callbackUrl: string;
    }>;
  };
  app_auth_poll: {
    args: { state?: string };
    result: AppToolResult<{
      status: "authenticated" | "pending" | "error" | "idle";
      error?: string;
      accountHint?: string;
    }>;
  };
  app_auth_sign_out: {
    args: Record<string, never>;
    result: AppToolResult<{
      signedOut: true;
    }>;
  };
  app_bootstrap: {
    args: { organization?: string; recentLimit?: number };
    result: AppToolResult<{
      authenticated: true;
      organizations: CleveOrg[];
      selectedOrgId: string | null;
      folders: CleveFolder[];
      recentNotes: CleveNoteSummary[];
      prefs: CleveUiPrefs;
    }>;
  };
  app_switch_org: {
    args: { organization: string };
    result: AppToolResult<{
      organizations: CleveOrg[];
      selectedOrgId: string | null;
      folders: CleveFolder[];
      recentNotes: CleveNoteSummary[];
    }>;
  };
  app_list_folder_notes: {
    args: { folderId: string; organization?: string };
    result: AppToolResult<{
      folderId: string;
      notes: CleveNoteSummary[];
    }>;
  };
  app_search_notes: {
    args: {
      query: string;
      searchType?: "keyword" | "semantic";
      folderId?: string;
      pinned?: boolean;
      limit?: number;
      organization?: string;
    };
    result: AppToolResult<{
      query: string;
      searchType: "keyword" | "semantic";
      notes: CleveNoteSummary[];
    }>;
  };
  app_read_note: {
    args: {
      noteId: string;
      includeComments?: boolean;
      skipDbSchema?: boolean;
      organization?: string;
    };
    result: AppToolResult<{
      note: CleveNoteDetail;
      comments?: {
        count: number;
        threads: CleveCommentThread[];
        truncated?: boolean;
      };
      anchors?: CleveCommentAnchor[];
      databaseProperties?: CleveDatabaseProperty[];
    }>;
  };
  app_create_note: {
    args: {
      title?: string;
      content?: string;
      folderId?: string;
      isPinned?: boolean;
      organization?: string;
    };
    result: AppToolResult<{
      note: CleveNoteDetail;
      rawText?: string;
    }>;
  };
  app_save_note: {
    args: {
      noteId: string;
      title?: string;
      content?: string;
      folderId?: string | null;
      isPinned?: boolean;
      organization?: string;
      /** Exact server content this local edit started from (enables 3-way merge & conflict guard). */
      baseContent?: string;
      /** Exact server title this local edit started from. */
      baseTitle?: string;
      /** Last known server updatedAt timestamp (ms). */
      expectedUpdatedAt?: number;
      /** Explicit user override to overwrite remote changes after reviewing a conflict. */
      force?: boolean;
    };
    result:
      | {
          ok: true;
          noteId: string;
          note?: CleveNoteDetail;
          updatedAt: number;
          merged?: boolean;
          rawText?: string;
        }
      | {
          ok: false;
          error: CleveToolError;
          conflict?: {
            remoteNote: CleveNoteDetail;
          };
        };
  };
  app_replace_in_note: {
    args: {
      noteId: string;
      oldText: string;
      newText: string;
      organization?: string;
    };
    result: AppToolResult<{
      noteId: string;
      rawText?: string;
    }>;
  };
  app_update_html_block: {
    args: {
      noteId: string;
      html: string;
      blockId?: string;
      index?: number;
      title?: string;
      newTitle?: string;
      organization?: string;
    };
    result: AppToolResult<{
      noteId: string;
      rawText?: string;
    }>;
  };
  app_pin_note: {
    args: {
      noteId: string;
      pinned: boolean;
      organization?: string;
    };
    result: AppToolResult<{
      noteId: string;
      pinned: boolean;
    }>;
  };
  app_delete_note: {
    args: {
      noteId: string;
      organization?: string;
    };
    result: AppToolResult<{
      noteId: string;
    }>;
  };
  app_read_database: {
    args: {
      folderId: string;
      organization?: string;
    };
    result: AppToolResult<{
      database: CleveDatabase;
    }>;
  };
  app_set_doc_properties: {
    args: {
      noteIds: string[];
      values: ClevePropertyInput[] | Record<string, ClevePropertyValue>;
      organization?: string;
    };
    result: AppToolResult<{
      noteIds: string[];
      rawText?: string;
    }>;
  };
  app_add_database_doc: {
    args: {
      folderId: string;
      title: string;
      values?: ClevePropertyInput[] | Record<string, ClevePropertyValue>;
      organization?: string;
    };
    result: AppToolResult<{
      folderId: string;
      noteId?: string;
      title: string;
      rawText?: string;
    }>;
  };
  app_list_comments: {
    args: {
      noteId: string;
      status?: "open" | "resolved" | "all";
      organization?: string;
    };
    result: AppToolResult<{
      noteId: string;
      count: number;
      threads: CleveCommentThread[];
      truncated?: boolean;
    }>;
  };
  app_add_comment: {
    args: {
      noteId: string;
      quote: string;
      body: string;
      organization?: string;
    };
    result: AppToolResult<{
      threadId?: string;
      quotedText?: string;
      rawText?: string;
    }>;
  };
  app_reply_comment: {
    args: {
      threadId: string;
      body: string;
      organization?: string;
    };
    result: AppToolResult<{
      threadId: string;
      rawText?: string;
    }>;
  };
  app_resolve_comment: {
    args: {
      threadId: string;
      body?: string;
      organization?: string;
    };
    result: AppToolResult<{
      threadId: string;
      rawText?: string;
    }>;
  };
  app_create_folder: {
    args: {
      name: string;
      parentId?: string;
      organization?: string;
    };
    result: AppToolResult<{
      folder?: CleveFolder;
      rawText?: string;
    }>;
  };
  app_save_ui_prefs: {
    args: Partial<CleveUiPrefs>;
    result: AppToolResult<{
      prefs: CleveUiPrefs;
    }>;
  };
  app_chat_links: {
    args: {
      conversationId?: string;
    };
    result: AppToolResult<{
      conversationId: string | null;
      links: CleveChatLink[];
    }>;
  };
}
