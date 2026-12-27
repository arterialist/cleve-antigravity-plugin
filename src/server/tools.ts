import {
  APP_RESOURCE_URI,
  APP_TOOLS,
  CLEVE_CSP_RESOURCE_DOMAINS,
} from "../shared/protocol.ts";

export interface McpToolDefinition {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  _meta: Record<string, unknown>;
}

const SHARED_AUX_PANE_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      {
        type: "aux_pane",
        title: "Cleve",
        tabKey: "resourceUri",
        hideFloatingComposer: true,
      },
    ],
  },
};

const WORKSPACE_ENTRYPOINTS_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      {
        type: "aux_pane",
        title: "Cleve",
        tabKey: "resourceUri",
        hideFloatingComposer: true,
      },
      {
        type: "global",
        title: "Cleve",
      },
    ],
  },
};

const INLINE_PREVIEW_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
};

const APP_ONLY_META = {
  ui: { visibility: ["app"] },
};

export const RESOURCE_META = {
  ui: {
    prefersBorder: false,
    csp: {
      resourceDomains: [...CLEVE_CSP_RESOURCE_DOMAINS],
    },
  },
};

export const MODEL_VISIBLE_TOOLS: McpToolDefinition[] = [
  {
    name: "open_workspace",
    title: "Cleve",
    description:
      "Open the interactive Cleve workspace UI in the Antigravity side pane or full-page view to browse workspaces, folders, documents, databases, comments, and HTML blocks. All arguments are optional.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: {
          type: "string",
          description: "Optional Cleve document ID to open immediately.",
        },
        folderId: {
          type: "string",
          description: "Optional Cleve folder ID to select in the sidebar.",
        },
        databaseId: {
          type: "string",
          description: "Optional Cleve database folder ID to open immediately.",
        },
        organization: {
          type: "string",
          description: "Optional Cleve workspace org ID or exact name.",
        },
        searchQuery: {
          type: "string",
          description: "Optional initial search query.",
        },
        view: {
          type: "string",
          enum: ["doc", "database", "search", "recent"],
          description: "Optional initial view focus.",
        },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: WORKSPACE_ENTRYPOINTS_META,
  },
  {
    name: "open_note",
    title: "Open Cleve Document",
    description:
      "Open or refresh a specific Cleve document in the interactive Cleve side pane (supports preview, edit, split modes, and quote highlighting).",
    inputSchema: {
      type: "object",
      properties: {
        noteId: {
          type: "string",
          description: "Cleve document ID to open.",
        },
        organization: {
          type: "string",
          description: "Optional Cleve workspace org ID or exact name.",
        },
        mode: {
          type: "string",
          enum: ["preview", "edit", "split"],
          description: "Display mode for the document view (default preview).",
        },
        highlightQuote: {
          type: "string",
          description: "Optional verbatim excerpt to highlight and scroll to in the document.",
        },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: SHARED_AUX_PANE_META,
  },
  {
    name: "open_database",
    title: "Open Cleve Database",
    description:
      "Open a Cleve database folder in the interactive Cleve side pane with Table, Board, and Calendar views.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: {
          type: "string",
          description: "Cleve database folder ID to open.",
        },
        organization: {
          type: "string",
          description: "Optional Cleve workspace org ID or exact name.",
        },
        view: {
          type: "string",
          enum: ["table", "board", "calendar"],
          description: "Optional initial database view type.",
        },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: SHARED_AUX_PANE_META,
  },
  {
    name: "preview_note",
    title: "Preview Cleve Document",
    description:
      "Render a compact interactive Cleve document preview card directly inline in the conversation.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: {
          type: "string",
          description: "Cleve document ID to preview inline.",
        },
        organization: {
          type: "string",
          description: "Optional Cleve workspace org ID or exact name.",
        },
      },
      required: ["noteId"],
    },
    annotations: { readOnlyHint: true },
    _meta: INLINE_PREVIEW_META,
  },
];

const propertyValueSchema = {
  anyOf: [
    { type: "string" },
    { type: "number" },
    { type: "boolean" },
    { type: "array", items: { type: "string" } },
    { type: "null" },
  ],
};

const propertyValuesInputSchema = {
  anyOf: [
    {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          value: propertyValueSchema,
        },
        required: ["name", "value"],
      },
    },
    {
      type: "object",
      additionalProperties: propertyValueSchema,
    },
  ],
};

