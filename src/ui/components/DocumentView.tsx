import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Code,
  Columns2,
  ExternalLink,
  MessageSquarePlus,
  Paperclip,
  Play,
  Save,
} from 'lucide-react';
import type {
  CleveCommentAnchor,
  CleveCommentThread,
  CleveDatabaseProperty,
  CleveNoteDetail,
  ClevePropertyValue,
} from '../../shared/protocol';
import {
  parseCleveDocument,
  toggleMarkdownTaskAtIndex,
  type HeadingItem,
} from '../lib/cleveMarkdown';
import { adjustSelectionForRemoteUpdate } from '../../shared/merge';
import type { CleveThemeMode } from '../lib/cleveTheme';
import { CleveHtmlBlock } from './CleveHtmlBlock';
import { MermaidBlock } from './MermaidBlock';
import { PropertiesBar } from './PropertiesBar';

export type DocViewMode = 'preview' | 'edit' | 'split';

interface DocumentViewProps {
  note: CleveNoteDetail;
  databaseProperties?: CleveDatabaseProperty[];
  comments: CleveCommentThread[];
  anchors: CleveCommentAnchor[];
  viewMode: DocViewMode;
  fullWidth: boolean;
  theme: CleveThemeMode;
  compact: boolean;
  canAttachContext: boolean;
  activeThreadId: string | null;
  highlightQuote?: string | null;
  autoSavePaused?: boolean;
  onHeadingsChange: (headings: HeadingItem[]) => void;
  onActiveHeadingChange: (id: string | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  onDraftChange?: (draft: { title: string; content: string }) => void;
  onSaveNote: (
    title: string,
    content: string,
    opts?: { force?: boolean },
  ) => Promise<boolean | void>;
  onUpdateProperty: (name: string, value: ClevePropertyValue) => Promise<void>;
  onUpdateHtmlBlock: (
    block: { blockId?: string; index: number; title?: string },
    nextHtml: string,
  ) => Promise<void>;
  onNavigateWikilink: (kind: 'note' | 'folder', id: string) => void;
  onOpenExternal: (url: string) => void;
  onSelectCommentThread: (threadId: string) => void;
  onStartCommentOnQuote: (quote: string) => void;
  onAttachQuoteToChat: (quote: string) => void;
  onCopySuccess: (msg: string) => void;
}

export const DocumentView: React.FC<DocumentViewProps> = ({
  note,
  databaseProperties,
  comments,
  anchors,
  viewMode,
  fullWidth,
  theme,
  compact,
  canAttachContext,
  activeThreadId,
  highlightQuote,
  autoSavePaused = false,
  onHeadingsChange,
  onActiveHeadingChange,
  onDirtyChange,
  onDraftChange,
  onSaveNote,
  onUpdateProperty,
  onUpdateHtmlBlock,
  onNavigateWikilink,
  onOpenExternal,
  onSelectCommentThread,
  onStartCommentOnQuote,
  onAttachQuoteToChat,
  onCopySuccess,
}) => {
  const [draftTitle, setDraftTitle] = useState(note.title);
  const [draftContent, setDraftContent] = useState(note.content);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [selectedText, setSelectedText] = useState<string>('');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const noteIdRef = useRef(note._id);
  const prevDraftContentRef = useRef(note.content);

  // Sync drafts when switching notes or when server updates note externally
  // Preserves textarea caret & scroll offset when a live remote edit lands in place.
  useEffect(() => {
    const isNewNote = noteIdRef.current !== note._id;
    noteIdRef.current = note._id;
    if (isNewNote || !saving) {
      const ta = textareaRef.current;
      const isFocused = !isNewNote && ta !== null && document.activeElement === ta;
      const prevText = prevDraftContentRef.current;
      const prevStart = ta?.selectionStart ?? 0;
      const prevEnd = ta?.selectionEnd ?? 0;
      const prevScrollTop = ta?.scrollTop ?? 0;

      setDraftTitle(note.title);
      setDraftContent(note.content);
      prevDraftContentRef.current = note.content;
      setSelectedText('');

      if (isFocused && ta && prevText !== note.content) {
        const nextSel = adjustSelectionForRemoteUpdate(prevText, note.content, prevStart, prevEnd);
        window.requestAnimationFrame(() => {
          if (textareaRef.current === ta && document.activeElement === ta) {
            ta.setSelectionRange(nextSel.start, nextSel.end);
            ta.scrollTop = prevScrollTop;
          }
        });
      }
    }
  }, [note._id, note.title, note.content]);

  useEffect(() => {
    prevDraftContentRef.current = draftContent;
    onDraftChange?.({ title: draftTitle, content: draftContent });
  }, [draftTitle, draftContent, onDraftChange]);

  const isDirty = draftTitle !== note.title || draftContent !== note.content;

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  const effectiveMode: DocViewMode = compact && viewMode === 'split' ? 'edit' : viewMode;

  const commitSave = useCallback(
    async (titleToSave: string, contentToSave: string) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setSaving(true);
      try {
        const result = await onSaveNote(titleToSave, contentToSave);
        if (result !== false) {
          setLastSavedAt(Date.now());
        }
      } finally {
        setSaving(false);
      }
    },
    [onSaveNote],
  );

