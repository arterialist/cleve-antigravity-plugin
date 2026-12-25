import {
  CLEVE_WEB_BASE_URL,
  type CleveCommentAnchor,
  type CleveCommentReply,
  type CleveCommentThread,
  type CleveDatabase,
  type CleveDatabaseProperty,
  type CleveDatabasePropertyOption,
  type CleveDatabaseRow,
  type CleveDatabaseView,
  type CleveFolder,
  type CleveNoteDetail,
  type CleveNoteSummary,
  type CleveOrg,
  type ClevePropertyInput,
  type ClevePropertyValue,
} from "../shared/protocol.ts";

export interface RawMcpToolResponse {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface ExtractedCleveResult {
  data: unknown;
  text: string;
  isError: boolean;
}

/**
 * Resiliently extracts data from an upstream Cleve MCP `CallToolResult`.
 * Cleve tools may return `structuredContent: { text, data }`, a raw object in
 * `structuredContent`, JSON serialized inside `content[0].text`, or plain text.
 */
export function extractCleveResult(res: RawMcpToolResponse | unknown): ExtractedCleveResult {
  if (!res || typeof res !== "object") {
    return { data: res, text: typeof res === "string" ? res : "", isError: false };
  }

  const r = res as RawMcpToolResponse;
  const textParts = Array.isArray(r.content)
    ? r.content
        .filter((block) => block && block.type === "text" && typeof block.text === "string")
        .map((block) => block.text as string)
    : [];
  let text = textParts.join("\n").trim();
  const isError = Boolean(r.isError);

  const sc = r.structuredContent;
  if (sc !== undefined && sc !== null) {
    if (typeof sc === "object" && !Array.isArray(sc)) {
      const scObj = sc as Record<string, unknown>;
      if (!text && typeof scObj.text === "string") {
        text = scObj.text;
      }
      if ("data" in scObj && scObj.data !== undefined) {
        return { data: scObj.data, text, isError };
      }
      return { data: scObj, text, isError };
    }
    return { data: sc, text, isError };
  }

  if (text) {
    const parsed = tryParseJson(text);
    if (parsed !== undefined) {
      if (
        parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        "data" in (parsed as Record<string, unknown>) &&
        (parsed as Record<string, unknown>).data !== undefined
      ) {
        const obj = parsed as Record<string, unknown>;
        return {
          data: obj.data,
          text: typeof obj.text === "string" ? obj.text : text,
          isError,
        };
      }
      return { data: parsed, text, isError };
    }
  }

  return { data: { text }, text, isError };
}

function tryParseJson(input: string): unknown {
  const trimmed = input.trim();
  if (!trimmed) return undefined;
  const first = trimmed[0];
  if (first !== "{" && first !== "[") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function asString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function asBool(val: unknown): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

export function normalizeOrgs(data: unknown): {
  organizations: CleveOrg[];
  selectedOrgId: string | null;
} {
  let rawList: unknown[] = [];
  let selectedOrgId: string | null = null;

  if (Array.isArray(data)) {
    rawList = data;
  } else {
    const obj = asRecord(data);
    if (obj) {
      if (Array.isArray(obj.organizations)) rawList = obj.organizations;
      else if (Array.isArray(obj.orgs)) rawList = obj.orgs;
      else if (Array.isArray(obj.workspaces)) rawList = obj.workspaces;
      selectedOrgId =
        asString(obj.selectedOrgId) ?? asString(obj.currentOrgId) ?? null;
    }
  }

  const organizations: CleveOrg[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const orgId = asString(rec.orgId) ?? asString(rec.id) ?? asString(rec._id);
    if (!orgId) continue;
    const name = asString(rec.name) ?? orgId;
    const selected = asBool(rec.selected);
    if (selected && !selectedOrgId) selectedOrgId = orgId;
    organizations.push({
      orgId,
      name,
      ...(asString(rec.role) ? { role: asString(rec.role) } : {}),
      ...(selected !== undefined ? { selected } : {}),
    });
  }

  if (!selectedOrgId && organizations.length === 1) {
    selectedOrgId = organizations[0].orgId;
  }

  return { organizations, selectedOrgId };
}

export function normalizeFolders(data: unknown): CleveFolder[] {
  let rawList: unknown[] = [];
  if (Array.isArray(data)) {
    rawList = data;
  } else {
    const obj = asRecord(data);
    if (obj) {
      if (Array.isArray(obj.folders)) rawList = obj.folders;
      else if (Array.isArray(obj.items)) rawList = obj.items;
      else if (Array.isArray(obj.results)) rawList = obj.results;
    }
  }

  const folders: CleveFolder[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec._id) ?? asString(rec.id) ?? asString(rec.folderId);
    if (!id) continue;
    const parentIdRaw = rec.parentId;
    const parentId =
      typeof parentIdRaw === "string" && parentIdRaw.length > 0
        ? parentIdRaw
        : null;
    folders.push({
      _id: id,
      name: asString(rec.name) ?? "Untitled folder",
      parentId,
      isDatabase: Boolean(rec.isDatabase),
      ...(asString(rec.orgId) ? { orgId: asString(rec.orgId) } : {}),
      ...(asString(rec.userId) ? { userId: asString(rec.userId) } : {}),
      url: asString(rec.url) ?? `${CLEVE_WEB_BASE_URL}/folders/${id}`,
      ...(asBool(rec.isPublic) !== undefined ? { isPublic: asBool(rec.isPublic) } : {}),
      ...(asBool(rec.isPublished) !== undefined ? { isPublished: asBool(rec.isPublished) } : {}),
      ...(asNumber(rec._creationTime) !== undefined
        ? { _creationTime: asNumber(rec._creationTime) }
        : {}),
    });
  }
  return folders;
}

export function normalizeNoteList(data: unknown): CleveNoteSummary[] {
  let rawList: unknown[] = [];
  if (Array.isArray(data)) {
    rawList = data;
  } else {
    const obj = asRecord(data);
    if (obj) {
      if (Array.isArray(obj.notes)) rawList = obj.notes;
      else if (Array.isArray(obj.docs)) rawList = obj.docs;
      else if (Array.isArray(obj.results)) rawList = obj.results;
      else if (Array.isArray(obj.items)) rawList = obj.items;
    }
  }

  const notes: CleveNoteSummary[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec._id) ?? asString(rec.id) ?? asString(rec.noteId);
    if (!id) continue;
    const rawContent = asString(rec.content) ?? asString(rec.preview) ?? asString(rec.snippet);
    const title =
      asString(rec.title) || extractHeadingTitle(rawContent) || "Untitled";
    notes.push({
      _id: id,
      title,
      ...(rawContent !== undefined ? { contentPreview: rawContent.slice(0, 320) } : {}),
      folderId:
        typeof rec.folderId === "string" && rec.folderId.length > 0
          ? rec.folderId
          : null,
      isPinned: Boolean(rec.isPinned),
      ...(asString(rec.kind) ? { kind: asString(rec.kind) } : {}),
      ...(asString(rec.orgId) ? { orgId: asString(rec.orgId) } : {}),
      ...(rec.updatedAt !== undefined
        ? { updatedAt: rec.updatedAt as number | string }
        : {}),
      ...(asNumber(rec._creationTime) !== undefined
        ? { _creationTime: asNumber(rec._creationTime) }
        : {}),
      url: asString(rec.url) ?? `${CLEVE_WEB_BASE_URL}/notes/${id}`,
    });
  }
  return notes;
}

