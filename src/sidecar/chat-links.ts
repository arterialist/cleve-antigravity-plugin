import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { CLEVE_WEB_BASE_URL, type CleveChatLink } from "../shared/protocol.ts";

const CONV_ID_RE = /^[0-9a-f-]{8,}$/i;
const PLACEHOLDER_IDS = new Set([
  "note_id",
  "noteid",
  "folder_id",
  "folderid",
  "id",
  "example",
  "placeholder",
]);

function isValidConversationId(id: string): boolean {
  return typeof id === "string" && CONV_ID_RE.test(id) && !id.includes("..");
}

function isRealCleveId(id: string): boolean {
  if (!id || id.length < 8 || id.length > 64) return false;
  if (PLACEHOLDER_IDS.has(id.toLowerCase())) return false;
  return /^[a-z0-9_-]+$/i.test(id);
}

function getAppDataDir(): string {
  return process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), ".gemini", "antigravity");
}

/**
 * Strictly read-only scan of the active conversation's own `transcript.jsonl`
 * to discover every Cleve note & folder/database link mentioned in that chat.
 */
export function scanConversationCleveLinks(
  conversationId: string,
  appDataDir = getAppDataDir(),
): CleveChatLink[] {
  if (!isValidConversationId(conversationId)) return [];

  const brainDir = join(appDataDir, "brain");
  if (!existsSync(brainDir)) return [];

  let realBrain: string;
  try {
    realBrain = realpathSync(brainDir);
  } catch {
    return [];
  }
  const brainPrefix = realBrain.endsWith(sep) ? realBrain : realBrain + sep;

  const transcriptPath = join(brainDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (!existsSync(transcriptPath)) return [];

  let realTranscript: string;
  try {
    realTranscript = realpathSync(transcriptPath);
  } catch {
    return [];
  }
  if (!realTranscript.startsWith(brainPrefix)) return [];

  let raw: string;
  try {
    raw = readFileSync(realTranscript, "utf8");
  } catch {
    return [];
  }

  return extractCleveLinksFromText(raw);
}

export function extractCleveLinksFromText(raw: string): CleveChatLink[] {
  const byKey = new Map<
    string,
    {
      kind: "note" | "folder";
      id: string;
      url: string;
      title?: string;
      mentionCount: number;
      lastIndex: number;
    }
  >();

  const record = (
    kind: "note" | "folder",
    id: string,
    index: number,
    title?: string,
  ) => {
    if (!isRealCleveId(id)) return;
    const key = `${kind}:${id}`;
    const url = `${CLEVE_WEB_BASE_URL}/${kind === "note" ? "notes" : "folders"}/${id}`;
    const cleanedTitle = cleanLinkLabel(title);
    const prev = byKey.get(key);
    if (prev) {
      prev.mentionCount += 1;
      if (index > prev.lastIndex) prev.lastIndex = index;
      if (cleanedTitle && (!prev.title || cleanedTitle.length > prev.title.length)) {
        prev.title = cleanedTitle;
      }
    } else {
      byKey.set(key, {
        kind,
        id,
        url,
        ...(cleanedTitle ? { title: cleanedTitle } : {}),
        mentionCount: 1,
        lastIndex: index,
      });
    }
  };

  // 1. Markdown links: [Label](https://app.cleve.ai/notes/<id>) or [Label](sidecar://cleve/viewer/?noteId=<id>)
  const mdHttpsRe =
    /\[([^\]\n\\]{1,160})\]\(\s*https:\/\/app\.cleve\.ai\/(notes|folders)\/([A-Za-z0-9_-]{8,64})(?:[/?#][^)\s]*)?\s*\)/g;
  for (const m of raw.matchAll(mdHttpsRe)) {
    const label = m[1];
    const kind = m[2] === "notes" ? "note" : "folder";
    const id = m[3];
    record(kind, id, m.index ?? 0, label);
  }

  const mdSidecarRe =
    /\[([^\]\n\\]{1,160})\]\(\s*sidecar:\/\/cleve\/viewer\/\?([^)\s]+)\s*\)/g;
  for (const m of raw.matchAll(mdSidecarRe)) {
    const label = m[1];
    try {
      const sp = new URLSearchParams(m[2]);
      const noteId = sp.get("noteId");
      const folderId = sp.get("folderId") || sp.get("databaseId");
      if (noteId) record("note", noteId, m.index ?? 0, label);
      else if (folderId) record("folder", folderId, m.index ?? 0, label);
    } catch {
      // Ignore malformed query string
    }
  }

  // 2. JSON fields with "title" + "url":"https://app.cleve.ai/notes/<id>" (very common in Cleve MCP tool outputs)
  const jsonTitleUrlRe =
    /"title"\s*:\s*"((?:\\.|[^"\\]){1,180})"[^\{\}]{0,600}?"url"\s*:\s*"https:\/\/app\.cleve\.ai\/(notes|folders)\/([A-Za-z0-9_-]{8,64})"/g;
  for (const m of raw.matchAll(jsonTitleUrlRe)) {
    const title = decodeJsonString(m[1]);
    const kind = m[2] === "notes" ? "note" : "folder";
    const id = m[3];
    record(kind, id, m.index ?? 0, title);
  }

  // 3. Bare URLs: https://app.cleve.ai/notes/<id> or /folders/<id>
  const bareRe = /https:\/\/app\.cleve\.ai\/(notes|folders)\/([A-Za-z0-9_-]{8,64})/g;
  for (const m of raw.matchAll(bareRe)) {
    const kind = m[1] === "notes" ? "note" : "folder";
    const id = m[2];
    record(kind, id, m.index ?? 0);
  }

  return [...byKey.values()]
    .sort((a, b) => b.lastIndex - a.lastIndex)
    .map(({ kind, id, url, title, mentionCount }) => ({
      kind,
      id,
      url,
      ...(title ? { title } : {}),
      mentionCount,
    }));
}

function decodeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function cleanLinkLabel(label?: string): string | undefined {
  if (!label) return undefined;
  const trimmed = label
    .replace(/\\n/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^`+|`+$/g, "")
    .trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return undefined;
  if (/^(open|view|cleve|link|here|source|↗)$/i.test(trimmed)) return undefined;
  return trimmed;
}
