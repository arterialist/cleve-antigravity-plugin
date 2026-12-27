import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CleveUiPrefs } from "../shared/protocol.ts";

export class UiStateStore {
  private readonly filePath: string;
  private cache: CleveUiPrefs | null = null;
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string) {
    this.filePath = join(dataDir, "ui-state.json");
  }

  async flush(): Promise<void> {
    await this.writeQueue.catch(() => {});
  }

  async load(): Promise<CleveUiPrefs> {
    if (this.cache) return { ...this.cache };
    try {
      const raw = await readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        this.cache = sanitizePrefs(parsed as Record<string, unknown>);
        return { ...this.cache };
      }
    } catch {
      // File may not exist yet or be corrupted; start clean.
    }
    this.cache = {};
    return {};
  }

  async save(patch: Partial<CleveUiPrefs>): Promise<CleveUiPrefs> {
    const run = async (): Promise<CleveUiPrefs> => {
      const current = await this.load();
      const merged: CleveUiPrefs = { ...current };

      if (patch.themeVariant !== undefined) {
        if (
          patch.themeVariant === "original" ||
          patch.themeVariant === "paper" ||
          patch.themeVariant === "calm"
        ) {
          merged.themeVariant = patch.themeVariant;
        }
      }
      if (patch.fullWidth !== undefined) {
        merged.fullWidth = Boolean(patch.fullWidth);
      }
      if (patch.sidebarCollapsed !== undefined) {
        merged.sidebarCollapsed = Boolean(patch.sidebarCollapsed);
      }
      if (patch.lastOrgId !== undefined) {
        merged.lastOrgId = patch.lastOrgId ?? null;
      }
      if (patch.lastNoteId !== undefined) {
        merged.lastNoteId = patch.lastNoteId ?? null;
      }
      if (patch.lastFolderId !== undefined) {
        merged.lastFolderId = patch.lastFolderId ?? null;
      }
      if (patch.activeTabId !== undefined) {
        merged.activeTabId = patch.activeTabId ?? null;
      }
      if (patch.openTabs !== undefined && Array.isArray(patch.openTabs)) {
        merged.openTabs = patch.openTabs
          .filter(
            (t) =>
              t &&
              typeof t === "object" &&
              typeof t.id === "string" &&
              (t.kind === "note" || t.kind === "database") &&
              typeof t.title === "string",
          )
          .slice(0, 20)
          .map((t) => ({
            id: t.id,
            kind: t.kind,
            title: t.title.slice(0, 200),
            ...(t.folderId !== undefined ? { folderId: t.folderId } : {}),
          }));
      }

      this.cache = merged;
      await atomicWriteJson(this.filePath, merged, 0o600);
      return { ...merged };
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    return next;
  }
}

function sanitizePrefs(obj: Record<string, unknown>): CleveUiPrefs {
  const out: CleveUiPrefs = {};
  if (
    obj.themeVariant === "original" ||
    obj.themeVariant === "paper" ||
    obj.themeVariant === "calm"
  ) {
    out.themeVariant = obj.themeVariant;
  }
  if (typeof obj.fullWidth === "boolean") out.fullWidth = obj.fullWidth;
  if (typeof obj.sidebarCollapsed === "boolean") {
    out.sidebarCollapsed = obj.sidebarCollapsed;
  }
  if (typeof obj.lastOrgId === "string" || obj.lastOrgId === null) {
    out.lastOrgId = obj.lastOrgId;
  }
  if (typeof obj.lastNoteId === "string" || obj.lastNoteId === null) {
    out.lastNoteId = obj.lastNoteId;
  }
  if (typeof obj.lastFolderId === "string" || obj.lastFolderId === null) {
    out.lastFolderId = obj.lastFolderId;
  }
  if (typeof obj.activeTabId === "string" || obj.activeTabId === null) {
    out.activeTabId = obj.activeTabId;
  }
  if (Array.isArray(obj.openTabs)) {
    out.openTabs = obj.openTabs
      .filter(
        (t): t is NonNullable<CleveUiPrefs["openTabs"]>[number] =>
          Boolean(t) &&
          typeof t === "object" &&
          typeof (t as Record<string, unknown>).id === "string" &&
          ((t as Record<string, unknown>).kind === "note" ||
            (t as Record<string, unknown>).kind === "database") &&
          typeof (t as Record<string, unknown>).title === "string",
      )
      .slice(0, 20);
  }
  return out;
}

export async function atomicWriteJson(
  filePath: string,
  value: unknown,
  mode = 0o600,
): Promise<void> {
  const dir = dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2, 8)}.tmp`;
  const payload = JSON.stringify(value, null, 2) + "\n";
  await writeFile(tmpPath, payload, { mode });
  await rename(tmpPath, filePath);
}
