import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Database,
  ExternalLink,
  FilePlus,
  FileText,
  Maximize2,
  Menu,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  PanelLeftOpen,
  Paperclip,
  Pin,
  PinOff,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import {
  APP_TOOLS,
  CLEVE_WEB_BASE_URL,
  type CleveChatLink,
  type CleveCommentAnchor,
  type CleveCommentThread,
  type CleveDatabase,
  type CleveDatabaseProperty,
  type CleveFolder,
  type CleveHostToolPayload,
  type CleveNoteDetail,
  type CleveNoteSummary,
  type CleveOpenTab,
  type CleveOrg,
  type ClevePropertyValue,
  type CleveUiPrefs,
  type PreviewNotePayload,
} from '../shared/protocol';
import {
  connectCleveBridge,
  type CleveMcpBridge,
  type HostCapabilitiesSummary,
} from './lib/mcpBridge';
import { computeCompactDiff, mergeThreeWay } from '../shared/merge';
import type { CleveStyleVariant, CleveThemeMode } from './lib/cleveTheme';
import type { HeadingItem } from './lib/cleveMarkdown';
import { CleveLogo } from './components/CleveLogo';
import { ConnectScreen } from './components/ConnectScreen';
import { Sidebar } from './components/Sidebar';
import { DocumentView, ViewModeSwitcher, type DocViewMode } from './components/DocumentView';
import { DatabaseView, type DatabaseViewType } from './components/DatabaseView';
import { InspectorDrawer } from './components/InspectorDrawer';
import { InlinePreviewCard } from './components/InlinePreviewCard';

type ActiveCanvas =
  | { kind: 'empty' }
  | { kind: 'note'; id: string }
  | { kind: 'database'; id: string };

interface ToastState {
  id: number;
  message: string;
  isError?: boolean;
}

interface CachedNoteEntry {
  note: CleveNoteDetail;
  databaseProperties?: CleveDatabaseProperty[];
  comments: CleveCommentThread[];
  anchors: CleveCommentAnchor[];
  fetchedAt: number;
}

interface CachedDbEntry {
  database: CleveDatabase;
  fetchedAt: number;
}

const NOTE_CACHE_MAX = 40;
const DB_CACHE_MAX = 20;
const PREFETCH_FRESH_MS = 20_000;
const LIVE_NOTE_POLL_MS = 4_000;
const LIVE_DB_POLL_MS = 6_000;
const LIVE_SIDEBAR_POLL_MS = 12_000;

function hasNoteChanged(
  prev: CleveNoteDetail | null,
  next: CleveNoteDetail,
  prevComments: CleveCommentThread[],
  nextComments: CleveCommentThread[],
): boolean {
  if (!prev) return true;
  if (
    prev._id !== next._id ||
    prev.title !== next.title ||
    prev.content !== next.content ||
    prev.isPinned !== next.isPinned ||
    prev.folderId !== next.folderId ||
    prev.updatedAt !== next.updatedAt
  ) {
    return true;
  }
  if (JSON.stringify(prev.properties ?? null) !== JSON.stringify(next.properties ?? null)) {
    return true;
  }
  if (prevComments.length !== nextComments.length) return true;
  for (let i = 0; i < nextComments.length; i += 1) {
    const a = prevComments[i];
    const b = nextComments[i];
    if (
      a.threadId !== b.threadId ||
      a.status !== b.status ||
      a.body !== b.body ||
      a.replies.length !== b.replies.length
    ) {
      return true;
    }
  }
  return false;
}

function hasDatabaseChanged(prev: CleveDatabase | null, next: CleveDatabase): boolean {
  if (!prev) return true;
  if (
    prev.folderId !== next.folderId ||
    prev.name !== next.name ||
    prev.rows.length !== next.rows.length ||
    prev.properties.length !== next.properties.length
  ) {
    return true;
  }
  return (
    JSON.stringify(prev.rows) !== JSON.stringify(next.rows) ||
    JSON.stringify(prev.properties) !== JSON.stringify(next.properties)
  );
}