export function normalizeNoteDetail(data: unknown, fallbackId?: string): CleveNoteDetail | null {
  let rec = asRecord(data);
  if (!rec) return null;
  if (asRecord(rec.note)) rec = asRecord(rec.note)!;
  else if (asRecord(rec.doc)) rec = asRecord(rec.doc)!;

  const id =
    asString(rec._id) ?? asString(rec.id) ?? asString(rec.noteId) ?? fallbackId;
  if (!id) return null;

  const content = asString(rec.content) ?? asString(rec.markdown) ?? "";
  const title = asString(rec.title) || extractHeadingTitle(content) || "Untitled";

  const properties = normalizePropertyMap(rec.properties);
  const dbRec = asRecord(rec.database);
  const database =
    dbRec && (asString(dbRec.folderId) || asString(dbRec._id) || asString(dbRec.id))
      ? {
          folderId:
            asString(dbRec.folderId) ?? asString(dbRec._id) ?? asString(dbRec.id)!,
          name: asString(dbRec.name) ?? "Database",
        }
      : undefined;

  const wsRec = asRecord(rec.workspace);
  const workspace = wsRec
    ? {
        ...(asString(wsRec.orgId) ? { orgId: asString(wsRec.orgId) } : {}),
        ...(asString(wsRec.name) ? { name: asString(wsRec.name) } : {}),
        ...(asBool(wsRec.member) !== undefined ? { member: asBool(wsRec.member) } : {}),
        ...(asString(wsRec.note) ? { note: asString(wsRec.note) } : {}),
      }
    : undefined;

  return {
    _id: id,
    title,
    content,
    folderId:
      typeof rec.folderId === "string" && rec.folderId.length > 0
        ? rec.folderId
        : null,
    isPinned: Boolean(rec.isPinned),
    ...(asString(rec.kind) ? { kind: asString(rec.kind) } : {}),
    ...(asString(rec.permission) ? { permission: asString(rec.permission) } : {}),
    ...(asBool(rec.canManageSharing) !== undefined
      ? { canManageSharing: asBool(rec.canManageSharing) }
      : {}),
    ...(rec.updatedAt !== undefined
      ? { updatedAt: rec.updatedAt as number | string }
      : {}),
    ...(asNumber(rec._creationTime) !== undefined
      ? { _creationTime: asNumber(rec._creationTime) }
      : {}),
    ...(asString(rec.orgId) ? { orgId: asString(rec.orgId) } : {}),
    url: asString(rec.url) ?? `${CLEVE_WEB_BASE_URL}/notes/${id}`,
    ...(properties ? { properties } : {}),
    ...(database ? { database } : {}),
    ...(workspace ? { workspace } : {}),
  };
}

