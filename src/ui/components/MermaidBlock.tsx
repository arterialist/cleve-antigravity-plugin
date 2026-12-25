import React, { useMemo, useState } from 'react';
import { Code2, Copy, Check, GitBranch } from 'lucide-react';
import { renderMermaidSvg } from '../lib/mermaidSvg';
import type { CleveThemeMode } from '../lib/cleveTheme';

interface MermaidBlockProps {
  code: string;
  theme: CleveThemeMode;
}

export const MermaidBlock: React.FC<MermaidBlockProps> = ({ code, theme }) => {
  const [view, setView] = useState<'preview' | 'code'>('preview');
  const [copied, setCopied] = useState(false);

  const rendered = useMemo(() => renderMermaidSvg(code, theme), [code, theme]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard may be restricted
    }
  };

  return (
    <div className="cleve-embed-card">
      <div className="cleve-embed-header">
        <div className="cleve-embed-title">
          <GitBranch size={13} style={{ color: 'var(--creek-fg)' }} />
          <span>Mermaid · {rendered.diagramType}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 24, padding: '2px 7px', fontSize: 11.5 }}
            onClick={() => void handleCopy()}
          >
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <div className="cleve-segmented">
            <button
              type="button"
              className={view === 'preview' ? 'active' : ''}
              onClick={() => setView('preview')}
            >
              Diagram
            </button>
            <button
              type="button"
              className={view === 'code' ? 'active' : ''}
              onClick={() => setView('code')}
            >
              <Code2 size={12} />
              <span>Code</span>
            </button>
          </div>
        </div>
      </div>

      {view === 'preview' && rendered.svg ? (
        <div
          style={{ padding: '16px 14px', overflowX: 'auto', background: 'var(--cleve-paper)' }}
          dangerouslySetInnerHTML={{ __html: rendered.svg }}
        />
      ) : (
        <pre
          style={{
            margin: 0,
            padding: '13px 15px',
            overflowX: 'auto',
            fontFamily: 'var(--font-mono)',
            fontSize: 12.5,
            lineHeight: 1.55,
            color: 'var(--cleve-ink)',
            background: 'var(--cleve-paper)',
          }}
        >
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};
