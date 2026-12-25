import React, { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  ExternalLink,
  PanelRightOpen,
  Paperclip,
  Pin,
} from 'lucide-react';
import type {
  CleveDatabaseProperty,
  CleveNoteDetail,
} from '../../shared/protocol';
import { parseCleveDocument } from '../lib/cleveMarkdown';
import { getPillColors, type CleveThemeMode } from '../lib/cleveTheme';
import type { CleveMcpBridge } from '../lib/mcpBridge';
import { CleveLogo } from './CleveLogo';
import { CleveHtmlBlock } from './CleveHtmlBlock';
import { MermaidBlock } from './MermaidBlock';

interface InlinePreviewCardProps {
  note: CleveNoteDetail;
  databaseProperties?: CleveDatabaseProperty[];
  theme: CleveThemeMode;
  bridge: CleveMcpBridge;
}

export const InlinePreviewCard: React.FC<InlinePreviewCardProps> = ({
  note,
  databaseProperties,
  theme,
  bridge,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [attached, setAttached] = useState(false);

  const parsed = useMemo(
    () => parseCleveDocument(note.content || '', note.title || 'Untitled', { stripLeadingH1: true }),
    [note.content, note.title],
  );

  const propEntries = useMemo(() => {
    const props = note.properties ?? {};
    const order = (databaseProperties ?? []).map((p) => p.name);
    const keys = Array.from(new Set([...order, ...Object.keys(props)]));
    return keys
      .map((k) => ({ key: k, value: props[k] }))
      .filter(({ value }) => value !== null && value !== undefined && value !== '' && value !== false);
  }, [note.properties, databaseProperties]);

  const handleAttach = async () => {
    const ok = await bridge.attachContext({
      text: `# ${parsed.title}\n\nCleve Note ID: ${note._id}\nURL: ${note.url}\n\n${note.content}`,
      label: parsed.title,
      description: `Cleve doc (${note._id})`,
    });
    if (ok) {
      setAttached(true);
      window.setTimeout(() => setAttached(false), 2400);
    }
  };

  const handleOpenInSidePane = async () => {
    await bridge.sendMessage(
      `Open my Cleve note "${parsed.title}" (noteId: ${note._id}) in the Cleve side pane using open_note.`,
    );
  };

  const handleProseClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const link = target.closest<HTMLAnchorElement>('a[href]');
    if (link && link.href && /^https?:\/\//i.test(link.href)) {
      e.preventDefault();
      void bridge.openLink(link.href);
    }
  };

  return (
    <article className="cleve-inline-card" aria-label={`Cleve document preview: ${parsed.title}`}>
      <header className="cleve-inline-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
          <CleveLogo size={20} />
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 13.5,
                fontWeight: 600,
                color: 'var(--cleve-ink)',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {parsed.title}
              </span>
              {note.isPinned && <Pin size={12} style={{ color: 'var(--clay-solid)', flexShrink: 0 }} />}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--cleve-ink-muted)' }}>
              {note.database && (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--clay-fg)' }}>
                  <Database size={11} />
                  {note.database.name}
                </span>
              )}
              {note.workspace?.name && <span>{note.workspace.name}</span>}
              {!note.database && !note.workspace?.name && <span>Cleve Document</span>}
            </div>
          </div>
        </div>

        <button
          type="button"
          className="cleve-btn cleve-btn-outline"
          style={{ minHeight: 26, fontSize: 12 }}
          onClick={() => void bridge.openLink(note.url)}
        >
          <ExternalLink size={12} />
          <span>Open in Cleve</span>
        </button>
      </header>

      {/* Inline Property Pills Strip */}
      {propEntries.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            padding: '9px 16px',
            borderBottom: '1px solid var(--cleve-border)',
            background: 'var(--cleve-canvas)',
          }}
        >
          {propEntries.slice(0, 6).map(({ key, value }) => {
            const label = Array.isArray(value) ? value.join(', ') : String(value);
            const colors = getPillColors(label, theme);
            return (
              <span
                key={key}
                className="cleve-pill"
                style={{ background: colors.bg, color: colors.fg, fontSize: 11.5 }}
              >
                <span style={{ opacity: 0.72 }}>{key}:</span>
                <strong>{label}</strong>
              </span>
            );
          })}
        </div>
      )}

      {/* Rich Rendered Preview */}
      <div className={`cleve-inline-body${expanded ? '' : ' collapsed'}`}>
        <div className="cleve-prose" style={{ fontSize: 14.5 }} onClick={handleProseClick}>
          {parsed.segments.map((seg) => {
            if (seg.type === 'markdown') {
              return <div key={seg.key} dangerouslySetInnerHTML={{ __html: seg.html }} />;
            }
            if (seg.type === 'html-block') {
              return (
                <CleveHtmlBlock
                  key={seg.key}
                  frameKey={`inline-${note._id}-${seg.key}`}
                  index={seg.index}
                  blockId={seg.blockId}
                  title={seg.title}
                  html={seg.html}
                  theme={theme}
                  canEdit={false}
                />
              );
            }
            if (seg.type === 'mermaid') {
              return <MermaidBlock key={seg.key} code={seg.code} theme={theme} />;
            }
            return null;
          })}
        </div>

        {!expanded && (
          <div className="cleve-inline-fade">
            <button
              type="button"
              className="cleve-btn cleve-btn-outline"
              style={{ minHeight: 26, borderRadius: 999, padding: '2px 12px', fontSize: 12 }}
              onClick={() => setExpanded(true)}
            >
              <ChevronDown size={13} />
              <span>Show full preview</span>
            </button>
          </div>
        )}
      </div>

      <footer className="cleve-inline-footer">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {bridge.capabilities.message && (
            <button
              type="button"
              className="cleve-btn cleve-btn-primary"
              style={{ minHeight: 27, fontSize: 12 }}
              onClick={() => void handleOpenInSidePane()}
            >
              <PanelRightOpen size={13} />
              <span>Open in Side Pane</span>
            </button>
          )}
          {bridge.capabilities.updateModelContext && (
            <button
              type="button"
              className="cleve-btn cleve-btn-outline"
              style={{ minHeight: 27, fontSize: 12 }}
              onClick={() => void handleAttach()}
            >
              {attached ? <Check size={13} style={{ color: 'var(--moss-fg)' }} /> : <Paperclip size={13} />}
              <span>{attached ? 'Attached to Chat' : 'Attach to Chat'}</span>
            </button>
          )}
        </div>

        {expanded && (
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 26, fontSize: 12 }}
            onClick={() => setExpanded(false)}
          >
            <ChevronUp size={13} />
            <span>Collapse</span>
          </button>
        )}
      </footer>
    </article>
  );
};
