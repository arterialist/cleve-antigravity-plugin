/**
 * Antigravity MCP Apps Bridge (`@modelcontextprotocol/ext-apps`, SEP-1865).
 *
 * - Strictly registers `ontoolinput`, `ontoolresult`, `ontoolcancelled`, and
 *   `onhostcontextchanged` BEFORE calling `await app.connect()`.
 * - Enforces <= 3 concurrent `app.callServerTool()` requests via a lightweight queue
 *   (staying safely below Antigravity's per-view concurrency cap).
 * - Exposes capability-gated `sendMessage`, `updateModelContext`, and `openLink`.
 * - Supports an optional test-harness preview mock (`window.__CLEVE_PREVIEW_MOCK__`)
 *   ONLY when explicitly injected for automated headless browser verification; never
 *   triggers inside the real Antigravity MCP host.
 */

import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  AppToolMap,
  AppToolName,
  CleveHostToolPayload,
} from '../../shared/protocol';
import type { CleveThemeMode } from './cleveTheme';

export interface HostCapabilitiesSummary {
  serverTools: boolean;
  message: boolean;
  updateModelContext: boolean;
  openLinks: boolean;
}

export interface HostContextState {
  theme: CleveThemeMode;
  maxHeight?: number;
  locale?: string;
}

export interface ClevePreviewMock {
  theme?: CleveThemeMode;
  capabilities?: Partial<HostCapabilitiesSummary>;
  initialPayload?: CleveHostToolPayload;
  callTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onOpenLink?: (url: string) => void;
  onSendMessage?: (text: string, target?: 'current' | 'new') => void;
  onUpdateModelContext?: (content: unknown[]) => void;
}

declare global {
  interface Window {
    __CLEVE_PREVIEW_MOCK__?: ClevePreviewMock;
    __CLEVE_SIDECAR_MODE__?: boolean;
    __ANTIGRAVITY_SIDECAR_SEARCH__?: string;
    sidecar?: {
      conversationId?: string | null;
      fetch: (input: string, init?: RequestInit) => Promise<Response>;
      agent?: {
        sendMessage: (message: string, convId?: string) => Promise<unknown>;
        startConversation: (message: string, title?: string) => Promise<unknown>;
      };
      ui?: {
        addArtifactComment?: (comment: Record<string, unknown>) => void;
      };
    };
  }
}

export interface BridgeHandlers {
  onToolInput?: (args: Record<string, unknown>) => void;
  onToolResult?: (payload: CleveHostToolPayload | null, raw: unknown) => void;
  onToolCancelled?: () => void;
  onHostContextChanged?: (ctx: HostContextState) => void;
}

export interface CleveMcpBridge {
  readonly isMock: boolean;
  readonly isSidecar: boolean;
  readonly conversationId: string | null;
  readonly capabilities: HostCapabilitiesSummary;
  getTheme(): CleveThemeMode;
  callTool<K extends AppToolName>(
    name: K,
    args: AppToolMap[K]['args'],
  ): Promise<AppToolMap[K]['result']>;
  openLink(url: string): Promise<void>;
  sendMessage(text: string, opts?: { target?: 'current' | 'new' }): Promise<boolean>;
  attachContext(item: {
    text: string;
    label: string;
    description?: string;
  }): Promise<boolean>;
  clearContext(): Promise<boolean>;
}

const MAX_CONCURRENT_CALLS = 3;

function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return async function run<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      const next = queue.shift();
      if (next) next();
    }
  };
}

function extractMaxHeight(dims: unknown): number | undefined {
  if (!dims || typeof dims !== 'object') return undefined;
  const d = dims as Record<string, unknown>;
  if (typeof d.maxHeight === 'number') return d.maxHeight;
  if (typeof d.height === 'number') return d.height;
  return undefined;
}

