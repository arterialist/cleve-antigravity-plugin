import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Eye, Save } from 'lucide-react';
import { buildCleveBlockSrcdoc, type CleveThemeMode } from '../lib/cleveTheme';

interface CleveHtmlBlockProps {
  frameKey: string;
  title?: string;
  blockId?: string;
  index: number;
  html: string;
  theme: CleveThemeMode;
  canEdit?: boolean;
  onSave?: (nextHtml: string) => Promise<void>;
}

/**
 * Renders a Cleve `html cleve-block` inside a nested sandboxed iframe (`sandbox="allow-scripts"`)
 * with injected `--cleve-*` CSS variables, live theme synchronization (`cleve:themechange`),
 * automatic height resizing via postMessage, and a Preview / Code toggle with inline edit save.
 */
export const CleveHtmlBlock: React.FC<CleveHtmlBlockProps> = ({
  frameKey,
  title,
  blockId,
  index,
  html,
  theme,
  canEdit = true,
  onSave,
}) => {
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  const [draft, setDraft] = useState(html);
  const [saving, setSaving] = useState(false);
  const [height, setHeight] = useState<number>(220);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const initialThemeRef = useRef<CleveThemeMode>(theme);

  useEffect(() => {
    setDraft(html);
  }, [html]);

  // Listen for auto-resize events posted by this specific nested iframe
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const d = ev.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'cleve-block:resize' && d.frameKey === frameKey && typeof d.height === 'number') {
        const clamped = Math.max(72, Math.min(8000, Math.ceil(d.height)));
        setHeight(clamped);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [frameKey]);

  // Build srcdoc only when html changes so live theme switches dispatch cleve:themechange without reloading iframe state
  const srcdoc = useMemo(
    () => buildCleveBlockSrcdoc(html, initialThemeRef.current, frameKey),
    [html, frameKey],
  );

  // Sync theme switches into the already-mounted iframe
  useEffect(() => {
    initialThemeRef.current = theme;
    const win = iframeRef.current?.contentWindow;
    if (win) {
      try {
        win.postMessage({ type: 'cleve-block:theme', frameKey, theme }, '*');
      } catch {
        // sandboxed frame may still be initializing
      }
    }
  }, [theme, frameKey]);

  const handleSave = async () => {
    if (!onSave || saving) return;
    setSaving(true);
    try {
      await onSave(draft);
      setTab('preview');
    } finally {
      setSaving(false);
    }
  };

  const isDirty = draft !== html;

  return (
    <div className="cleve-embed-card" data-cleve-block-id={blockId ?? String(index)}>
      <div className="cleve-embed-header">
        <div className="cleve-embed-title">
          <span
            className="cleve-badge cleve-badge-clay"
            style={{ fontSize: 10, padding: '1px 5px', textTransform: 'uppercase' }}
          >
            HTML Block
          </span>
          <span>{title || `Interactive Block ${index + 1}`}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {tab === 'code' && canEdit && onSave && (
            <button
              type="button"
              className="cleve-btn cleve-btn-primary"
              style={{ minHeight: 24, padding: '2px 9px', fontSize: 11.5 }}
              disabled={!isDirty || saving}
              onClick={() => void handleSave()}
            >
              <Save size={12} />
              <span>{saving ? 'Saving…' : 'Save HTML'}</span>
            </button>
          )}
          <div className="cleve-segmented" role="tablist" aria-label="HTML block view mode">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'preview'}
              className={tab === 'preview' ? 'active' : ''}
              onClick={() => setTab('preview')}
            >
              <Eye size={12} />
              <span>Preview</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'code'}
              className={tab === 'code' ? 'active' : ''}
              onClick={() => setTab('code')}
            >
              <Code2 size={12} />
              <span>Code</span>
            </button>
          </div>
        </div>
      </div>

      {tab === 'preview' ? (
        <iframe
          ref={iframeRef}
          title={title || `Cleve HTML Block ${index + 1}`}
          className="cleve-embed-iframe"
          sandbox="allow-scripts"
          srcDoc={srcdoc}
          style={{ height: `${height}px` }}
          onLoad={() => {
            try {
              iframeRef.current?.contentWindow?.postMessage(
                { type: 'cleve-block:theme', frameKey, theme },
                '*',
              );
            } catch {
              // noop
            }
          }}
        />
      ) : (
        <textarea
          className="cleve-embed-editor"
          value={draft}
          readOnly={!canEdit || !onSave}
          spellCheck={false}
          aria-label="HTML block source code"
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
    </div>
  );
};