export const APP_ONLY_TOOLS: McpToolDefinition[] = [
  {
    name: APP_TOOLS.AUTH_STATUS,
    description: "Check Cleve OAuth authentication status.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.AUTH_START,
    description: "Start Clerk OAuth 2.0 PKCE + DCR sign-in flow and return authorization URL.",
    inputSchema: {
      type: "object",
      properties: {
        force: { type: "boolean" },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.AUTH_POLL,
    description: "Poll status of an active Cleve OAuth sign-in session.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string" },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.AUTH_SIGN_OUT,
    description: "Sign out of Cleve and clear local OAuth tokens.",
    inputSchema: { type: "object", properties: {} },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.BOOTSTRAP,
    description: "Fetch workspaces, folders, recent notes, and UI preferences in one roundtrip.",
    inputSchema: {
      type: "object",
      properties: {
        organization: { type: "string" },
        recentLimit: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.SWITCH_ORG,
    description: "Switch active Cleve workspace and return refreshed folders and recent notes.",
    inputSchema: {
      type: "object",
      properties: {
        organization: { type: "string" },
      },
      required: ["organization"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.LIST_FOLDER_NOTES,
    description: "List notes in a specific Cleve folder.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: { type: "string" },
        organization: { type: "string" },
      },
      required: ["folderId"],
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.SEARCH_NOTES,
    description: "Search Cleve notes using keyword or semantic search.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        searchType: { type: "string", enum: ["keyword", "semantic"] },
        folderId: { type: "string" },
        pinned: { type: "boolean" },
        limit: { type: "number" },
        organization: { type: "string" },
      },
      required: ["query"],
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.READ_NOTE,
    description: "Read a Cleve note along with optional comment threads, anchors, and database schema.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        includeComments: { type: "boolean" },
        skipDbSchema: { type: "boolean" },
        organization: { type: "string" },
      },
      required: ["noteId"],
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.CREATE_NOTE,
    description: "Create a new Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        content: { type: "string" },
        folderId: { type: "string" },
        isPinned: { type: "boolean" },
        organization: { type: "string" },
      },
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.SAVE_NOTE,
    description: "Save edits to a Cleve note with optimistic concurrency check and 3-way merge protection.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        title: { type: "string" },
        content: { type: "string" },
        folderId: { anyOf: [{ type: "string" }, { type: "null" }] },
        isPinned: { type: "boolean" },
        organization: { type: "string" },
        baseContent: { type: "string" },
        baseTitle: { type: "string" },
        expectedUpdatedAt: { type: "number" },
        force: { type: "boolean" },
      },
      required: ["noteId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.REPLACE_IN_NOTE,
    description: "Replace exact text inside a Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        oldText: { type: "string" },
        newText: { type: "string" },
        organization: { type: "string" },
      },
      required: ["noteId", "oldText", "newText"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.UPDATE_HTML_BLOCK,
    description: "Update an interactive html cleve-block inside a Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        html: { type: "string" },
        blockId: { type: "string" },
        index: { type: "integer", minimum: 0 },
        title: { type: "string" },
        newTitle: { type: "string" },
        organization: { type: "string" },
      },
      required: ["noteId", "html"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.PIN_NOTE,
    description: "Pin or unpin a Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        pinned: { type: "boolean" },
        organization: { type: "string" },
      },
      required: ["noteId", "pinned"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.DELETE_NOTE,
    description: "Move a Cleve note to the bin.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        organization: { type: "string" },
      },
      required: ["noteId"],
    },
    annotations: { destructiveHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.READ_DATABASE,
    description: "Read a Cleve database schema, views, and rows.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: { type: "string" },
        organization: { type: "string" },
      },
      required: ["folderId"],
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.SET_DOC_PROPERTIES,
    description: "Set database property values on one or more Cleve documents.",
    inputSchema: {
      type: "object",
      properties: {
        noteIds: { type: "array", items: { type: "string" } },
        values: propertyValuesInputSchema,
        organization: { type: "string" },
      },
      required: ["noteIds", "values"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.ADD_DATABASE_DOC,
    description: "Add a new entry doc to a Cleve database.",
    inputSchema: {
      type: "object",
      properties: {
        folderId: { type: "string" },
        title: { type: "string" },
        values: propertyValuesInputSchema,
        organization: { type: "string" },
      },
      required: ["folderId", "title"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.LIST_COMMENTS,
    description: "List comment threads on a Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        status: { type: "string", enum: ["open", "resolved", "all"] },
        organization: { type: "string" },
      },
      required: ["noteId"],
    },
    annotations: { readOnlyHint: true },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.ADD_COMMENT,
    description: "Add an inline comment anchored to a verbatim quote in a Cleve note.",
    inputSchema: {
      type: "object",
      properties: {
        noteId: { type: "string" },
        quote: { type: "string" },
        body: { type: "string" },
        organization: { type: "string" },
      },
      required: ["noteId", "quote", "body"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.REPLY_COMMENT,
    description: "Reply to an existing Cleve comment thread.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        body: { type: "string" },
        organization: { type: "string" },
      },
      required: ["threadId", "body"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.RESOLVE_COMMENT,
    description: "Resolve a Cleve comment thread with an optional closing reply.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: { type: "string" },
        body: { type: "string" },
        organization: { type: "string" },
      },
      required: ["threadId"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.CREATE_FOLDER,
    description: "Create a new folder in Cleve.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        parentId: { type: "string" },
        organization: { type: "string" },
      },
      required: ["name"],
    },
    _meta: APP_ONLY_META,
  },
  {
    name: APP_TOOLS.SAVE_UI_PREFS,
    description: "Persist Cleve MCP App UI preferences to plugin data directory.",
    inputSchema: {
      type: "object",
      properties: {
        themeVariant: { type: "string", enum: ["original", "paper", "calm"] },
        fullWidth: { type: "boolean" },
        lastOrgId: { anyOf: [{ type: "string" }, { type: "null" }] },
        lastNoteId: { anyOf: [{ type: "string" }, { type: "null" }] },
        lastFolderId: { anyOf: [{ type: "string" }, { type: "null" }] },
        activeTabId: { anyOf: [{ type: "string" }, { type: "null" }] },
        openTabs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: ["note", "database"] },
              title: { type: "string" },
              folderId: { anyOf: [{ type: "string" }, { type: "null" }] },
            },
            required: ["id", "kind", "title"],
          },
        },
      },
    },
    _meta: APP_ONLY_META,
  },
];

export const ALL_TOOLS: McpToolDefinition[] = [
  ...MODEL_VISIBLE_TOOLS,
  ...APP_ONLY_TOOLS,
];