export function normalizeDatabase(data: unknown, fallbackFolderId: string): CleveDatabase {
  const rec = asRecord(data) ?? {};
  const folderId =
    asString(rec.folderId) ?? asString(rec._id) ?? asString(rec.id) ?? fallbackFolderId;
  const name = asString(rec.name) ?? "Database";
  const canEdit = rec.canEdit !== undefined ? Boolean(rec.canEdit) : true;

  const rawProps = Array.isArray(rec.properties) ? rec.properties : [];
  const properties: CleveDatabaseProperty[] = [];
  for (const p of rawProps) {
    const pRec = asRecord(p);
    if (!pRec) continue;
    const pName = asString(pRec.name);
    if (!pName) continue;
    const options = normalizePropertyOptions(pRec.options);
    properties.push({
      name: pName,
      type: asString(pRec.type) ?? "text",
      ...(options ? { options } : {}),
    });
  }

  const rawViews = Array.isArray(rec.views) ? rec.views : [];
  const views: CleveDatabaseView[] = [];
  for (const v of rawViews) {
    const vRec = asRecord(v);
    if (!vRec) continue;
    const type = asString(vRec.type) ?? "table";
    views.push({
      name: asString(vRec.name) ?? capitalize(type),
      type,
      ...(asString(vRec.groupBy) ? { groupBy: asString(vRec.groupBy) } : {}),
      ...(asString(vRec.dateProperty)
        ? { dateProperty: asString(vRec.dateProperty) }
        : {}),
    });
  }
  if (views.length === 0) {
    views.push({ name: "Table", type: "table" });
  }

  const rawRows =
    (Array.isArray(rec.docs) && rec.docs) ||
    (Array.isArray(rec.rows) && rec.rows) ||
    (Array.isArray(rec.notes) && rec.notes) ||
    (Array.isArray(rec.items) && rec.items) ||
    [];

  const rows: CleveDatabaseRow[] = [];
  for (const r of rawRows) {
    const rRec = asRecord(r);
    if (!rRec) continue;
    const noteId =
      asString(rRec.noteId) ?? asString(rRec._id) ?? asString(rRec.id);
    if (!noteId) continue;
    const values =
      normalizePropertyMap(rRec.values) ??
      normalizePropertyMap(rRec.properties) ??
      {};
    rows.push({
      noteId,
      title: asString(rRec.title) ?? "Untitled",
      url: asString(rRec.url) ?? `${CLEVE_WEB_BASE_URL}/notes/${noteId}`,
      values,
    });
  }

  return { canEdit, folderId, name, properties, views, rows };
}

function normalizePropertyOptions(raw: unknown): CleveDatabasePropertyOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CleveDatabasePropertyOption[] = [];
  for (const opt of raw) {
    if (typeof opt === "string") {
      out.push({ name: opt });
    } else {
      const rec = asRecord(opt);
      if (!rec) continue;
      const name = asString(rec.name) ?? asString(rec.label) ?? asString(rec.value);
      if (!name) continue;
      out.push({
        name,
        ...(asString(rec.color) ? { color: asString(rec.color) } : {}),
      });
    }
  }
  return out.length > 0 ? out : undefined;
}

export function normalizePropertyMap(
  raw: unknown,
): Record<string, ClevePropertyValue> | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const out: Record<string, ClevePropertyValue> = {};
  for (const [key, val] of Object.entries(rec)) {
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      out[key] = val;
    } else if (Array.isArray(val)) {
      out[key] = val.map((v) => String(v));
    } else if (val !== undefined) {
      out[key] = String(val);
    }
  }
  return out;
}

export function normalizePropertyInputs(
  input: ClevePropertyInput[] | Record<string, ClevePropertyValue> | undefined,
): ClevePropertyInput[] {
  if (!input) return [];
  if (Array.isArray(input)) {
    return input.filter(
      (item) => item && typeof item.name === "string" && item.name.length > 0,
    );
  }
  return Object.entries(input).map(([name, value]) => ({ name, value }));
}