export const App: React.FC = () => {
  const bridgeRef = useRef<CleveMcpBridge | null>(null);
  const [bridgeReady, setBridgeReady] = useState(false);
  const [capabilities, setCapabilities] = useState<HostCapabilitiesSummary>({
    serverTools: true,
    message: false,
    updateModelContext: false,
    openLinks: true,
  });
  const [theme, setTheme] = useState<CleveThemeMode>('light');
  const [styleVariant, setStyleVariant] = useState<CleveStyleVariant>('original');
  const [fullWidth, setFullWidth] = useState(false);

  // Responsive breakpoint (compact < 740px -> Side Pane drawer mode)
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024,
  );
  const compact = viewportWidth < 740;

  // Surface state: Inline preview vs Full/Side-pane workspace
  const [inlinePayload, setInlinePayload] = useState<PreviewNotePayload | null>(null);

  // Auth & Workspace Bootstrap state
  const [authState, setAuthState] = useState<'checking' | 'unauthenticated' | 'authenticated'>(
    'checking',
  );
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [organizations, setOrganizations] = useState<CleveOrg[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string | null>(null);
  const [folders, setFolders] = useState<CleveFolder[]>([]);
  const [folderNotesMap, setFolderNotesMap] = useState<Record<string, CleveNoteSummary[]>>({});
  const [loadingFolders, setLoadingFolders] = useState<Record<string, boolean>>({});
  const [recentNotes, setRecentNotes] = useState<CleveNoteSummary[]>([]);
  const [chatLinks, setChatLinks] = useState<CleveChatLink[]>([]);

  // Navigation, Tabs, & Active Document/Database
  const [tabs, setTabs] = useState<CleveOpenTab[]>([]);
  const [activeCanvas, setActiveCanvas] = useState<ActiveCanvas>({ kind: 'empty' });

  const [currentNote, setCurrentNote] = useState<CleveNoteDetail | null>(null);
  const [currentNoteDbProps, setCurrentNoteDbProps] = useState<CleveDatabaseProperty[] | undefined>(
    undefined,
  );
  const [comments, setComments] = useState<CleveCommentThread[]>([]);
  const [anchors, setAnchors] = useState<CleveCommentAnchor[]>([]);
  const [highlightQuote, setHighlightQuote] = useState<string | null>(null);
  const [loadingNote, setLoadingNote] = useState(false);
  const [noteDirty, setNoteDirty] = useState(false);
  const [docMode, setDocMode] = useState<DocViewMode>('preview');

  const [currentDb, setCurrentDb] = useState<CleveDatabase | null>(null);
  const [dbViewOverride, setDbViewOverride] = useState<DatabaseViewType | undefined>(undefined);
  const [loadingDb, setLoadingDb] = useState(false);

  // Panels & Popovers
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'outline' | 'comments'>('outline');
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [pendingCommentQuote, setPendingCommentQuote] = useState<string | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [askMenuOpen, setAskMenuOpen] = useState(false);
  const [customPrompt, setCustomPrompt] = useState('');
  const [contextAttachedLabel, setContextAttachedLabel] = useState<string | null>(null);

  // Live Real-Time Sync & Background Revalidation state
  const [liveSyncEnabled, setLiveSyncEnabled] = useState(true);
  const [revalidating, setRevalidating] = useState(false);
  const [remoteUpdatePending, setRemoteUpdatePending] = useState<CachedNoteEntry | null>(null);
  const [showConflictDiff, setShowConflictDiff] = useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchType, setSearchType] = useState<'keyword' | 'semantic'>('keyword');
  const [searchResults, setSearchResults] = useState<CleveNoteSummary[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Toast notifications & SWR Caches / Refs
  const [toast, setToast] = useState<ToastState | null>(null);
  const pendingPayloadRef = useRef<CleveHostToolPayload | null>(null);
  const hasReceivedToolResultRef = useRef(false);
  const noteCacheRef = useRef<Map<string, CachedNoteEntry>>(new Map());
  const dbCacheRef = useRef<Map<string, CachedDbEntry>>(new Map());
  const prefetchInFlightRef = useRef<Set<string>>(new Set());
  const prefetchTimerRef = useRef<number | null>(null);
  const canvasReqSeqRef = useRef(0);
  const prefsPatchRef = useRef<Partial<CleveUiPrefs>>({});
  const prefsTimerRef = useRef<number | null>(null);
  const lastFocusSyncRef = useRef(0);
  const syncInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const lastDraftRef = useRef<{ title: string; content: string }>({ title: '', content: '' });

  // Latest state refs for real-time polling without tearing down intervals on edits
  const activeCanvasRef = useRef(activeCanvas);
  const currentNoteRef = useRef(currentNote);
  const currentDbRef = useRef(currentDb);
  const commentsRef = useRef(comments);
  const noteDirtyRef = useRef(noteDirty);
  const selectedOrgIdRef = useRef(selectedOrgId);
  const authStateRef = useRef(authState);
  useEffect(() => { activeCanvasRef.current = activeCanvas; }, [activeCanvas]);
  useEffect(() => { currentNoteRef.current = currentNote; }, [currentNote]);
  useEffect(() => { currentDbRef.current = currentDb; }, [currentDb]);
  useEffect(() => { commentsRef.current = comments; }, [comments]);
  useEffect(() => { noteDirtyRef.current = noteDirty; }, [noteDirty]);
  useEffect(() => { selectedOrgIdRef.current = selectedOrgId; }, [selectedOrgId]);
  useEffect(() => { authStateRef.current = authState; }, [authState]);

  const showToast = useCallback((message: string, isError = false) => {
    const id = Date.now();
    setToast({ id, message, isError });
    window.setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, 3000);
  }, []);

  // Track window width for Side Pane vs Desktop Full Page
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Apply Typography Variant (`Original` vs `Paper`) to root element
  useEffect(() => {
    document.documentElement.setAttribute('data-style', styleVariant);
  }, [styleVariant]);

  // Apply inline body class when rendering compact chat card
  useEffect(() => {
    document.body.classList.toggle('inline-surface', Boolean(inlinePayload));
  }, [inlinePayload]);

  // Persist UI preferences server-side (coalesced/debounced so tab switches don't spam writes)
  const persistPrefs = useCallback((patch: Partial<CleveUiPrefs>) => {
    prefsPatchRef.current = { ...prefsPatchRef.current, ...patch };
    if (prefsTimerRef.current !== null) {
      window.clearTimeout(prefsTimerRef.current);
    }
    prefsTimerRef.current = window.setTimeout(() => {
      prefsTimerRef.current = null;
      const bridge = bridgeRef.current;
      const toSend = prefsPatchRef.current;
      prefsPatchRef.current = {};
      if (!bridge || Object.keys(toSend).length === 0) return;
      void bridge.callTool(APP_TOOLS.SAVE_UI_PREFS, toSend);
    }, 300);
  }, []);

  const putNoteCache = useCallback((noteId: string, entry: CachedNoteEntry) => {
    const cache = noteCacheRef.current;
    cache.delete(noteId);
    cache.set(noteId, entry);
    if (cache.size > NOTE_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
  }, []);

  const putDbCache = useCallback((folderId: string, entry: CachedDbEntry) => {
    const cache = dbCacheRef.current;
    cache.delete(folderId);
    cache.set(folderId, entry);
    if (cache.size > DB_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    if (compact) {
      setSidebarOpen((v) => !v);
    } else {
      setSidebarCollapsed((prev) => {
        const next = !prev;
        persistPrefs({ sidebarCollapsed: next });
        return next;
      });
    }
  }, [compact, persistPrefs]);

  // Global Cmd/Ctrl+\ shortcut to collapse/expand documents list sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  const upsertTab = useCallback(
    (tab: CleveOpenTab) => {
      setTabs((prev) => {
        const exists = prev.find((t) => t.id === tab.id && t.kind === tab.kind);
        const next = exists
          ? prev.map((t) => (t.id === tab.id && t.kind === tab.kind ? { ...t, ...tab } : t))
          : [...prev.slice(-7), tab];
        persistPrefs({ openTabs: next, activeTabId: tab.id });
        return next;
      });
    },
    [persistPrefs],
  );

  // Hover Prefetch (warms SWR cache before the user finishes clicking)
  const prefetchNote = useCallback(
    (noteId: string) => {
      const bridge = bridgeRef.current;
      if (!bridge || !noteId) return;
      const existing = noteCacheRef.current.get(noteId);
      if (existing && Date.now() - existing.fetchedAt < PREFETCH_FRESH_MS) return;
      const key = `note:${noteId}`;
      if (prefetchInFlightRef.current.has(key)) return;
      if (prefetchTimerRef.current !== null) window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = window.setTimeout(() => {
        prefetchTimerRef.current = null;
        if (prefetchInFlightRef.current.has(key)) return;
        prefetchInFlightRef.current.add(key);
        void bridge
          .callTool(APP_TOOLS.READ_NOTE, { noteId, includeComments: true })
          .then((res) => {
            if (res.ok) {
              putNoteCache(noteId, {
                note: res.note,
                databaseProperties: res.databaseProperties,
                comments: res.comments?.threads ?? [],
                anchors: res.anchors ?? [],
                fetchedAt: Date.now(),
              });
            }
          })
          .finally(() => {
            prefetchInFlightRef.current.delete(key);
          });
      }, 140);
    },
    [putNoteCache],
  );

  const prefetchDatabase = useCallback(
    (folderId: string) => {
      const bridge = bridgeRef.current;
      if (!bridge || !folderId) return;
      const existing = dbCacheRef.current.get(folderId);
      if (existing && Date.now() - existing.fetchedAt < PREFETCH_FRESH_MS) return;
      const key = `db:${folderId}`;
      if (prefetchInFlightRef.current.has(key)) return;
      if (prefetchTimerRef.current !== null) window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = window.setTimeout(() => {
        prefetchTimerRef.current = null;
        if (prefetchInFlightRef.current.has(key)) return;
        prefetchInFlightRef.current.add(key);
        void bridge
          .callTool(APP_TOOLS.READ_DATABASE, {
            folderId,
            ...(selectedOrgIdRef.current ? { organization: selectedOrgIdRef.current } : {}),
          })
          .then((res) => {
            if (res.ok) {
              putDbCache(folderId, {
                database: res.database,
                fetchedAt: Date.now(),
              });
            }
          })
          .finally(() => {
            prefetchInFlightRef.current.delete(key);
          });
      }, 140);
    },
    [putDbCache],
  );

  // Load a specific Cleve Note (instant SWR render when cached + background revalidation)
  const loadNote = useCallback(
    async (
      noteId: string,
      opts?: {
        titleHint?: string;
        folderId?: string | null;
        mode?: DocViewMode;
        highlightQuote?: string | null;
        silent?: boolean;
      },
    ) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;

      const reqSeq = opts?.silent ? canvasReqSeqRef.current : ++canvasReqSeqRef.current;
      const cached = noteCacheRef.current.get(noteId);

      if (!opts?.silent) {
        setActiveCanvas({ kind: 'note', id: noteId });
        setActiveThreadId(null);
        setRemoteUpdatePending(null);
        setShowConflictDiff(false);
        setHighlightQuote(opts?.highlightQuote ?? null);
        if (opts?.mode) setDocMode(opts.mode);

        if (cached) {
          // Instant 0ms switch from SWR cache — no spinner flash!
          setCurrentNote(cached.note);
          setCurrentNoteDbProps(cached.databaseProperties);
          setComments(cached.comments);
          setAnchors(cached.anchors);
          setNoteDirty(false);
          setLoadingNote(false);
          setRevalidating(true);
          upsertTab({
            id: cached.note._id,
            kind: 'note',
            title: cached.note.title || opts?.titleHint || 'Untitled',
            folderId: cached.note.folderId ?? cached.note.database?.folderId ?? opts?.folderId ?? null,
          });
        } else {
          setLoadingNote(true);
          upsertTab({
            id: noteId,
            kind: 'note',
            title: opts?.titleHint || 'Loading…',
            folderId: opts?.folderId,
          });
        }
      } else {
        setRevalidating(true);
      }

      const res = await bridge.callTool(APP_TOOLS.READ_NOTE, {
        noteId,
        includeComments: true,
      });

      // Discard stale out-of-order response if user already navigated away
      if (reqSeq !== canvasReqSeqRef.current) return;

      if (!opts?.silent) setLoadingNote(false);
      setRevalidating(false);

      if (!res.ok) {
        if (res.error.code === 'NOT_AUTHENTICATED') {
          setAuthState('unauthenticated');
          return;
        }
        if (!opts?.silent) {
          showToast(res.error.message || 'Failed to load document', true);
        }
        return;
      }

      const freshEntry: CachedNoteEntry = {
        note: res.note,
        databaseProperties: res.databaseProperties,
        comments: res.comments?.threads ?? [],
        anchors: res.anchors ?? [],
        fetchedAt: Date.now(),
      };
      putNoteCache(res.note._id, freshEntry);

      // During silent real-time sync, avoid re-rendering if nothing changed, and never clobber unsaved edits
      if (opts?.silent) {
        if (saveInFlightRef.current) return;
        const cur = currentNoteRef.current;
        if (!cur || cur._id !== res.note._id) return;
        const changed = hasNoteChanged(cur, res.note, commentsRef.current, freshEntry.comments);
        if (!changed) return;

        // Comments & anchors never conflict with local body typing — always sync them live!
        setComments(freshEntry.comments);
        setAnchors(freshEntry.anchors);
        if (res.databaseProperties) setCurrentNoteDbProps(res.databaseProperties);

        const bodyOrTitleChanged =
          cur.content !== res.note.content || cur.title !== res.note.title;

        if (noteDirtyRef.current) {
          if (bodyOrTitleChanged) {
            setRemoteUpdatePending(freshEntry);
          } else {
            // Only properties/pin/metadata changed remotely while user is editing body — merge metadata safely
            setCurrentNote((prev) =>
              prev && prev._id === res.note._id
                ? {
                    ...prev,
                    isPinned: res.note.isPinned,
                    properties: res.note.properties,
                    updatedAt: res.note.updatedAt,
                  }
                : prev,
            );
          }
          return;
        }

        setCurrentNote(res.note);
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === 'note' && t.id === res.note._id
              ? { ...t, title: res.note.title || 'Untitled' }
              : t,
          ),
        );
        return;
      }

      setCurrentNote(res.note);
      setCurrentNoteDbProps(res.databaseProperties);
      setComments(freshEntry.comments);
      setAnchors(freshEntry.anchors);
      setNoteDirty(false);
      setRemoteUpdatePending(null);

      upsertTab({
        id: res.note._id,
        kind: 'note',
        title: res.note.title || 'Untitled',
        folderId: res.note.folderId ?? res.note.database?.folderId ?? null,
      });
      persistPrefs({ lastNoteId: res.note._id });
    },
    [upsertTab, persistPrefs, putNoteCache, showToast],
  );

  // Load a Cleve Database folder (instant SWR render when cached + background revalidation)
  const loadDatabase = useCallback(
    async (
      folderId: string,
      opts?: { nameHint?: string; view?: DatabaseViewType; silent?: boolean },
    ) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;

      const reqSeq = opts?.silent ? canvasReqSeqRef.current : ++canvasReqSeqRef.current;
      const cached = dbCacheRef.current.get(folderId);

      if (!opts?.silent) {
        setActiveCanvas({ kind: 'database', id: folderId });
        setDbViewOverride(opts?.view);
        setRemoteUpdatePending(null);

        if (cached) {
          setCurrentDb(cached.database);
          setLoadingDb(false);
          setRevalidating(true);
          upsertTab({
            id: cached.database.folderId,
            kind: 'database',
            title: cached.database.name || opts?.nameHint || 'Database',
            folderId: cached.database.folderId,
          });
        } else {
          setLoadingDb(true);
          upsertTab({
            id: folderId,
            kind: 'database',
            title: opts?.nameHint || 'Database',
            folderId,
          });
        }
      } else {
        setRevalidating(true);
      }

      const res = await bridge.callTool(APP_TOOLS.READ_DATABASE, {
        folderId,
        ...(selectedOrgIdRef.current ? { organization: selectedOrgIdRef.current } : {}),
      });

      if (reqSeq !== canvasReqSeqRef.current) return;

      if (!opts?.silent) setLoadingDb(false);
      setRevalidating(false);

      if (!res.ok) {
        if (res.error.code === 'NOT_AUTHENTICATED') {
          setAuthState('unauthenticated');
          return;
        }
        if (!opts?.silent) {
          showToast(res.error.message || 'Failed to load database', true);
        }
        return;
      }

      putDbCache(res.database.folderId, {
        database: res.database,
        fetchedAt: Date.now(),
      });

      if (opts?.silent) {
        if (saveInFlightRef.current) return;
        const cur = currentDbRef.current;
        if (!cur || cur.folderId !== res.database.folderId) return;
        if (!hasDatabaseChanged(cur, res.database)) return;
        setCurrentDb(res.database);
        return;
      }

      setCurrentDb(res.database);
      upsertTab({
        id: res.database.folderId,
        kind: 'database',
        title: res.database.name,
        folderId: res.database.folderId,
      });
      persistPrefs({ lastFolderId: res.database.folderId });
    },
    [upsertTab, persistPrefs, putDbCache, showToast],
  );

  // Bootstrap workspace (orgs, folders, recent notes, saved UI prefs)
  // Fetches an explicit target note/database IN PARALLEL for near-instant opening!
  const bootstrapWorkspace = useCallback(
    async (target?: {
      organization?: string;
      noteId?: string;
      folderId?: string;
      databaseId?: string;
      mode?: DocViewMode;
      highlightQuote?: string;
      dbView?: DatabaseViewType;
      searchQuery?: string;
    }) => {
      const bridge = bridgeRef.current;
      if (!bridge) return;
      setBootstrapping(!target?.noteId && !target?.databaseId);
      setBootstrapError(null);

      // Start loading explicit target note/database immediately in parallel with bootstrap!
      const parallelTargetPromise = target?.noteId
        ? loadNote(target.noteId, {
            mode: target.mode,
            highlightQuote: target.highlightQuote,
          })
        : target?.databaseId
          ? loadDatabase(target.databaseId, { view: target.dbView })
          : null;

      const res = await bridge.callTool(APP_TOOLS.BOOTSTRAP, {
        ...(target?.organization ? { organization: target.organization } : {}),
        recentLimit: 25,
      });

      setBootstrapping(false);

      if (!res.ok) {
        if (res.error.code === 'NOT_AUTHENTICATED') {
          setAuthState('unauthenticated');
          return;
        }
        const msg = res.error.message || 'Could not load Cleve workspace';
        setBootstrapError(msg);
        showToast(msg, true);
        return;
      }

      setBootstrapError(null);
      setAuthState('authenticated');
      setOrganizations(res.organizations);
      setSelectedOrgId(res.selectedOrgId);
      setFolders(res.folders);
      setRecentNotes(res.recentNotes);

      // In sidecar aux_pane mode, also load Cleve links mentioned in this conversation
      if (bridge.isSidecar && bridge.conversationId) {
        void bridge
          .callTool(APP_TOOLS.CHAT_LINKS, { conversationId: bridge.conversationId })
          .then((linksRes) => {
            if (linksRes.ok) {
              setChatLinks(linksRes.links);
            }
          });
      }

      if (res.prefs) {
        if (res.prefs.themeVariant === 'paper' || res.prefs.themeVariant === 'calm') {
          setStyleVariant('paper');
        } else if (res.prefs.themeVariant === 'original') {
          setStyleVariant('original');
        }
        if (typeof res.prefs.fullWidth === 'boolean') {
          setFullWidth(res.prefs.fullWidth);
        }
        if (typeof res.prefs.sidebarCollapsed === 'boolean') {
          setSidebarCollapsed(res.prefs.sidebarCollapsed);
        }
        if (Array.isArray(res.prefs.openTabs) && res.prefs.openTabs.length > 0) {
          setTabs((prev) => (prev.length > 0 ? prev : res.prefs.openTabs!));
        }
      }

      if (parallelTargetPromise) {
        await parallelTargetPromise;
        return;
      }

      // Route to requested initial target or restore last open doc / first recent note
      if (target?.folderId) {
        const folder = res.folders.find((f) => f._id === target.folderId);
        if (folder?.isDatabase) {
          await loadDatabase(folder._id, { nameHint: folder.name, view: target.dbView });
        } else {
          const folderRes = await bridge.callTool(APP_TOOLS.LIST_FOLDER_NOTES, {
            folderId: target.folderId,
          });
          if (folderRes.ok) {
            setFolderNotesMap((prev) => ({ ...prev, [target.folderId!]: folderRes.notes }));
            if (folderRes.notes[0]) {
              await loadNote(folderRes.notes[0]._id, { titleHint: folderRes.notes[0].title });
            }
          }
        }
      } else if (target?.searchQuery) {
        setSearchQuery(target.searchQuery);
        setSearching(true);
        const sr = await bridge.callTool(APP_TOOLS.SEARCH_NOTES, {
          query: target.searchQuery,
          searchType: 'keyword',
          limit: 20,
        });
        setSearching(false);
        if (sr.ok) {
          setSearchResults(sr.notes);
          if (sr.notes[0]) {
            await loadNote(sr.notes[0]._id, { titleHint: sr.notes[0].title });
          }
        }
      } else if (res.prefs?.lastNoteId) {
        await loadNote(res.prefs.lastNoteId);
      } else if (res.recentNotes[0]) {
        await loadNote(res.recentNotes[0]._id, { titleHint: res.recentNotes[0].title });
      }
    },
    [loadNote, loadDatabase, showToast],
  );

  // Silent real-time refresh for the active document/database
  const syncActiveCanvasSilently = useCallback(async () => {
    if (syncInFlightRef.current || saveInFlightRef.current) return;
    if (authStateRef.current !== 'authenticated') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const canvas = activeCanvasRef.current;
    if (canvas.kind === 'empty') return;
    syncInFlightRef.current = true;
    try {
      if (canvas.kind === 'note') {
        await loadNote(canvas.id, { silent: true });
      } else if (canvas.kind === 'database') {
        await loadDatabase(canvas.id, { silent: true });
      }
    } finally {
      syncInFlightRef.current = false;
    }
  }, [loadNote, loadDatabase]);

  // Silent real-time refresh for sidebar recent docs, folders, and chat links
  const syncSidebarSilently = useCallback(async () => {
    const bridge = bridgeRef.current;
    if (!bridge || authStateRef.current !== 'authenticated') return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const res = await bridge.callTool(APP_TOOLS.BOOTSTRAP, {
      ...(selectedOrgIdRef.current ? { organization: selectedOrgIdRef.current } : {}),
      recentLimit: 25,
    });
    if (res.ok) {
      setFolders((prev) =>
        JSON.stringify(prev) === JSON.stringify(res.folders) ? prev : res.folders,
      );
      setRecentNotes((prev) =>
        JSON.stringify(prev) === JSON.stringify(res.recentNotes) ? prev : res.recentNotes,
      );
    }
    if (bridge.isSidecar && bridge.conversationId) {
      const linksRes = await bridge.callTool(APP_TOOLS.CHAT_LINKS, {
        conversationId: bridge.conversationId,
      });
      if (linksRes.ok) {
        setChatLinks((prev) =>
          JSON.stringify(prev) === JSON.stringify(linksRes.links) ? prev : linksRes.links,
        );
      }
    }
  }, []);

  // Real-time background polling + instant refresh on focus / visibility return
  useEffect(() => {
    if (!liveSyncEnabled || authState !== 'authenticated' || inlinePayload) return;

    const activeIntervalMs =
      activeCanvas.kind === 'database' ? LIVE_DB_POLL_MS : LIVE_NOTE_POLL_MS;

    const canvasTimer = window.setInterval(() => {
      void syncActiveCanvasSilently();
    }, activeIntervalMs);

    const sidebarTimer = window.setInterval(() => {
      void syncSidebarSilently();
    }, LIVE_SIDEBAR_POLL_MS);

    const triggerImmediateSync = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastFocusSyncRef.current < 1500) return;
      lastFocusSyncRef.current = now;
      void syncActiveCanvasSilently();
      void syncSidebarSilently();
    };

    window.addEventListener('focus', triggerImmediateSync);
    document.addEventListener('visibilitychange', triggerImmediateSync);

    return () => {
      window.clearInterval(canvasTimer);
      window.clearInterval(sidebarTimer);
      window.removeEventListener('focus', triggerImmediateSync);
      document.removeEventListener('visibilitychange', triggerImmediateSync);
    };
  }, [
    liveSyncEnabled,
    authState,
    inlinePayload,
    activeCanvas.kind,
    syncActiveCanvasSilently,
    syncSidebarSilently,
  ]);

  // Handle incoming SEP-1865 tool results (works for initial render AND in-place updates!)
  const applyHostToolPayload = useCallback(
    async (payload: CleveHostToolPayload) => {
      pendingPayloadRef.current = payload;

      if (payload.kind === 'inline_preview') {
        setInlinePayload(payload);
        setAuthState(payload.authenticated ? 'authenticated' : 'unauthenticated');
        return;
      }

      setInlinePayload(null);

      if (!payload.authenticated) {
        setAuthState('unauthenticated');
        return;
      }

      if (payload.kind === 'workspace') {
        const t = payload.initialTarget;
        await bootstrapWorkspace({
          organization: t.organization,
          noteId: t.noteId,
          folderId: t.folderId,
          databaseId: t.databaseId,
          searchQuery: t.searchQuery,
        });
        return;
      }

      if (payload.kind === 'note') {
        if (authState !== 'authenticated' || organizations.length === 0) {
          await bootstrapWorkspace({
            organization: payload.organization,
            noteId: payload.noteId,
            mode: payload.mode,
            highlightQuote: payload.highlightQuote,
          });
        } else if (payload.noteId) {
          await loadNote(payload.noteId, {
            titleHint: payload.noteTitle,
            mode: payload.mode,
            highlightQuote: payload.highlightQuote,
          });
        }
        return;
      }

      if (payload.kind === 'database') {
        if (authState !== 'authenticated' || organizations.length === 0) {
          await bootstrapWorkspace({
            organization: payload.organization,
            databaseId: payload.folderId,
            dbView: payload.view,
          });
        } else if (payload.folderId) {
          await loadDatabase(payload.folderId, {
            nameHint: payload.databaseName,
            view: payload.view,
          });
        }
      }
    },
    [authState, organizations.length, bootstrapWorkspace, loadNote, loadDatabase],
  );

  // Keep latest applyHostToolPayload in a ref for the MCP bridge callback
  const applyPayloadRef = useRef(applyHostToolPayload);
  useEffect(() => {
    applyPayloadRef.current = applyHostToolPayload;
  }, [applyHostToolPayload]);

  // Connect to Antigravity MCP Apps Host on mount
  useEffect(() => {
    let active = true;
    let bufferedPayload: CleveHostToolPayload | null = null;
    void (async () => {
      const bridge = await connectCleveBridge({
        onToolInput: () => {
          // Optional loading indicator if needed
        },
        onToolResult: (payload) => {
          if (!active || !payload) return;
          hasReceivedToolResultRef.current = true;
          if (!bridgeRef.current) {
            bufferedPayload = payload;
            return;
          }
          void applyPayloadRef.current(payload);
        },
        onHostContextChanged: (ctx) => {
          if (!active) return;
          setTheme(ctx.theme);
        },
      });

      if (!active) return;
      bridgeRef.current = bridge;
      setCapabilities(bridge.capabilities);
      setTheme(bridge.getTheme());
      setBridgeReady(true);

      if (bufferedPayload) {
        const toReplay = bufferedPayload;
        bufferedPayload = null;
        void applyPayloadRef.current(toReplay);
      }

      // If no tool result arrived immediately (e.g. manual entrypoint mount), check auth & bootstrap
      const fallbackDelayMs = bridge.isSidecar ? 10 : 80;
      window.setTimeout(async () => {
        if (!active || hasReceivedToolResultRef.current) return;
        const status = await bridge.callTool(APP_TOOLS.AUTH_STATUS, {});
        if (!active || hasReceivedToolResultRef.current) return;
        if (status.ok && status.authenticated) {
          await bootstrapWorkspace();
        } else {
          setAuthState('unauthenticated');
        }
      }, fallbackDelayMs);
    })();

    return () => {
      active = false;
    };
  }, []);

  // ---------- Workspace Actions ----------

  const handleAuthenticated = async () => {
    const pending = pendingPayloadRef.current;
    if (pending && pending.kind === 'inline_preview' && pending.noteId && bridgeRef.current) {
      const noteRes = await bridgeRef.current.callTool(APP_TOOLS.READ_NOTE, {
        noteId: pending.noteId,
        includeComments: false,
      });
      if (noteRes.ok) {
        setInlinePayload({
          ...pending,
          authenticated: true,
          note: noteRes.note,
          databaseProperties: noteRes.databaseProperties,
        });
        setAuthState('authenticated');
        return;
      }
    }
    if (pending && pending.kind === 'note' && pending.noteId) {
      await bootstrapWorkspace({
        noteId: pending.noteId,
        organization: pending.organization,
        mode: pending.mode,
      });
      return;
    }
    if (pending && pending.kind === 'database' && pending.folderId) {
      await bootstrapWorkspace({
        databaseId: pending.folderId,
        organization: pending.organization,
        dbView: pending.view,
      });
      return;
    }
    await bootstrapWorkspace();
  };

  const handleSwitchOrg = async (orgId: string) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    setBootstrapping(true);
    const res = await bridge.callTool(APP_TOOLS.SWITCH_ORG, { organization: orgId });
    setBootstrapping(false);
    if (!res.ok) {
      showToast(res.error.message || 'Could not switch workspace', true);
      return;
    }
    noteCacheRef.current.clear();
    dbCacheRef.current.clear();
    setOrganizations(res.organizations);
    setSelectedOrgId(res.selectedOrgId);
    setFolders(res.folders);
    setRecentNotes(res.recentNotes);
    setFolderNotesMap({});
    setSearchResults(null);
    setSearchQuery('');
    if (res.recentNotes[0]) {
      await loadNote(res.recentNotes[0]._id, { titleHint: res.recentNotes[0].title });
    } else {
      setActiveCanvas({ kind: 'empty' });
      setCurrentNote(null);
      setCurrentDb(null);
    }
    showToast('Switched workspace');
  };

  const handleExpandFolder = async (folderId: string) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    setLoadingFolders((prev) => ({ ...prev, [folderId]: true }));
    const res = await bridge.callTool(APP_TOOLS.LIST_FOLDER_NOTES, {
      folderId,
      ...(selectedOrgId ? { organization: selectedOrgId } : {}),
    });
    setLoadingFolders((prev) => ({ ...prev, [folderId]: false }));
    if (res.ok) {
      setFolderNotesMap((prev) => ({ ...prev, [folderId]: res.notes }));
    }
  };

  const handleSearchSubmit = async () => {
    const bridge = bridgeRef.current;
    const q = searchQuery.trim();
    if (!bridge || !q) {
      setSearchResults(null);
      return;
    }

    // Direct jump when pasting a Cleve URL (https://app.cleve.ai/notes/... or /folders/...)
    const urlMatch = q.match(/https?:\/\/app\.cleve\.ai\/(notes|folders)\/([A-Za-z0-9_-]+)/i);
    if (urlMatch) {
      const kind = urlMatch[1].toLowerCase();
      const targetId = urlMatch[2];
      setSearchQuery('');
      setSearchResults(null);
      if (kind === 'notes') {
        await loadNote(targetId);
      } else {
        const folder = folders.find((f) => f._id === targetId);
        if (folder?.isDatabase) {
          await loadDatabase(targetId, { nameHint: folder.name });
        } else {
          await handleExpandFolder(targetId);
          showToast('Opened Cleve folder');
        }
      }
      return;
    }

    setSearching(true);
    const res = await bridge.callTool(APP_TOOLS.SEARCH_NOTES, {
      query: q,
      searchType,
      limit: 20,
      ...(selectedOrgId ? { organization: selectedOrgId } : {}),
    });
    setSearching(false);
    if (res.ok) {
      setSearchResults(res.notes);
    } else {
      showToast(res.error.message || 'Search failed', true);
    }
  };

  const handleCreateNote = async (folderId?: string) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    const res = await bridge.callTool(APP_TOOLS.CREATE_NOTE, {
      title: 'Untitled note',
      content: '# Untitled note\n\n',
      ...(folderId ? { folderId } : {}),
      ...(selectedOrgId ? { organization: selectedOrgId } : {}),
    });
    if (!res.ok) {
      showToast(res.error.message || 'Could not create note', true);
      return;
    }
    const created = res.note;
    setRecentNotes((prev) => [
      {
        _id: created._id,
        title: created.title,
        folderId: created.folderId,
        isPinned: created.isPinned,
        url: created.url,
        updatedAt: Date.now(),
      },
      ...prev.filter((n) => n._id !== created._id),
    ]);
    await loadNote(created._id, { titleHint: created.title, mode: 'edit' });
    showToast('Created new note');
  };

  const handleCreateFolder = async (name: string) => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    const res = await bridge.callTool(APP_TOOLS.CREATE_FOLDER, {
      name,
      ...(selectedOrgId ? { organization: selectedOrgId } : {}),
    });
    if (!res.ok) {
      showToast(res.error.message || 'Could not create folder', true);
      return;
    }
    if (res.folder) {
      setFolders((prev) => [...prev, res.folder!]);
    } else {
      await bootstrapWorkspace();
    }
    showToast(`Created folder "${name}"`);
  };

  const handleSaveNote = async (
    title: string,
    content: string,
    opts?: {
      force?: boolean;
      baseOverride?: { content: string; title: string; updatedAt?: number };
    },
  ): Promise<boolean> => {
    const bridge = bridgeRef.current;
    const baseNote = currentNoteRef.current;
    if (!bridge || !baseNote) return false;

    const effectiveBaseContent = opts?.baseOverride?.content ?? baseNote.content;
    const effectiveBaseTitle = opts?.baseOverride?.title ?? baseNote.title;
    const effectiveUpdatedAt = opts?.baseOverride?.updatedAt ?? baseNote.updatedAt;

    // Invalidate any in-flight background polls so stale pre-save snapshots cannot snap the view back
    saveInFlightRef.current = true;
    canvasReqSeqRef.current += 1;

    try {
      const res = await bridge.callTool(APP_TOOLS.SAVE_NOTE, {
        noteId: baseNote._id,
        title,
        content,
        baseContent: effectiveBaseContent,
        baseTitle: effectiveBaseTitle,
        ...(typeof effectiveUpdatedAt === 'number'
          ? { expectedUpdatedAt: effectiveUpdatedAt }
          : {}),
        ...(opts?.force ? { force: true } : {}),
      });

      if (!res.ok) {
        if (res.error.code === 'CONFLICT' && res.conflict?.remoteNote) {
          setRemoteUpdatePending({
            note: res.conflict.remoteNote,
            databaseProperties: currentNoteDbProps,
            comments: commentsRef.current,
            anchors,
            fetchedAt: Date.now(),
          });
          setShowConflictDiff(true);
          showToast('Remote changes detected in Cleve — review before saving', true);
          return false;
        }
        showToast(res.error.message || 'Failed to save note', true);
        return false;
      }

      const finalTitle = res.note?.title ?? title;
      const finalContent = res.note?.content ?? content;
      const updatedNote: CleveNoteDetail = {
        ...baseNote,
        ...(res.note ?? {}),
        title: finalTitle,
        content: finalContent,
        updatedAt: res.updatedAt || Date.now(),
      };
      setCurrentNote(updatedNote);
      setNoteDirty(false);
      setRemoteUpdatePending(null);
      setShowConflictDiff(false);
      putNoteCache(updatedNote._id, {
        note: updatedNote,
        databaseProperties: currentNoteDbProps,
        comments: commentsRef.current,
        anchors,
        fetchedAt: Date.now(),
      });
      setRecentNotes((prev) =>
        prev.map((n) => (n._id === updatedNote._id ? { ...n, title: finalTitle } : n)),
      );
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === 'note' && t.id === updatedNote._id ? { ...t, title: finalTitle } : t,
        ),
      );
      if (res.merged) {
        showToast('Saved & merged live changes from Cleve');
      }
      return true;
    } finally {
      canvasReqSeqRef.current += 1;
      saveInFlightRef.current = false;
    }
  };

  const handleUpdateNoteProperty = async (name: string, value: ClevePropertyValue) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    saveInFlightRef.current = true;
    canvasReqSeqRef.current += 1;
    try {
      const res = await bridge.callTool(APP_TOOLS.SET_DOC_PROPERTIES, {
        noteIds: [currentNote._id],
        values: [{ name, value }],
      });
      if (!res.ok) {
        showToast(res.error.message || 'Could not update property', true);
        return;
      }
      setCurrentNote((prev) => {
        if (!prev) return prev;
        const updated = {
          ...prev,
          properties: {
            ...(prev.properties ?? {}),
            [name]: value,
          },
        };
        putNoteCache(updated._id, {
          note: updated,
          databaseProperties: currentNoteDbProps,
          comments: commentsRef.current,
          anchors,
          fetchedAt: Date.now(),
        });
        return updated;
      });
      showToast(`Updated ${name}`);
    } finally {
      canvasReqSeqRef.current += 1;
      saveInFlightRef.current = false;
    }
  };

  const handleUpdateHtmlBlock = async (
    block: { blockId?: string; index: number; title?: string },
    nextHtml: string,
  ) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    saveInFlightRef.current = true;
    canvasReqSeqRef.current += 1;
    try {
      const res = await bridge.callTool(APP_TOOLS.UPDATE_HTML_BLOCK, {
        noteId: currentNote._id,
        html: nextHtml,
        ...(block.blockId ? { blockId: block.blockId } : { index: block.index }),
        ...(block.title ? { title: block.title } : {}),
      });
      if (!res.ok) {
        showToast(res.error.message || 'Failed to save HTML block', true);
        return;
      }
    } finally {
      canvasReqSeqRef.current += 1;
      saveInFlightRef.current = false;
    }
    // Reload note so markdown stays in sync with Cleve server
    await loadNote(currentNote._id, { titleHint: currentNote.title });
    showToast('Saved HTML block');
  };

  const handleTogglePin = async () => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    const nextPinned = !currentNote.isPinned;
    saveInFlightRef.current = true;
    canvasReqSeqRef.current += 1;
    try {
      const res = await bridge.callTool(APP_TOOLS.PIN_NOTE, {
        noteId: currentNote._id,
        pinned: nextPinned,
      });
      if (!res.ok) {
        showToast(res.error.message || 'Could not update pin', true);
        return;
      }
      setCurrentNote((prev) => (prev ? { ...prev, isPinned: nextPinned } : prev));
      setRecentNotes((prev) =>
        prev.map((n) => (n._id === currentNote._id ? { ...n, isPinned: nextPinned } : n)),
      );
      showToast(nextPinned ? 'Pinned document' : 'Unpinned document');
    } finally {
      canvasReqSeqRef.current += 1;
      saveInFlightRef.current = false;
    }
  };

  const handleDeleteCurrentNote = async () => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    const targetId = currentNote._id;
    const res = await bridge.callTool(APP_TOOLS.DELETE_NOTE, { noteId: targetId });
    if (!res.ok) {
      showToast(res.error.message || 'Failed to delete document', true);
      return;
    }
    setRecentNotes((prev) => prev.filter((n) => n._id !== targetId));
    const remainingTabs = tabs.filter((t) => !(t.kind === 'note' && t.id === targetId));
    setTabs(remainingTabs);
    setOverflowOpen(false);
    showToast('Moved document to bin');
    if (remainingTabs[0]) {
      const next = remainingTabs[0];
      if (next.kind === 'database') await loadDatabase(next.id, { nameHint: next.title });
      else await loadNote(next.id, { titleHint: next.title });
    } else {
      setActiveCanvas({ kind: 'empty' });
      setCurrentNote(null);
    }
  };

  const handleUpdateDbRowProperty = async (
    noteId: string,
    propName: string,
    value: ClevePropertyValue,
  ) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentDb) return;
    saveInFlightRef.current = true;
    canvasReqSeqRef.current += 1;
    try {
      const res = await bridge.callTool(APP_TOOLS.SET_DOC_PROPERTIES, {
        noteIds: [noteId],
        values: [{ name: propName, value }],
      });
      if (!res.ok) {
        showToast(res.error.message || 'Could not update row property', true);
        return;
      }
      setCurrentDb((prev) => {
        if (!prev) return prev;
        const nextDb = {
          ...prev,
          rows: prev.rows.map((row) =>
            row.noteId === noteId
              ? { ...row, values: { ...row.values, [propName]: value } }
              : row,
          ),
        };
        putDbCache(nextDb.folderId, { database: nextDb, fetchedAt: Date.now() });
        return nextDb;
      });
    } finally {
      canvasReqSeqRef.current += 1;
      saveInFlightRef.current = false;
    }
  };

  const handleAddDatabaseEntry = async (
    title: string,
    initialValues?: Record<string, ClevePropertyValue>,
  ) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentDb) return;
    const res = await bridge.callTool(APP_TOOLS.ADD_DATABASE_DOC, {
      folderId: currentDb.folderId,
      title,
      ...(initialValues ? { values: initialValues } : {}),
      ...(selectedOrgId ? { organization: selectedOrgId } : {}),
    });
    if (!res.ok) {
      showToast(res.error.message || 'Failed to add database entry', true);
      return;
    }
    await loadDatabase(currentDb.folderId, { nameHint: currentDb.name });
    showToast(`Added "${title}"`);
  };

  const handleAddComment = async (quote: string, body: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    const res = await bridge.callTool(APP_TOOLS.ADD_COMMENT, {
      noteId: currentNote._id,
      quote,
      body,
    });
    if (!res.ok) {
      showToast(res.error.message || 'Could not post comment', true);
      return;
    }
    const refreshed = await bridge.callTool(APP_TOOLS.LIST_COMMENTS, {
      noteId: currentNote._id,
      status: 'all',
    });
    if (refreshed.ok) {
      setComments(refreshed.threads);
    }
    showToast('Comment added');
  };

  const handleReplyComment = async (threadId: string, body: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    const res = await bridge.callTool(APP_TOOLS.REPLY_COMMENT, { threadId, body });
    if (!res.ok) {
      showToast(res.error.message || 'Could not post reply', true);
      return;
    }
    const refreshed = await bridge.callTool(APP_TOOLS.LIST_COMMENTS, {
      noteId: currentNote._id,
      status: 'all',
    });
    if (refreshed.ok) setComments(refreshed.threads);
  };

  const handleResolveComment = async (threadId: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !currentNote) return;
    const res = await bridge.callTool(APP_TOOLS.RESOLVE_COMMENT, { threadId });
    if (!res.ok) {
      showToast(res.error.message || 'Could not resolve thread', true);
      return;
    }
    setComments((prev) =>
      prev.map((t) => (t.threadId === threadId ? { ...t, status: 'resolved' } : t)),
    );
    showToast('Thread resolved');
  };

  const handleNavigateWikilink = async (kind: 'note' | 'folder', id: string) => {
    if (kind === 'note') {
      await loadNote(id);
      return;
    }
    const folder = folders.find((f) => f._id === id);
    if (folder?.isDatabase) {
      await loadDatabase(id, { nameHint: folder.name });
    } else {
      // Try opening as database first; fallback to folder notes
      const bridge = bridgeRef.current;
      if (!bridge) return;
      const dbRes = await bridge.callTool(APP_TOOLS.READ_DATABASE, { folderId: id });
      if (dbRes.ok) {
        setCurrentDb(dbRes.database);
        setActiveCanvas({ kind: 'database', id });
        upsertTab({ id, kind: 'database', title: dbRes.database.name, folderId: id });
      } else {
        setSidebarOpen(true);
        await handleExpandFolder(id);
      }
    }
  };

  const handleAttachDocToChat = async (quote?: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !capabilities.updateModelContext) return;

    if (activeCanvas.kind === 'note' && currentNote) {
      const label = quote ? `Quote: ${currentNote.title}` : currentNote.title;
      const text = quote
        ? `Quote from Cleve document "${currentNote.title}" (${currentNote._id}, ${currentNote.url}):\n\n> ${quote}`
        : `# ${currentNote.title}\n\nCleve Note ID: ${currentNote._id}\nURL: ${currentNote.url}\n\n${currentNote.content}`;
      const ok = await bridge.attachContext({
        text,
        label,
        description: `Cleve doc (${currentNote._id})`,
      });
      if (ok) {
        setContextAttachedLabel(label);
        showToast(quote ? 'Quote attached to chat' : 'Document attached to chat');
      }
      return;
    }

    if (activeCanvas.kind === 'database' && currentDb) {
      const summaryLines = currentDb.rows
        .slice(0, 30)
        .map((r) => `- ${r.title}: ${JSON.stringify(r.values)}`)
        .join('\n');
      const ok = await bridge.attachContext({
        text: `# Cleve Database: ${currentDb.name}\nFolder ID: ${currentDb.folderId}\nRows (${currentDb.rows.length}):\n${summaryLines}`,
        label: currentDb.name,
        description: `Cleve database (${currentDb.folderId})`,
      });
      if (ok) {
        setContextAttachedLabel(currentDb.name);
        showToast('Database attached to chat');
      }
    }
  };

  const handleAskAntigravity = async (promptText: string) => {
    const bridge = bridgeRef.current;
    if (!bridge || !capabilities.message) return;
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setAskMenuOpen(false);
    setCustomPrompt('');
    const ok = await bridge.sendMessage(trimmed);
    if (ok) {
      showToast('Sent to Antigravity conversation');
    }
  };

  const handleSignOut = async () => {
    const bridge = bridgeRef.current;
    if (!bridge) return;
    await bridge.callTool(APP_TOOLS.AUTH_SIGN_OUT, {});
    noteCacheRef.current.clear();
    dbCacheRef.current.clear();
    setRemoteUpdatePending(null);
    setAuthState('unauthenticated');
    setOrganizations([]);
    setFolders([]);
    setRecentNotes([]);
    setTabs([]);
    setCurrentNote(null);
    setCurrentDb(null);
    setActiveCanvas({ kind: 'empty' });
    setOverflowOpen(false);
  };

  const handleCloseTab = (tab: CleveOpenTab, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextTabs = tabs.filter((t) => !(t.id === tab.id && t.kind === tab.kind));
    setTabs(nextTabs);
    void persistPrefs({ openTabs: nextTabs });

    const closingActive =
      (activeCanvas.kind === 'note' && tab.kind === 'note' && activeCanvas.id === tab.id) ||
      (activeCanvas.kind === 'database' && tab.kind === 'database' && activeCanvas.id === tab.id);

    if (closingActive) {
      const fallback = nextTabs[nextTabs.length - 1];
      if (!fallback) {
        setActiveCanvas({ kind: 'empty' });
      } else if (fallback.kind === 'database') {
        void loadDatabase(fallback.id, { nameHint: fallback.title });
      } else {
        void loadNote(fallback.id, { titleHint: fallback.title });
      }
    }
  };

  const handleJumpToHeading = (id: string) => {
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setActiveHeadingId(id);
    }
  };

  // Breadcrumb data
  const activeOrg = useMemo(
    () => organizations.find((o) => o.orgId === selectedOrgId) ?? organizations[0] ?? null,
    [organizations, selectedOrgId],
  );
  const currentFolder = useMemo(() => {
    const fid = currentNote?.folderId ?? currentNote?.database?.folderId;
    if (!fid) return null;
    return folders.find((f) => f._id === fid) ?? null;
  }, [currentNote, folders]);

  const openCommentCount = useMemo(
    () => comments.filter((c) => c.status === 'open').length,
    [comments],
  );

  const openExternalUrl =
    activeCanvas.kind === 'note' && currentNote
      ? currentNote.url
      : activeCanvas.kind === 'database' && currentDb
        ? `${CLEVE_WEB_BASE_URL}/folders/${currentDb.folderId}`
        : CLEVE_WEB_BASE_URL;

  // ---------- Render: Initial Loading ----------
  if (!bridgeReady || (authState === 'checking' && !inlinePayload)) {
    return (
      <div className="cleve-auth-screen">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <CleveLogo size={36} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--cleve-ink-muted)' }}>
            <span className="cleve-spinner" aria-hidden="true" />
            <span>Connecting to Cleve…</span>
          </div>
        </div>
      </div>
    );
  }

  // ---------- Render: Inline Chat Preview Card (`preview_note`) ----------
  if (inlinePayload) {
    if (!inlinePayload.authenticated || authState === 'unauthenticated') {
      return (
        <div className="cleve-inline-card">
          <ConnectScreen
            bridge={bridgeRef.current!}
            compact
            onAuthenticated={() => void handleAuthenticated()}
          />
        </div>
      );
    }

    if (inlinePayload.error || !inlinePayload.note) {
      return (
        <div className="cleve-inline-card" style={{ padding: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
            <CleveLogo size={18} />
            <strong>Cleve Preview Unavailable</strong>
          </div>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--cleve-ink-muted)' }}>
            {inlinePayload.error?.message || 'Unable to load this Cleve document.'}
          </p>
        </div>
      );
    }

    return (
      <InlinePreviewCard
        note={inlinePayload.note}
        databaseProperties={inlinePayload.databaseProperties}
        theme={theme}
        bridge={bridgeRef.current!}
      />
    );
  }

  // ---------- Render: Connect Cleve Screen (Unauthenticated) ----------
  if (authState === 'unauthenticated') {
    return (
      <ConnectScreen
        bridge={bridgeRef.current!}
        compact={compact}
        externalError={bootstrapError}
        onAuthenticated={() => handleAuthenticated()}
      />
    );
  }

  // ---------- Render: Full / Side-Pane Interactive Cleve Workspace ----------
  const hasContextFeatures = capabilities.updateModelContext || capabilities.message;

  const askPresets =
    activeCanvas.kind === 'note' && currentNote
      ? [
          {
            label: 'Ask about this doc',
            prompt: `Read my Cleve document "${currentNote.title}" (noteId: ${currentNote._id}) and summarize the key takeaways and open questions.`,
          },
          {
            label: 'Improve & edit via MCP',
            prompt: `Review my Cleve document "${currentNote.title}" (noteId: ${currentNote._id}) using cleve_view_note, tighten the clarity and structure, apply improvements via Cleve MCP, and refresh the Cleve side pane with open_note.`,
          },
          {
            label: 'Address open comments',
            prompt: `Check open comments on my Cleve document "${currentNote.title}" (noteId: ${currentNote._id}) via cleve_list_note_comments and help me resolve them.`,
          },
        ]
      : activeCanvas.kind === 'database' && currentDb
        ? [
            {
              label: 'Analyze this database',
              prompt: `Inspect my Cleve database "${currentDb.name}" (folderId: ${currentDb.folderId}) using cleve_read_database and highlight bottlenecks, priorities, and next actions.`,
            },
            {
              label: 'Add entries via MCP',
              prompt: `Help me draft and add new structured entries to my Cleve database "${currentDb.name}" (folderId: ${currentDb.folderId}).`,
            },
          ]
        : [
            {
              label: 'Search my Cleve workspace',
              prompt: 'Search my recent Cleve notes and suggest what I should work on next.',
            },
          ];

  return (
    <div className={`cleve-shell${compact ? ' compact' : ''}`}>
      <div className="cleve-body">
        {/* Left Sidebar (Collapsible on desktop, slide-over drawer on compact side pane) */}
        <Sidebar
          compact={compact}
          isOpen={sidebarOpen}
          collapsed={sidebarCollapsed}
          onClose={() => setSidebarOpen(false)}
          onCollapseDesktop={() => {
            setSidebarCollapsed(true);
            persistPrefs({ sidebarCollapsed: true });
          }}
          organizations={organizations}
          selectedOrgId={selectedOrgId}
          onSwitchOrg={(orgId) => void handleSwitchOrg(orgId)}
          folders={folders}
          folderNotesMap={folderNotesMap}
          loadingFolders={loadingFolders}
          onExpandFolder={(fid) => void handleExpandFolder(fid)}
          recentNotes={recentNotes}
          chatLinks={chatLinks}
          activeTarget={
            activeCanvas.kind === 'empty'
              ? null
              : { kind: activeCanvas.kind, id: activeCanvas.id }
          }
          onSelectNote={(id, title, folderId) => void loadNote(id, { titleHint: title, folderId })}
          onSelectDatabase={(id, name) => void loadDatabase(id, { nameHint: name })}
          onPrefetchNote={prefetchNote}
          onPrefetchDatabase={prefetchDatabase}
          onSelectChatFolder={(id) => {
            const folder = folders.find((f) => f._id === id);
            if (folder?.isDatabase) {
              void loadDatabase(id, { nameHint: folder.name });
            } else {
              void (async () => {
                await handleExpandFolder(id);
                const bridge = bridgeRef.current;
                if (!bridge) return;
                const res = await bridge.callTool(APP_TOOLS.LIST_FOLDER_NOTES, {
                  folderId: id,
                  ...(selectedOrgId ? { organization: selectedOrgId } : {}),
                });
                if (res.ok) {
                  setFolderNotesMap((prev) => ({ ...prev, [id]: res.notes }));
                  if (res.notes[0]) {
                    await loadNote(res.notes[0]._id, { titleHint: res.notes[0].title, folderId: id });
                  } else {
                    showToast('Folder has no documents yet');
                  }
                }
              })();
            }
          }}
          onCreateNote={(fid) => void handleCreateNote(fid)}
          onCreateFolder={handleCreateFolder}
          searchQuery={searchQuery}
          searchType={searchType}
          searchResults={searchResults}
          searching={searching}
          onSearchChange={(q) => {
            setSearchQuery(q);
            if (!q.trim()) setSearchResults(null);
          }}
          onSearchTypeToggle={() =>
            setSearchType((prev) => (prev === 'keyword' ? 'semantic' : 'keyword'))
          }
          onSearchSubmit={() => void handleSearchSubmit()}
          onClearSearch={() => {
            setSearchQuery('');
            setSearchResults(null);
          }}
          onSignOut={() => void handleSignOut()}
        />

        {/* Center Main Canvas */}
        <main className="cleve-main">
          {/* Multi-tab strip (shown when tabs exist on desktop, or >1 tab on compact) */}
          {tabs.length > (compact ? 1 : 0) && (
            <div className="cleve-tabbar" role="tablist" aria-label="Open documents and databases">
              {tabs.map((tab) => {
                const isActive =
                  activeCanvas.kind === tab.kind && activeCanvas.id === tab.id;
                const isDirtyTab =
                  isActive && tab.kind === 'note' && noteDirty;
                return (
                  <div
                    key={`${tab.kind}:${tab.id}`}
                    role="tab"
                    tabIndex={0}
                    aria-selected={isActive}
                    className={`cleve-tab${isActive ? ' active' : ''}`}
                    onClick={() => {
                      if (tab.kind === 'database') {
                        void loadDatabase(tab.id, { nameHint: tab.title });
                      } else {
                        void loadNote(tab.id, { titleHint: tab.title, folderId: tab.folderId });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (tab.kind === 'database') {
                          void loadDatabase(tab.id, { nameHint: tab.title });
                        } else {
                          void loadNote(tab.id, { titleHint: tab.title, folderId: tab.folderId });
                        }
                      }
                    }}
                  >
                    {tab.kind === 'database' ? (
                      <Database size={12} className="cleve-db-icon" />
                    ) : (
                      <FileText size={12} style={{ color: 'var(--cleve-ink-subtle)', flexShrink: 0 }} />
                    )}
                    <span className="cleve-tab-title">{tab.title}</span>
                    {isDirtyTab && <span className="cleve-dirty-dot" title="Unsaved changes" />}
                    <button
                      type="button"
                      className="cleve-tab-close"
                      aria-label={`Close ${tab.title}`}
                      onClick={(e) => handleCloseTab(tab, e)}
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Top Action Toolbar */}
          <div className="cleve-toolbar">
            <div className="cleve-toolbar-left">
              {compact ? (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-icon"
                  title="Open documents sidebar (⌘\)"
                  aria-label="Open workspace navigation"
                  onClick={() => setSidebarOpen(true)}
                >
                  <Menu size={16} />
                </button>
              ) : sidebarCollapsed ? (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-icon"
                  title="Expand documents sidebar (⌘\)"
                  aria-label="Expand documents sidebar"
                  onClick={() => {
                    setSidebarCollapsed(false);
                    persistPrefs({ sidebarCollapsed: false });
                  }}
                >
                  <PanelLeftOpen size={15} />
                </button>
              ) : null}

              <nav className="cleve-breadcrumbs" aria-label="Breadcrumb">
                {!compact && activeOrg && (
                  <>
                    <span style={{ whiteSpace: 'nowrap' }}>{activeOrg.name}</span>
                    <ChevronRight size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
                  </>
                )}
                {activeCanvas.kind === 'note' && currentFolder && (
                  <>
                    <button
                      type="button"
                      className="cleve-crumb-btn"
                      onClick={() => {
                        if (currentFolder.isDatabase) {
                          void loadDatabase(currentFolder._id, { nameHint: currentFolder.name });
                        } else {
                          setSidebarOpen(true);
                          void handleExpandFolder(currentFolder._id);
                        }
                      }}
                    >
                      {currentFolder.isDatabase && <Database size={11} className="cleve-db-icon" />}
                      <span>{currentFolder.name}</span>
                    </button>
                    <ChevronRight size={12} style={{ flexShrink: 0, opacity: 0.6 }} />
                  </>
                )}
                <span className="cleve-crumb-current">
                  {activeCanvas.kind === 'note'
                    ? currentNote?.title || 'Document'
                    : activeCanvas.kind === 'database'
                      ? currentDb?.name || 'Database'
                      : 'Cleve'}
                </span>
              </nav>
            </div>

            <div className="cleve-toolbar-right" style={{ position: 'relative' }}>
              {activeCanvas.kind !== 'empty' && (
                <button
                  type="button"
                  className="cleve-live-btn"
                  title={
                    liveSyncEnabled
                      ? 'Real-time sync active (click to refresh now)'
                      : 'Live sync paused (click to refresh)'
                  }
                  aria-label="Refresh live sync from Cleve"
                  onClick={() => {
                    void syncActiveCanvasSilently();
                    void syncSidebarSilently();
                  }}
                >
                  <span
                    className={`cleve-live-dot${revalidating ? ' syncing' : !liveSyncEnabled ? ' paused' : ''}`}
                    aria-hidden="true"
                  />
                  {!compact && <span>{revalidating ? 'Syncing' : 'Live'}</span>}
                </button>
              )}

              {activeCanvas.kind === 'note' && currentNote && (
                <ViewModeSwitcher mode={docMode} compact={compact} onChange={setDocMode} />
              )}

              {/* Desktop inline Antigravity context/message controls (capability-gated!) */}
              {!compact && capabilities.updateModelContext && activeCanvas.kind !== 'empty' && (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-outline"
                  title="Attach active Cleve doc as context pill for your next chat message"
                  onClick={() => void handleAttachDocToChat()}
                >
                  {contextAttachedLabel ? (
                    <Check size={13} style={{ color: 'var(--moss-fg)' }} />
                  ) : (
                    <Paperclip size={13} />
                  )}
                  <span>{contextAttachedLabel ? 'Attached' : 'Attach to Chat'}</span>
                </button>
              )}

              {!compact && capabilities.message && (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-clay"
                  onClick={() => setAskMenuOpen((v) => !v)}
                >
                  <Sparkles size={13} />
                  <span>Ask Antigravity</span>
                </button>
              )}

              {/* Pin, Typography, Width controls on Desktop */}
              {!compact && activeCanvas.kind === 'note' && currentNote && (
                <>
                  <button
                    type="button"
                    className={`cleve-btn cleve-btn-icon${currentNote.isPinned ? ' active' : ''}`}
                    title={currentNote.isPinned ? 'Unpin note' : 'Pin note'}
                    aria-label={currentNote.isPinned ? 'Unpin note' : 'Pin note'}
                    onClick={() => void handleTogglePin()}
                  >
                    {currentNote.isPinned ? (
                      <Pin size={14} style={{ color: 'var(--clay-solid)' }} />
                    ) : (
                      <Pin size={14} />
                    )}
                  </button>

                  <button
                    type="button"
                    className={`cleve-btn cleve-btn-icon${styleVariant === 'paper' ? ' active' : ''}`}
                    title={styleVariant === 'paper' ? 'Typography: Paper (Serif)' : 'Typography: Original (Sans)'}
                    aria-label="Toggle Original or Paper typography"
                    onClick={() => {
                      const next = styleVariant === 'original' ? 'paper' : 'original';
                      setStyleVariant(next);
                      void persistPrefs({ themeVariant: next });
                    }}
                  >
                    <Type size={14} />
                  </button>

                  <button
                    type="button"
                    className={`cleve-btn cleve-btn-icon${fullWidth ? ' active' : ''}`}
                    title={fullWidth ? 'Comfortable width (65ch)' : 'Full width'}
                    aria-label="Toggle document width"
                    onClick={() => {
                      const next = !fullWidth;
                      setFullWidth(next);
                      void persistPrefs({ fullWidth: next });
                    }}
                  >
                    {fullWidth ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                  </button>
                </>
              )}

              {/* Inspector Toggle (Outline & Comments) */}
              {activeCanvas.kind === 'note' && currentNote && (
                <button
                  type="button"
                  className={`cleve-btn${inspectorOpen ? ' active' : ''}`}
                  style={{ padding: '4px 8px' }}
                  title="Outline & Comments"
                  aria-label="Toggle Outline and Comments drawer"
                  onClick={() => setInspectorOpen((v) => !v)}
                >
                  <MessageSquare size={14} />
                  {openCommentCount > 0 && (
                    <span className="cleve-badge cleve-badge-clay" style={{ padding: '0 5px', fontSize: 10 }}>
                      {openCommentCount}
                    </span>
                  )}
                </button>
              )}

              {/* Open in Cleve */}
              {!compact && (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-icon"
                  title="Open in Cleve web app"
                  aria-label="Open in Cleve"
                  onClick={() => void bridgeRef.current?.openLink(openExternalUrl)}
                >
                  <ExternalLink size={14} />
                </button>
              )}

              {/* Overflow Menu */}
              <button
                type="button"
                className="cleve-btn cleve-btn-icon"
                aria-label="More document options"
                aria-expanded={overflowOpen}
                onClick={() => setOverflowOpen((v) => !v)}
              >
                <MoreHorizontal size={15} />
              </button>

              {overflowOpen && (
                <div className="cleve-popover" style={{ top: 38, right: 0 }}>
                  <button
                    type="button"
                    className="cleve-popover-item"
                    onClick={() => {
                      const next = styleVariant === 'original' ? 'paper' : 'original';
                      setStyleVariant(next);
                      void persistPrefs({ themeVariant: next });
                      setOverflowOpen(false);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <Type size={13} />
                      Style: {styleVariant === 'paper' ? 'Paper Serif' : 'Original Sans'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cleve-popover-item"
                    onClick={() => {
                      const next = !fullWidth;
                      setFullWidth(next);
                      void persistPrefs({ fullWidth: next });
                      setOverflowOpen(false);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      {fullWidth ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                      {fullWidth ? 'Comfortable Width (65ch)' : 'Full Width'}
                    </span>
                  </button>
                  {activeCanvas.kind === 'note' && currentNote && (
                    <button
                      type="button"
                      className="cleve-popover-item"
                      onClick={() => {
                        setOverflowOpen(false);
                        void handleTogglePin();
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        {currentNote.isPinned ? <PinOff size={13} /> : <Pin size={13} />}
                        {currentNote.isPinned ? 'Unpin Document' : 'Pin Document'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    className="cleve-popover-item"
                    onClick={() => {
                      setOverflowOpen(false);
                      setLiveSyncEnabled((v) => !v);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <span
                        className={`cleve-live-dot${!liveSyncEnabled ? ' paused' : ''}`}
                        aria-hidden="true"
                      />
                      {liveSyncEnabled ? 'Pause Live Sync' : 'Resume Live Sync'}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cleve-popover-item"
                    onClick={() => {
                      setOverflowOpen(false);
                      if (activeCanvas.kind === 'note') void loadNote(activeCanvas.id);
                      else if (activeCanvas.kind === 'database') void loadDatabase(activeCanvas.id);
                      else void bootstrapWorkspace();
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <RefreshCw size={13} />
                      Refresh from Cleve
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cleve-popover-item"
                    onClick={() => {
                      setOverflowOpen(false);
                      void bridgeRef.current?.openLink(openExternalUrl);
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                      <ExternalLink size={13} />
                      Open in Cleve
                    </span>
                  </button>
                  {activeCanvas.kind === 'note' && currentNote && (
                    <button
                      type="button"
                      className="cleve-popover-item cleve-btn-danger"
                      onClick={() => void handleDeleteCurrentNote()}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                        <Trash2 size={13} />
                        Move to Bin
                      </span>
                    </button>
                  )}
                </div>
              )}

              {/* Ask Antigravity Popover (only when capabilities.message is true) */}
              {askMenuOpen && capabilities.message && (
                <div
                  className="cleve-popover"
                  style={{
                    top: compact ? undefined : 38,
                    bottom: compact ? 48 : undefined,
                    right: 0,
                    width: 280,
                    padding: 8,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '2px 4px 6px',
                      fontSize: 11.5,
                      fontWeight: 600,
                      color: 'var(--clay-fg)',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <Sparkles size={12} />
                      Ask Antigravity
                    </span>
                    <button
                      type="button"
                      style={{ border: 'none', background: 'transparent', padding: 2 }}
                      aria-label="Close Ask Antigravity menu"
                      onClick={() => setAskMenuOpen(false)}
                    >
                      <X size={12} />
                    </button>
                  </div>

                  {askPresets.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="cleve-popover-item"
                      onClick={() => void handleAskAntigravity(preset.prompt)}
                    >
                      <span>{preset.label}</span>
                    </button>
                  ))}

                  <form
                    style={{ display: 'flex', gap: 5, marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--cleve-border)' }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const prefix =
                        activeCanvas.kind === 'note' && currentNote
                          ? `Regarding my Cleve doc "${currentNote.title}" (noteId: ${currentNote._id}): `
                          : activeCanvas.kind === 'database' && currentDb
                            ? `Regarding my Cleve database "${currentDb.name}" (folderId: ${currentDb.folderId}): `
                            : '';
                      void handleAskAntigravity(prefix + customPrompt);
                    }}
                  >
                    <input
                      type="text"
                      className="cleve-input"
                      style={{ minHeight: 28, fontSize: 12 }}
                      placeholder="Custom instruction…"
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="cleve-btn cleve-btn-primary"
                      style={{ minHeight: 28, padding: '0 8px' }}
                      disabled={!customPrompt.trim()}
                      aria-label="Send prompt"
                    >
                      <Send size={12} />
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>

          {/* Subtle hairline revalidation bar (zero flicker while switching cached docs) */}
          <div className={`cleve-sync-bar${revalidating ? ' active' : ''}`} aria-hidden="true" />

          {/* Non-destructive remote update / collaborative conflict resolution banner */}
          {remoteUpdatePending && activeCanvas.kind === 'note' && currentNote && (() => {
            const draft = lastDraftRef.current;
            const mergePreview = mergeThreeWay(
              currentNote.content,
              draft.content,
              remoteUpdatePending.note.content,
            );
            const titleConflict =
              draft.title !== currentNote.title &&
              remoteUpdatePending.note.title !== currentNote.title &&
              draft.title !== remoteUpdatePending.note.title;
            const canCleanMerge = !mergePreview.conflict && !titleConflict;
            const mergedTitle =
              draft.title !== currentNote.title ? draft.title : remoteUpdatePending.note.title;
            const diffLines = showConflictDiff
              ? computeCompactDiff(draft.content, remoteUpdatePending.note.content)
              : [];

            return (
              <div className="cleve-remote-banner" role="status">
                <div className="cleve-remote-banner-row">
                  <span>
                    {canCleanMerge
                      ? 'Updated in Cleve on different lines — auto-save paused (clean merge ready).'
                      : 'Conflict: updated in Cleve on overlapping lines — auto-save paused to protect both edits.'}
                  </span>
                  <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                    {canCleanMerge && (
                      <button
                        type="button"
                        className="cleve-btn cleve-btn-primary"
                        style={{ minHeight: 24, padding: '2px 8px', fontSize: 11.5 }}
                        onClick={() => {
                          void handleSaveNote(mergedTitle, mergePreview.merged, {
                            baseOverride: {
                              content: remoteUpdatePending.note.content,
                              title: remoteUpdatePending.note.title,
                              updatedAt:
                                typeof remoteUpdatePending.note.updatedAt === 'number'
                                  ? remoteUpdatePending.note.updatedAt
                                  : undefined,
                            },
                          });
                        }}
                      >
                        Merge &amp; Save
                      </button>
                    )}
                    <button
                      type="button"
                      className="cleve-btn cleve-btn-outline"
                      style={{ minHeight: 24, padding: '2px 8px', fontSize: 11.5 }}
                      onClick={() => setShowConflictDiff((v) => !v)}
                    >
                      {showConflictDiff ? 'Hide Diff' : 'View Diff'}
                    </button>
                    <button
                      type="button"
                      className="cleve-btn cleve-btn-outline"
                      style={{ minHeight: 24, padding: '2px 8px', fontSize: 11.5 }}
                      onClick={() => {
                        const next = remoteUpdatePending;
                        setRemoteUpdatePending(null);
                        setShowConflictDiff(false);
                        setCurrentNote(next.note);
                        if (next.databaseProperties) setCurrentNoteDbProps(next.databaseProperties);
                        setComments(next.comments);
                        setAnchors(next.anchors);
                        setNoteDirty(false);
                        showToast('Loaded latest version from Cleve');
                      }}
                    >
                      Load Cleve Latest
                    </button>
                    <button
                      type="button"
                      className="cleve-btn"
                      style={{ minHeight: 24, padding: '2px 7px', fontSize: 11.5 }}
                      onClick={() => {
                        void handleSaveNote(draft.title, draft.content, { force: true });
                      }}
                    >
                      Keep Mine &amp; Save
                    </button>
                  </div>
                </div>
                {showConflictDiff && (
                  <div className="cleve-conflict-diff" aria-label="Differences between your draft and Cleve">
                    {diffLines.length === 0 ? (
                      <div className="cleve-diff-line same">
                        Title changed: “{draft.title}” → “{remoteUpdatePending.note.title}”
                      </div>
                    ) : (
                      diffLines.map((line, i) => (
                        <div key={i} className={`cleve-diff-line ${line.type}`}>
                          {line.type === 'removed' ? '- ' : line.type === 'added' ? '+ ' : '  '}
                          {line.text || ' '}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Active Workspace Canvas */}
          {(bootstrapping && !currentNote && !currentDb) || loadingNote || loadingDb ? (
            <div className="cleve-empty-state" style={{ flex: 1 }}>
              <span className="cleve-spinner" style={{ width: 22, height: 22 }} aria-hidden="true" />
              <p>Loading from Cleve…</p>
            </div>
          ) : activeCanvas.kind === 'note' && currentNote ? (
            <DocumentView
              note={currentNote}
              databaseProperties={currentNoteDbProps}
              comments={comments}
              anchors={anchors}
              viewMode={docMode}
              fullWidth={fullWidth}
              theme={theme}
              compact={compact}
              canAttachContext={capabilities.updateModelContext}
              activeThreadId={activeThreadId}
              highlightQuote={highlightQuote}
              autoSavePaused={Boolean(remoteUpdatePending)}
              onHeadingsChange={setHeadings}
              onActiveHeadingChange={setActiveHeadingId}
              onDirtyChange={setNoteDirty}
              onDraftChange={(d) => {
                lastDraftRef.current = d;
              }}
              onSaveNote={handleSaveNote}
              onUpdateProperty={handleUpdateNoteProperty}
              onUpdateHtmlBlock={handleUpdateHtmlBlock}
              onNavigateWikilink={(kind, id) => void handleNavigateWikilink(kind, id)}
              onOpenExternal={(url) => void bridgeRef.current?.openLink(url)}
              onSelectCommentThread={(tid) => {
                setActiveThreadId(tid);
                setInspectorTab('comments');
                setInspectorOpen(true);
              }}
              onStartCommentOnQuote={(quote) => {
                setPendingCommentQuote(quote);
                setInspectorTab('comments');
                setInspectorOpen(true);
              }}
              onAttachQuoteToChat={(quote) => void handleAttachDocToChat(quote)}
              onCopySuccess={(msg) => showToast(msg)}
            />
          ) : activeCanvas.kind === 'database' && currentDb ? (
            <DatabaseView
              database={currentDb}
              initialView={dbViewOverride}
              theme={theme}
              onOpenNote={(id, title) => void loadNote(id, { titleHint: title, folderId: currentDb.folderId })}
              onUpdateRowProperty={handleUpdateDbRowProperty}
              onAddEntry={handleAddDatabaseEntry}
            />
          ) : (
            <div className="cleve-empty-state" style={{ flex: 1 }}>
              <CleveLogo size={42} />
              <h3>Select a Cleve document or database</h3>
              <p>
                Pick a recent note, explore your folders and databases, or create a new document to start working.
              </p>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <button
                  type="button"
                  className="cleve-btn cleve-btn-primary"
                  onClick={() => void handleCreateNote()}
                >
                  <FilePlus size={14} />
                  <span>New Note</span>
                </button>
                {compact && (
                  <button
                    type="button"
                    className="cleve-btn cleve-btn-outline"
                    onClick={() => setSidebarOpen(true)}
                  >
                    <Menu size={14} />
                    <span>Browse Folders</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </main>

        {/* Right Inspector Drawer (Outline & Comments) */}
        {activeCanvas.kind === 'note' && currentNote && (
          <InspectorDrawer
            compact={compact}
            isOpen={inspectorOpen}
            tab={inspectorTab}
            onTabChange={setInspectorTab}
            onClose={() => setInspectorOpen(false)}
            headings={headings}
            activeHeadingId={activeHeadingId}
            onJumpToHeading={handleJumpToHeading}
            threads={comments}
            activeThreadId={activeThreadId}
            onSelectThread={(tid) => setActiveThreadId(tid)}
            pendingQuote={pendingCommentQuote}
            onClearPendingQuote={() => setPendingCommentQuote(null)}
            onAddComment={handleAddComment}
            onReplyComment={handleReplyComment}
            onResolveComment={handleResolveComment}
          />
        )}
      </div>

      {/* Bottom Antigravity Knowledge Work Bar (rendered on compact Side Pane; safe with hideFloatingComposer: true) */}
      {compact && (hasContextFeatures || activeCanvas.kind !== 'empty') && (
        <div className="cleve-bottom-bar" role="region" aria-label="Antigravity knowledge work actions">
          <div className="cleve-bottom-bar-group">
            {capabilities.updateModelContext && activeCanvas.kind !== 'empty' && (
              <button
                type="button"
                className="cleve-btn cleve-btn-outline"
                style={{ minHeight: 30, fontSize: 12 }}
                onClick={() => void handleAttachDocToChat()}
              >
                {contextAttachedLabel ? (
                  <Check size={13} style={{ color: 'var(--moss-fg)' }} />
                ) : (
                  <Paperclip size={13} />
                )}
                <span>{contextAttachedLabel ? 'Attached' : 'Attach to Chat'}</span>
              </button>
            )}
            {capabilities.message && (
              <button
                type="button"
                className="cleve-btn cleve-btn-clay"
                style={{ minHeight: 30, fontSize: 12 }}
                onClick={() => setAskMenuOpen((v) => !v)}
              >
                <Sparkles size={13} />
                <span>Ask Antigravity</span>
              </button>
            )}
          </div>

          <div className="cleve-bottom-bar-group">
            {noteDirty && (
              <span className="cleve-badge cleve-badge-clay" style={{ fontSize: 10.5 }}>
                Unsaved
              </span>
            )}
            <button
              type="button"
              className="cleve-btn"
              style={{ minHeight: 28, fontSize: 12 }}
              onClick={() => void bridgeRef.current?.openLink(openExternalUrl)}
            >
              <ExternalLink size={12} />
              <span>Cleve</span>
            </button>
          </div>
        </div>
      )}

      {/* Compact Ask Antigravity Sheet positioned above bottom bar */}
      {compact && askMenuOpen && capabilities.message && (
        <div
          className="cleve-popover"
          style={{
            position: 'fixed',
            bottom: 54,
            left: 12,
            right: 12,
            minWidth: 0,
            padding: 10,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 6,
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--clay-fg)',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Sparkles size={13} />
              Ask Antigravity
            </span>
            <button
              type="button"
              style={{ border: 'none', background: 'transparent', padding: 2 }}
              aria-label="Close"
              onClick={() => setAskMenuOpen(false)}
            >
              <X size={13} />
            </button>
          </div>
          {askPresets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="cleve-popover-item"
              onClick={() => void handleAskAntigravity(preset.prompt)}
            >
              <span>{preset.label}</span>
            </button>
          ))}
          <form
            style={{ display: 'flex', gap: 6, marginTop: 8 }}
            onSubmit={(e) => {
              e.preventDefault();
              const prefix =
                activeCanvas.kind === 'note' && currentNote
                  ? `Regarding my Cleve doc "${currentNote.title}" (noteId: ${currentNote._id}): `
                  : '';
              void handleAskAntigravity(prefix + customPrompt);
            }}
          >
            <input
              type="text"
              className="cleve-input"
              placeholder="Ask or edit via MCP…"
              value={customPrompt}
              onChange={(e) => setCustomPrompt(e.target.value)}
            />
            <button
              type="submit"
              className="cleve-btn cleve-btn-primary"
              disabled={!customPrompt.trim()}
              aria-label="Send"
            >
              <Send size={13} />
            </button>
          </form>
        </div>
      )}

      {/* Toast Feedback */}
      {toast && (
        <div className={`cleve-toast${toast.isError ? ' error' : ''}`} role="status">
          {toast.message}
        </div>
      )}
    </div>
  );
};
