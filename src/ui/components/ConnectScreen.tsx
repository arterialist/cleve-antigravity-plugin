import React, { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, FileText, Layers, MessageSquare, RefreshCw, Sparkles } from 'lucide-react';
import { CleveLogo } from './CleveLogo';
import type { CleveMcpBridge } from '../lib/mcpBridge';
import { APP_TOOLS } from '../../shared/protocol';

interface ConnectScreenProps {
  bridge: CleveMcpBridge;
  onAuthenticated: () => void | Promise<void>;
  compact?: boolean;
  externalError?: string | null;
}

export const ConnectScreen: React.FC<ConnectScreenProps> = ({
  bridge,
  onAuthenticated,
  compact = false,
  externalError = null,
}) => {
  const [phase, setPhase] = useState<'idle' | 'starting' | 'waiting' | 'loading' | 'error'>('idle');
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [authState, setAuthState] = useState<string | undefined>(undefined);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pollTimerRef.current !== null) {
        window.clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const finishAuth = async () => {
    stopPolling();
    setPhase('loading');
    setErrorMsg(null);
    await onAuthenticated();
    if (mountedRef.current) {
      setPhase('idle');
    }
  };

  const pollOnce = async (stateToken?: string) => {
    if (!mountedRef.current) return;
    const res = await bridge.callTool(APP_TOOLS.AUTH_POLL, stateToken ? { state: stateToken } : {});
    if (!mountedRef.current) return;

    if (!res.ok) {
      setPhase('error');
      setErrorMsg(res.error.message || 'Authentication check failed.');
      stopPolling();
      return;
    }

    if (res.status === 'authenticated') {
      await finishAuth();
      return;
    }

    if (res.status === 'error') {
      setPhase('error');
      setErrorMsg(res.error || 'Sign-in was cancelled or failed.');
      stopPolling();
      return;
    }

    if (res.status === 'pending') {
      pollTimerRef.current = window.setTimeout(() => {
        void pollOnce(stateToken);
      }, 1400);
    }
  };

  const handleConnect = async () => {
    stopPolling();
    setPhase('starting');
    setErrorMsg(null);

    const res = await bridge.callTool(APP_TOOLS.AUTH_START, { force: true });
    if (!mountedRef.current) return;

    if (!res.ok) {
      setPhase('error');
      setErrorMsg(res.error.message || 'Could not start Cleve sign-in.');
      return;
    }

    setAuthUrl(res.authUrl);
    setAuthState(res.state);
    setPhase('waiting');

    await bridge.openLink(res.authUrl);

    pollTimerRef.current = window.setTimeout(() => {
      void pollOnce(res.state);
    }, 1500);
  };

  const handleCheckNow = async () => {
    setErrorMsg(null);
    const res = await bridge.callTool(APP_TOOLS.AUTH_STATUS, {});
    if (!mountedRef.current) return;
    if (res.ok && res.authenticated) {
      await finishAuth();
      return;
    }
    if (authState) {
      void pollOnce(authState);
    }
  };

  return (
    <div className="cleve-auth-screen" style={compact ? { padding: '18px 14px' } : undefined}>
      <div className="cleve-auth-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <CleveLogo size={38} />
          <div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                color: 'var(--clay-fg)',
              }}
            >
              Cleve for Antigravity
            </div>
            <div style={{ fontSize: 12, color: 'var(--cleve-ink-muted)' }}>
              Workspace · Docs · Databases
            </div>
          </div>
        </div>

        <h1 className="cleve-auth-title">Connect your Cleve workspace</h1>
        <p className="cleve-auth-subtitle">
          Sign in with your Cleve account to browse folders, preview and edit live documents,
          manage databases, and bring Cleve context straight into Antigravity.
        </p>

        <ul className="cleve-auth-features">
          <li>
            <FileText size={15} style={{ color: 'var(--clay-fg)', marginTop: 2, flexShrink: 0 }} />
            <span>Live Cleve Markdown preview with callouts, math, toggles, wikilinks, and interactive HTML blocks</span>
          </li>
          <li>
            <Layers size={15} style={{ color: 'var(--creek-fg)', marginTop: 2, flexShrink: 0 }} />
            <span>Full Database Table, Kanban Board, and Calendar views with inline property editing</span>
          </li>
          <li>
            <MessageSquare size={15} style={{ color: 'var(--moss-fg)', marginTop: 2, flexShrink: 0 }} />
            <span>Inline comment threads plus one-click Attach to Chat for Antigravity knowledge work</span>
          </li>
        </ul>

        {(errorMsg || externalError) && (
          <div
            role="alert"
            style={{
              marginBottom: 14,
              padding: '9px 11px',
              borderRadius: 8,
              background: 'var(--berry-bg)',
              color: 'var(--berry-fg)',
              fontSize: 12.5,
              lineHeight: 1.45,
            }}
          >
            {errorMsg || externalError}
          </div>
        )}

        {phase === 'loading' ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 9,
              padding: '10px 12px',
              borderRadius: 8,
              background: 'var(--moss-bg)',
              color: 'var(--moss-fg)',
              fontSize: 12.5,
              fontWeight: 500,
            }}
          >
            <span className="cleve-spinner" aria-hidden="true" />
            <span>Signed in! Loading your Cleve workspace…</span>
          </div>
        ) : phase === 'waiting' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 9,
                padding: '10px 12px',
                borderRadius: 8,
                background: 'var(--pollen-bg)',
                color: 'var(--pollen-fg)',
                fontSize: 12.5,
                fontWeight: 500,
              }}
            >
              <span className="cleve-spinner" aria-hidden="true" />
              <span>Waiting for browser sign-in to complete…</span>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              {authUrl && (
                <button
                  type="button"
                  className="cleve-btn cleve-btn-primary"
                  style={{ flex: 1, minHeight: 34 }}
                  onClick={() => void bridge.openLink(authUrl)}
                >
                  <ExternalLink size={14} />
                  <span>Open sign-in tab again</span>
                </button>
              )}
              <button
                type="button"
                className="cleve-btn cleve-btn-outline"
                style={{ minHeight: 34 }}
                onClick={() => void handleCheckNow()}
                title="Check sign-in status"
              >
                <RefreshCw size={14} />
                <span>Check</span>
              </button>
            </div>

            <button
              type="button"
              className="cleve-btn"
              style={{ alignSelf: 'flex-start', fontSize: 12, color: 'var(--cleve-ink-muted)' }}
              onClick={() => {
                stopPolling();
                setPhase('idle');
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="cleve-btn cleve-btn-primary"
            style={{ width: '100%', minHeight: 38, fontSize: 13.5, fontWeight: 600 }}
            disabled={phase === 'starting'}
            onClick={() => void handleConnect()}
          >
            {phase === 'starting' ? (
              <>
                <span className="cleve-spinner" aria-hidden="true" />
                <span>Preparing secure OAuth sign-in…</span>
              </>
            ) : (
              <>
                <Sparkles size={15} />
                <span>Connect Cleve Account</span>
              </>
            )}
          </button>
        )}

        <div
          style={{
            marginTop: 14,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color: 'var(--cleve-ink-subtle)',
          }}
        >
          <Check size={12} style={{ color: 'var(--moss-fg)' }} />
          <span>OAuth 2.0 PKCE via Clerk · Tokens stored locally in Antigravity plugin data</span>
        </div>
      </div>
    </div>
  );
};