function normalizeTheme(theme?: string): CleveThemeMode {
  if (theme === 'dark') return 'dark';
  if (theme === 'light') return 'light';
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

function applyThemeToDocument(theme: CleveThemeMode): void {
  try {
    applyDocumentTheme(theme);
  } catch {
    // fallback if outside standard document
  }
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.classList.toggle('dark', theme === 'dark');
}

function extractStructuredPayload(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Record<string, unknown>;
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(r.content)) {
    for (const part of r.content) {
      if (part && typeof part === 'object' && (part as Record<string, unknown>).type === 'text') {
        const text = (part as Record<string, unknown>).text;
        if (typeof text === 'string') {
          try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object') {
              return parsed as Record<string, unknown>;
            }
          } catch {
            // non-JSON text
          }
        }
      }
    }
  }
  return null;
}

function parseHostToolPayload(result: unknown): CleveHostToolPayload | null {
  const sc = extractStructuredPayload(result);
  if (!sc) return null;
  const kind = sc.kind;
  if (kind === 'workspace' || kind === 'note' || kind === 'database' || kind === 'inline_preview') {
    return sc as unknown as CleveHostToolPayload;
  }
  return null;
}

function detectSidecarThemeFromCss(vars?: Record<string, string>): CleveThemeMode {
  const bg =
    vars?.['--background'] ||
    vars?.['--color-background-primary'] ||
    (typeof document !== 'undefined'
      ? getComputedStyle(document.documentElement).getPropertyValue('--background').trim()
      : '');
  if (bg) {
    const m = bg.match(/#([0-9a-f]{6}|[0-9a-f]{3})\b/i);
    if (m) {
      let hex = m[1];
      if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return lum < 0.5 ? 'dark' : 'light';
    }
    const rgb = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (rgb) {
      const lum =
        (0.299 * Number(rgb[1]) + 0.587 * Number(rgb[2]) + 0.114 * Number(rgb[3])) / 255;
      return lum < 0.5 ? 'dark' : 'light';
    }
  }
  return normalizeTheme();
}

function parseCleveUrlTarget(rawUrlOrSearch: string): CleveHostToolPayload | null {
  const trimmed = rawUrlOrSearch.trim();
  if (!trimmed) return null;

  // Support direct https://app.cleve.ai/notes/<id> or /folders/<id>
  const directMatch = trimmed.match(/https?:\/\/app\.cleve\.ai\/(notes|folders)\/([A-Za-z0-9_-]+)/i);
  if (directMatch) {
    if (directMatch[1].toLowerCase() === 'notes') {
      return { kind: 'note', authenticated: true, noteId: directMatch[2] };
    }
    return {
      kind: 'workspace',
      authenticated: true,
      initialTarget: { folderId: directMatch[2] },
      summary: 'Opened Cleve folder',
    };
  }

  const sp = new URLSearchParams(trimmed.startsWith('?') ? trimmed.slice(1) : trimmed);
  const urlParam = sp.get('url');
  if (urlParam) {
    const nested = parseCleveUrlTarget(urlParam);
    if (nested) return nested;
  }
  const noteId = sp.get('noteId') || sp.get('note');
  const databaseId = sp.get('databaseId') || sp.get('db');
  const folderId = sp.get('folderId') || sp.get('folder');
  const organization = sp.get('organization') || sp.get('org') || undefined;
  const modeParam = sp.get('mode');
  const mode =
    modeParam === 'edit' || modeParam === 'split' || modeParam === 'preview'
      ? modeParam
      : undefined;
  const viewParam = sp.get('view');
  const dbView =
    viewParam === 'table' || viewParam === 'board' || viewParam === 'calendar'
      ? viewParam
      : undefined;

  if (noteId) {
    return {
      kind: 'note',
      authenticated: true,
      noteId,
      ...(organization ? { organization } : {}),
      ...(mode ? { mode } : {}),
    };
  }
  if (databaseId) {
    return {
      kind: 'database',
      authenticated: true,
      folderId: databaseId,
      ...(organization ? { organization } : {}),
      ...(dbView ? { view: dbView } : {}),
    };
  }
  if (folderId) {
    return {
      kind: 'workspace',
      authenticated: true,
      initialTarget: {
        folderId,
        ...(organization ? { organization } : {}),
      },
      summary: 'Opened Cleve folder',
    };
  }
  return null;
}

export async function connectCleveBridge(handlers: BridgeHandlers): Promise<CleveMcpBridge> {
  const limiter = createConcurrencyLimiter(MAX_CONCURRENT_CALLS);

  // Explicit test-harness mock mode (only active if test runner injects window.__CLEVE_PREVIEW_MOCK__)
  const mock = typeof window !== 'undefined' ? window.__CLEVE_PREVIEW_MOCK__ : undefined;
  if (mock) {
    let currentTheme = normalizeTheme(mock.theme);
    applyThemeToDocument(currentTheme);

    const capabilities: HostCapabilitiesSummary = {
      serverTools: mock.capabilities?.serverTools ?? true,
      message: mock.capabilities?.message ?? true,
      updateModelContext: mock.capabilities?.updateModelContext ?? true,
      openLinks: mock.capabilities?.openLinks ?? true,
    };

    // Allow test harness to dynamically toggle theme
    window.addEventListener('message', (ev) => {
      if (ev.data?.type === 'cleve-mock:theme') {
        currentTheme = normalizeTheme(ev.data.theme);
        applyThemeToDocument(currentTheme);
        handlers.onHostContextChanged?.({ theme: currentTheme });
      }
      if (ev.data?.type === 'cleve-mock:tool-result' && ev.data.payload) {
        handlers.onToolResult?.(ev.data.payload as CleveHostToolPayload, ev.data.payload);
      }
    });

    if (mock.initialPayload) {
      queueMicrotask(() => {
        handlers.onToolResult?.(mock.initialPayload!, mock.initialPayload);
      });
    }

    return {
      isMock: true,
      isSidecar: false,
      conversationId: null,
      capabilities,
      getTheme: () => currentTheme,
      callTool: async (name, args) =>
        limiter(async () => {
          const out = await mock.callTool(name, (args ?? {}) as Record<string, unknown>);
          return out as AppToolMap[typeof name]['result'];
        }),
      openLink: async (url) => {
        mock.onOpenLink?.(url);
      },
      sendMessage: async (text, opts) => {
        if (!capabilities.message) return false;
        mock.onSendMessage?.(text, opts?.target ?? 'current');
        return true;
      },
      attachContext: async ({ text, label, description }) => {
        if (!capabilities.updateModelContext) return false;
        mock.onUpdateModelContext?.([
          {
            type: 'text',
            text,
            _meta: {
              'com.google.antigravity/ui': {
                label,
                ...(description ? { description } : {}),
              },
            },
          },
        ]);
        return true;
      },
      clearContext: async () => {
        if (!capabilities.updateModelContext) return false;
        mock.onUpdateModelContext?.([]);
        return true;
      },
    };
  }

  // Sidecar Web UI Mode (`sidecar://cleve/viewer/?noteId=...`)
  if (typeof window !== 'undefined' && window.__CLEVE_SIDECAR_MODE__) {
    let currentTheme = detectSidecarThemeFromCss();
    applyThemeToDocument(currentTheme);

    const rawSearch =
      (typeof window.__ANTIGRAVITY_SIDECAR_SEARCH__ === 'string' &&
        window.__ANTIGRAVITY_SIDECAR_SEARCH__) ||
      window.location.search ||
      '';
    const searchParams = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch);
    const conversationId = window.sidecar?.conversationId || searchParams.get('conversationId') || null;

    window.addEventListener('message', (event) => {
      if (event.data?.type === 'theme-change') {
        const vars = event.data.payload?.cssVariables as Record<string, string> | undefined;
        currentTheme = detectSidecarThemeFromCss(vars);
        applyThemeToDocument(currentTheme);
        handlers.onHostContextChanged?.({ theme: currentTheme });
      }
    });

    const initialPayload = parseCleveUrlTarget(rawSearch);
    if (initialPayload) {
      queueMicrotask(() => {
        handlers.onToolResult?.(initialPayload, initialPayload);
      });
    }

    const capabilities: HostCapabilitiesSummary = {
      serverTools: true,
      message: Boolean(window.sidecar?.agent?.sendMessage && conversationId),
      updateModelContext: false,
      openLinks: true,
    };

    const doFetch = (url: string, init: RequestInit) => {
      if (window.sidecar?.fetch) {
        return window.sidecar.fetch(url, init);
      }
      return fetch(url, init);
    };

    return {
      isMock: false,
      isSidecar: true,
      conversationId,
      capabilities,
      getTheme: () => currentTheme,
      callTool: async <K extends AppToolName>(
        name: K,
        args: AppToolMap[K]['args'],
      ): Promise<AppToolMap[K]['result']> =>
        limiter(async () => {
          try {
            const res = await doFetch('/api/tool', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ name, args: args ?? {} }),
            });
            const data = (await res.json()) as Record<string, unknown>;
            if (data && typeof data.ok === 'boolean') {
              return data as AppToolMap[K]['result'];
            }
            if (!res.ok) {
              return {
                ok: false,
                error: {
                  code: 'UPSTREAM_ERROR',
                  message: String(data?.error || `HTTP ${res.status}`),
                },
              } as AppToolMap[K]['result'];
            }
            return { ok: true, ...data } as AppToolMap[K]['result'];
          } catch (err) {
            return {
              ok: false,
              error: {
                code: 'NETWORK_ERROR',
                message: err instanceof Error ? err.message : String(err),
              },
            } as AppToolMap[K]['result'];
          }
        }),
      openLink: async (url: string) => {
        if (!/^https?:\/\//i.test(url)) return;
        window.open(url, '_blank', 'noopener,noreferrer');
      },
      sendMessage: async (text: string, opts?: { target?: 'current' | 'new' }) => {
        if (!window.sidecar?.agent) return false;
        try {
          if (opts?.target === 'new') {
            await window.sidecar.agent.startConversation(text);
          } else if (conversationId) {
            await window.sidecar.agent.sendMessage(text, conversationId);
          } else {
            return false;
          }
          return true;
        } catch (err) {
          console.error('[Cleve Sidecar] sendMessage failed:', err);
          return false;
        }
      },
      attachContext: async () => false,
      clearContext: async () => false,
    };
  }

  // Real Antigravity MCP Apps SDK connection (SEP-1865)
  const app = new App(
    { name: 'Cleve', version: '1.0.0' },
    {},
    { autoResize: true },
  );

  let currentTheme: CleveThemeMode = normalizeTheme();

  // CRITICAL: Register all notification handlers BEFORE await app.connect()
  app.ontoolinput = ({ arguments: args }) => {
    handlers.onToolInput?.((args ?? {}) as Record<string, unknown>);
  };

  app.ontoolresult = (result) => {
    const payload = parseHostToolPayload(result);
    handlers.onToolResult?.(payload, result);
  };

  app.ontoolcancelled = () => {
    handlers.onToolCancelled?.();
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx?.theme) {
      currentTheme = normalizeTheme(ctx.theme);
      applyThemeToDocument(currentTheme);
    }
    if (ctx?.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
    handlers.onHostContextChanged?.({
      theme: currentTheme,
      maxHeight: extractMaxHeight(ctx?.containerDimensions),
      locale: ctx?.locale,
    });
  };

  let connected = false;
  try {
    await app.connect();
    connected = true;
  } catch (err) {
    console.error('[Cleve UI] app.connect() failed:', err);
  }

  const initialCtx = connected ? app.getHostContext() : undefined;
  currentTheme = normalizeTheme(initialCtx?.theme);
  applyThemeToDocument(currentTheme);
  if (initialCtx?.styles?.variables) {
    applyHostStyleVariables(initialCtx.styles.variables);
  }
  handlers.onHostContextChanged?.({
    theme: currentTheme,
    maxHeight: extractMaxHeight(initialCtx?.containerDimensions),
    locale: initialCtx?.locale,
  });

  const rawCaps = (connected ? app.getHostCapabilities() : undefined) as
    | Record<string, unknown>
    | undefined;

  const capabilities: HostCapabilitiesSummary = {
    serverTools: Boolean(rawCaps?.serverTools ?? connected),
    message: Boolean(rawCaps?.message),
    updateModelContext: Boolean(rawCaps?.updateModelContext),
    openLinks: Boolean(rawCaps?.openLinks ?? true),
  };

  return {
    isMock: false,
    isSidecar: false,
    conversationId: null,
    capabilities,
    getTheme: () => currentTheme,
    callTool: async <K extends AppToolName>(
      name: K,
      args: AppToolMap[K]['args'],
    ): Promise<AppToolMap[K]['result']> =>
      limiter(async () => {
        if (!connected) {
          return {
            ok: false,
            error: {
              code: 'NETWORK_ERROR',
              message: 'Not connected to the Antigravity MCP host.',
            },
          } as AppToolMap[K]['result'];
        }
        try {
          const result = await app.callServerTool({
            name,
            arguments: (args ?? {}) as Record<string, unknown>,
          });
          const structured = extractStructuredPayload(result);
          if (structured && typeof structured.ok === 'boolean') {
            return structured as AppToolMap[K]['result'];
          }
          if ((result as { isError?: boolean })?.isError) {
            return {
              ok: false,
              error: {
                code: 'UPSTREAM_ERROR',
                message: 'Server tool returned an error.',
              },
            } as AppToolMap[K]['result'];
          }
          return {
            ok: true,
            ...(structured ?? {}),
          } as AppToolMap[K]['result'];
        } catch (err) {
          return {
            ok: false,
            error: {
              code: 'UPSTREAM_ERROR',
              message: err instanceof Error ? err.message : String(err),
            },
          } as AppToolMap[K]['result'];
        }
      }),
    openLink: async (url: string) => {
      if (!/^https?:\/\//i.test(url)) return;
      if (connected && capabilities.openLinks) {
        try {
          await app.openLink({ url });
          return;
        } catch {
          // fallback below
        }
      }
      window.open(url, '_blank', 'noopener,noreferrer');
    },
    sendMessage: async (text: string, opts?: { target?: 'current' | 'new' }) => {
      if (!connected || !capabilities.message) return false;
      try {
        const params: Record<string, unknown> = {
          role: 'user',
          content: [{ type: 'text', text }],
        };
        if (opts?.target === 'new') {
          params._meta = {
            'com.google.antigravity/message': { target: 'new' },
          };
        }
        await app.sendMessage(params as Parameters<App['sendMessage']>[0]);
        return true;
      } catch (err) {
        console.error('[Cleve UI] sendMessage failed:', err);
        return false;
      }
    },
    attachContext: async ({ text, label, description }) => {
      if (!connected || !capabilities.updateModelContext) return false;
      try {
        const block = {
          type: 'text' as const,
          text,
          _meta: {
            'com.google.antigravity/ui': {
              label,
              ...(description ? { description } : {}),
            },
          },
        };
        await app.updateModelContext({
          content: [block as unknown as { type: 'text'; text: string }],
        });
        return true;
      } catch (err) {
        console.error('[Cleve UI] updateModelContext failed:', err);
        return false;
      }
    },
    clearContext: async () => {
      if (!connected || !capabilities.updateModelContext) return false;
      try {
        await app.updateModelContext({ content: [] });
        return true;
      } catch {
        return false;
      }
    },
  };
}