  // Debounced auto-save for eager persistence (paused automatically if a remote conflict is active!)
  useEffect(() => {
    if (!isDirty || autoSavePaused) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = window.setTimeout(() => {
      void commitSave(draftTitle, draftContent);
    }, 1100);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [draftTitle, draftContent, isDirty, autoSavePaused, commitSave]);

  // Cmd/Ctrl+S immediate save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (isDirty) {
          void commitSave(draftTitle, draftContent);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDirty, draftTitle, draftContent, commitSave]);

  const combinedAnchors = useMemo<CleveCommentAnchor[]>(() => {
    const list = [...anchors];
    if (highlightQuote) {
      list.push({ threadId: '__highlight__', quote: highlightQuote });
    }
    return list;
  }, [anchors, highlightQuote]);

  const parsed = useMemo(
    () =>
      parseCleveDocument(draftContent, draftTitle || note.title, {
        stripLeadingH1: true,
        anchors: combinedAnchors,
        threads: comments,
      }),
    [draftContent, draftTitle, note.title, combinedAnchors, comments],
  );

  useEffect(() => {
    onHeadingsChange(parsed.headings);
  }, [parsed.headings, onHeadingsChange]);

  // Highlight active comment span when activeThreadId changes
  useEffect(() => {
    const container = viewportRef.current;
    if (!container) return;
    container.querySelectorAll('.cleve-comment-mark.active').forEach((el) => {
      el.classList.remove('active');
    });
    if (activeThreadId) {
      const target = container.querySelector(
        `.cleve-comment-mark[data-comment-thread="${CSS.escape(activeThreadId)}"]`,
      );
      if (target) {
        target.classList.add('active');
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [activeThreadId, parsed]);

  // Scroll spy for outline rail
  const handleScroll = useCallback(() => {
    const container = viewportRef.current;
    if (!container || parsed.headings.length === 0) return;
    const topOffset = container.getBoundingClientRect().top + 80;
    let currentId: string | null = parsed.headings[0].id;
    for (const h of parsed.headings) {
      const el = container.querySelector(`#${CSS.escape(h.id)}`);
      if (el && el.getBoundingClientRect().top <= topOffset) {
        currentId = h.id;
      }
    }
    onActiveHeadingChange(currentId);
  }, [parsed.headings, onActiveHeadingChange]);

  // Capture text selection inside Preview for "Comment" and "Attach quote to Chat"
  const handlePreviewMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (text.length >= 3 && text.length <= 400) {
      setSelectedText(text);
    } else {
      setSelectedText('');
    }
  };

  // Delegated click handler inside rendered Cleve Markdown HTML
  const handleProseClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // 1) Interactive Task Checkbox
    if (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'checkbox') {
      const idxAttr = target.getAttribute('data-task-index');
      if (idxAttr !== null) {
        const taskIdx = Number(idxAttr);
        if (!Number.isNaN(taskIdx)) {
          const nextContent = toggleMarkdownTaskAtIndex(draftContent, taskIdx);
          setDraftContent(nextContent);
          void commitSave(draftTitle, nextContent);
        }
      }
      return;
    }

    // 2) Copy code button
    const copyBtn = target.closest<HTMLElement>('[data-copy-code]');
    if (copyBtn) {
      e.preventDefault();
      const rawCode = copyBtn.getAttribute('data-copy-code') ?? '';
      if (navigator.clipboard) {
        void navigator.clipboard.writeText(rawCode).then(() => onCopySuccess('Code copied'));
      }
      return;
    }

    // 3) Comment Highlight Anchor
    const commentSpan = target.closest<HTMLElement>('[data-comment-thread]');
    if (commentSpan) {
      const tid = commentSpan.getAttribute('data-comment-thread');
      if (tid && tid !== '__highlight__') {
        e.preventDefault();
        onSelectCommentThread(tid);
      }
      return;
    }

    // 4) Wikilink Chip ([[Label|/notes/id]] or [[Label|/folders/id]])
    const wiki = target.closest<HTMLElement>('[data-wikilink-kind]');
    if (wiki) {
      e.preventDefault();
      const kind = wiki.getAttribute('data-wikilink-kind') === 'folder' ? 'folder' : 'note';
      const id = wiki.getAttribute('data-wikilink-id');
      if (id) onNavigateWikilink(kind, id);
      return;
    }

    // 5) External link
    const link = target.closest<HTMLAnchorElement>('a[href]');
    if (link && link.href && /^https?:\/\//i.test(link.href)) {
      e.preventDefault();
      onOpenExternal(link.href);
    }
  };

  const hasProperties =
    (note.properties && Object.keys(note.properties).length > 0) ||
    (databaseProperties && databaseProperties.length > 0);

  const renderPreviewContent = () => (
    <div
      className={`cleve-doc-column${fullWidth ? ' full-width' : ''}`}
      onMouseUp={handlePreviewMouseUp}
    >
      <header className="cleve-doc-header">
        <div className="cleve-doc-meta-strip">
          {note.database && (
            <button
              type="button"
              className="cleve-badge cleve-badge-clay"
              style={{ border: 'none', cursor: 'pointer' }}
              onClick={() => onNavigateWikilink('folder', note.database!.folderId)}
            >
              {note.database.name}
            </button>
          )}
          {note.updatedAt && (
            <span>
              Updated{' '}
              {new Date(note.updatedAt).toLocaleDateString(undefined, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </span>
          )}
          {saving && (
            <span style={{ color: 'var(--clay-fg)', fontWeight: 550 }}>Saving…</span>
          )}
          {!saving && lastSavedAt && !isDirty && (
            <span style={{ color: 'var(--moss-fg)' }}>Saved</span>
          )}
        </div>
        <h1 className="cleve-doc-title">{parsed.title}</h1>
      </header>

      {hasProperties && (
        <PropertiesBar
          properties={note.properties ?? {}}
          schema={databaseProperties}
          theme={theme}
          canEdit={note.permission !== 'viewer'}
          onUpdateProperty={onUpdateProperty}
          onOpenLink={onOpenExternal}
        />
      )}

      <div className="cleve-prose" onClick={handleProseClick}>
        {parsed.segments.length === 0 ? (
          <p style={{ color: 'var(--cleve-ink-subtle)', fontStyle: 'italic' }}>
            This document is empty. Switch to Edit mode to start writing.
          </p>
        ) : (
          parsed.segments.map((seg) => {
            if (seg.type === 'markdown') {
              return <div key={seg.key} dangerouslySetInnerHTML={{ __html: seg.html }} />;
            }
            if (seg.type === 'html-block') {
              return (
                <CleveHtmlBlock
                  key={seg.key}
                  frameKey={`${note._id}-${seg.key}`}
                  index={seg.index}
                  blockId={seg.blockId}
                  title={seg.title}
                  html={seg.html}
                  theme={theme}
                  canEdit={note.permission !== 'viewer'}
                  onSave={(nextHtml) =>
                    onUpdateHtmlBlock(
                      { blockId: seg.blockId, index: seg.index, title: seg.title },
                      nextHtml,
                    )
                  }
                />
              );
            }
            if (seg.type === 'mermaid') {
              return <MermaidBlock key={seg.key} code={seg.code} theme={theme} />;
            }
            if (seg.type === 'youtube') {
              return (
                <div key={seg.key} className="cleve-youtube-card">
                  <div className="cleve-youtube-left">
                    <div className="cleve-youtube-play" aria-hidden="true">
                      <Play size={18} fill="currentColor" />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--cleve-ink)' }}>
                        YouTube Video
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--cleve-ink-muted)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {seg.src || 'YouTube embed'}
                        {seg.start ? ` · starts at ${seg.start}s` : ''}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="cleve-btn cleve-btn-outline"
                    onClick={() => seg.src && onOpenExternal(seg.src)}
                  >
                    <ExternalLink size={13} />
                    <span>Watch</span>
                  </button>
                </div>
              );
            }
            return null;
          })
        )}
      </div>

      {/* Floating Selection Action Bar (Comment + Attach Quote to Chat) */}
      {selectedText && (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <div className="cleve-selection-bar" role="toolbar" aria-label="Text selection actions">
            <span
              style={{
                maxWidth: 160,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                fontSize: 11.5,
                color: 'var(--cleve-ink-muted)',
                paddingLeft: 6,
              }}
            >
              “{selectedText}”
            </span>
            <button
              type="button"
              className="cleve-btn cleve-btn-clay"
              style={{ minHeight: 26, borderRadius: 999, padding: '2px 10px', fontSize: 12 }}
              onClick={() => {
                onStartCommentOnQuote(selectedText);
                setSelectedText('');
              }}
            >
              <MessageSquarePlus size={12} />
              <span>Comment</span>
            </button>
            {canAttachContext && (
              <button
                type="button"
                className="cleve-btn cleve-btn-primary"
                style={{ minHeight: 26, borderRadius: 999, padding: '2px 10px', fontSize: 12 }}
                onClick={() => {
                  onAttachQuoteToChat(selectedText);
                  setSelectedText('');
                }}
              >
                <Paperclip size={12} />
                <span>Attach quote</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const renderEditorPane = () => (
    <div className={`cleve-doc-column editor-column${fullWidth ? ' full-width' : ''}`}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 14,
          paddingBottom: 10,
          borderBottom: '1px solid var(--cleve-border)',
          fontFamily: 'var(--font-ui)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--cleve-ink-muted)' }}>
          <Code size={13} />
          <span>Cleve Markdown</span>
          {autoSavePaused ? (
            <span className="cleve-badge" style={{ background: 'var(--pollen-bg)', color: 'var(--pollen-fg)' }}>
              Auto-save paused (remote change)
            </span>
          ) : isDirty ? (
            <span className="cleve-badge cleve-badge-clay">Unsaved changes</span>
          ) : lastSavedAt ? (
            <span style={{ color: 'var(--moss-fg)' }}>Synced</span>
          ) : null}
        </div>
        <button
          type="button"
          className="cleve-btn cleve-btn-primary"
          style={{ minHeight: 26, fontSize: 12 }}
          disabled={!isDirty || saving || autoSavePaused}
          onClick={() => void commitSave(draftTitle, draftContent)}
        >
          <Save size={12} />
          <span>{saving ? 'Saving…' : 'Save (⌘S)'}</span>
        </button>
      </div>

      <input
        type="text"
        className="cleve-doc-title-input"
        style={{ marginBottom: 12 }}
        value={draftTitle}
        placeholder="Document title…"
        aria-label="Document title"
        onChange={(e) => {
          const nextTitle = e.target.value;
          setDraftTitle(nextTitle);
          // Keep leading # H1 synchronized if present
          if (/^\s*#\s+[^\n]+/.test(draftContent)) {
            setDraftContent(draftContent.replace(/^(\s*#\s+)[^\n]+/, `$1${nextTitle}`));
          }
        }}
      />

      <textarea
        ref={textareaRef}
        className="cleve-editor-textarea"
        value={draftContent}
        placeholder="Write in Cleve Markdown (# Headings, > [!TIP] callouts, ==highlights==, [[Links|/notes/id]], $$math$$)…"
        aria-label="Document Markdown content"
        onChange={(e) => setDraftContent(e.target.value)}
      />
    </div>
  );

  if (effectiveMode === 'split') {
    return (
      <div className="cleve-doc-split">
        <div className="cleve-doc-split-pane editor-pane">{renderEditorPane()}</div>
        <div
          className="cleve-doc-split-pane"
          ref={viewportRef}
          onScroll={handleScroll}
        >
          {renderPreviewContent()}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`cleve-doc-viewport${effectiveMode === 'edit' ? ' editor-viewport' : ''}`}
      ref={viewportRef}
      onScroll={effectiveMode === 'preview' ? handleScroll : undefined}
    >
      {effectiveMode === 'edit' ? renderEditorPane() : renderPreviewContent()}
    </div>
  );
};

export const ViewModeSwitcher: React.FC<{
  mode: DocViewMode;
  compact: boolean;
  onChange: (mode: DocViewMode) => void;
}> = ({ mode, compact, onChange }) => (
  <div className="cleve-segmented" role="tablist" aria-label="Document mode">
    <button
      type="button"
      role="tab"
      aria-selected={mode === 'preview'}
      className={mode === 'preview' ? 'active' : ''}
      onClick={() => onChange('preview')}
      title="Rich Cleve Preview"
    >
      <BookOpen size={12} />
      <span>Preview</span>
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={mode === 'edit'}
      className={mode === 'edit' ? 'active' : ''}
      onClick={() => onChange('edit')}
      title="Edit Markdown"
    >
      <Code size={12} />
      <span>Edit</span>
    </button>
    {!compact && (
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'split'}
        className={mode === 'split' ? 'active' : ''}
        onClick={() => onChange('split')}
        title="Side-by-side Edit & Preview"
      >
        <Columns2 size={12} />
        <span>Split</span>
      </button>
    )}
  </div>
);