export function normalizeComments(data: unknown): {
  count: number;
  threads: CleveCommentThread[];
  truncated?: boolean;
} {
  const rec = asRecord(data);
  const rawThreads = Array.isArray(data)
    ? data
    : rec && Array.isArray(rec.threads)
      ? rec.threads
      : rec && Array.isArray(rec.comments)
        ? rec.comments
        : [];

  const threads: CleveCommentThread[] = [];
  for (const item of rawThreads) {
    const tRec = asRecord(item);
    if (!tRec) continue;
    const threadId =
      asString(tRec.threadId) ?? asString(tRec._id) ?? asString(tRec.id);
    if (!threadId) continue;

    const rawReplies =
      (Array.isArray(tRec.replies) && tRec.replies) ||
      (Array.isArray(tRec.comments) && tRec.comments) ||
      (Array.isArray(tRec.messages) && tRec.messages) ||
      [];

    const replies: CleveCommentReply[] = [];
    for (const rep of rawReplies) {
      const rRec = asRecord(rep);
      if (!rRec) continue;
      const body = asString(rRec.body) ?? asString(rRec.text) ?? asString(rRec.content) ?? "";
      if (!body) continue;
      const authorRec = asRecord(rRec.author);
      replies.push({
        ...(asString(rRec.id) ?? asString(rRec._id)
          ? { id: asString(rRec.id) ?? asString(rRec._id) }
          : {}),
        body,
        ...(asString(rRec.authorName) ?? asString(authorRec?.name)
          ? { authorName: asString(rRec.authorName) ?? asString(authorRec?.name) }
          : {}),
        ...(asString(rRec.authorId) ?? asString(authorRec?.id)
          ? { authorId: asString(rRec.authorId) ?? asString(authorRec?.id) }
          : {}),
        ...(rRec.createdAt !== undefined
          ? { createdAt: rRec.createdAt as number | string }
          : rRec._creationTime !== undefined
            ? { createdAt: rRec._creationTime as number }
            : {}),
      });
    }

    const statusRaw = asString(tRec.status)?.toLowerCase();
    const status: "open" | "resolved" =
      statusRaw === "resolved" || Boolean(tRec.resolved) || Boolean(tRec.resolvedAt)
        ? "resolved"
        : "open";

    const authorRec = asRecord(tRec.author);
    threads.push({
      threadId,
      ...(asString(tRec.quote) ?? asString(tRec.quotedText) ?? asString(tRec.anchorText)
        ? {
            quote:
              asString(tRec.quote) ??
              asString(tRec.quotedText) ??
              asString(tRec.anchorText),
          }
        : {}),
      status,
      ...(asBool(tRec.orphaned) !== undefined ? { orphaned: asBool(tRec.orphaned) } : {}),
      ...(asString(tRec.authorName) ?? asString(authorRec?.name)
        ? { authorName: asString(tRec.authorName) ?? asString(authorRec?.name) }
        : {}),
      ...(asString(tRec.body) ?? asString(tRec.text)
        ? { body: asString(tRec.body) ?? asString(tRec.text) }
        : {}),
      ...(tRec.createdAt !== undefined
        ? { createdAt: tRec.createdAt as number | string }
        : tRec._creationTime !== undefined
          ? { createdAt: tRec._creationTime as number }
          : {}),
      ...(tRec.resolvedAt !== undefined
        ? { resolvedAt: tRec.resolvedAt as number | string }
        : {}),
      replies,
    });
  }

  return {
    count: (rec && asNumber(rec.count)) ?? threads.length,
    threads,
    ...(rec && asBool(rec.truncated) !== undefined ? { truncated: asBool(rec.truncated) } : {}),
  };
}

/**
 * Extracts `<span data-comment-thread="THREAD_ID">...</span>` inline comment anchors
 * returned by `cleve_view_note`, stripping line-number prefixes where necessary.
 */
export function extractCommentAnchorsFromViewNote(viewText: string): CleveCommentAnchor[] {
  if (!viewText) return [];
  const docPart = viewText.split(/\n## Open comments\b/i)[0] ?? viewText;
  // Strip leading line-number gutter (`   12\t`) so multi-line anchors join cleanly.
  const cleaned = docPart.replace(/^\s*\d+\t/gm, "");
  const anchors: CleveCommentAnchor[] = [];
  const seen = new Set<string>();
  const regex = /<span\s+[^>]*data-comment-thread=["']([^"']+)["'][^>]*>([\s\S]*?)<\/span>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const threadId = match[1].trim();
    const quote = match[2].replace(/<[^>]+>/g, "").trim();
    if (!threadId || !quote) continue;
    const key = `${threadId}::${quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    anchors.push({ threadId, quote });
  }
  return anchors;
}

function extractHeadingTitle(markdown: string | undefined): string | undefined {
  if (!markdown) return undefined;
  const match = markdown.match(/^\s*#\s+(.+)$/m);
  return match ? match[1].trim() : undefined;
}

function capitalize(str: string): string {
  return str ? str[0].toUpperCase() + str.slice(1) : str;
}
