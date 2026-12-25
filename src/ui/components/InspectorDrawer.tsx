import React, { useMemo, useState } from 'react';
import { CheckCircle2, ListTree, MessageSquare, Send, X } from 'lucide-react';
import type { CleveCommentThread } from '../../shared/protocol';
import type { HeadingItem } from '../lib/cleveMarkdown';

interface InspectorDrawerProps {
  compact: boolean;
  isOpen: boolean;
  tab: 'outline' | 'comments';
  onTabChange: (tab: 'outline' | 'comments') => void;
  onClose: () => void;
  headings: HeadingItem[];
  activeHeadingId: string | null;
  onJumpToHeading: (id: string) => void;
  threads: CleveCommentThread[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  pendingQuote: string | null;
  onClearPendingQuote: () => void;
  onAddComment: (quote: string, body: string) => Promise<void>;
  onReplyComment: (threadId: string, body: string) => Promise<void>;
  onResolveComment: (threadId: string) => Promise<void>;
}

function formatShortTime(ts?: number | string): string {
  if (!ts) return '';
  const d = typeof ts === 'number' ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const InspectorDrawer: React.FC<InspectorDrawerProps> = ({
  compact,
  isOpen,
  tab,
  onTabChange,
  onClose,
  headings,
  activeHeadingId,
  onJumpToHeading,
  threads,
  activeThreadId,
  onSelectThread,
  pendingQuote,
  onClearPendingQuote,
  onAddComment,
  onReplyComment,
  onResolveComment,
}) => {
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [newQuote, setNewQuote] = useState('');
  const [newBody, setNewBody] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  React.useEffect(() => {
    if (pendingQuote) {
      setNewQuote(pendingQuote);
    }
  }, [pendingQuote]);

  const openCount = useMemo(
    () => threads.filter((t) => t.status === 'open').length,
    [threads],
  );
  const resolvedCount = useMemo(
    () => threads.filter((t) => t.status === 'resolved').length,
    [threads],
  );
  const visibleThreads = useMemo(
    () => threads.filter((t) => t.status === filter),
    [threads, filter],
  );

  if (!isOpen) return null;

  const handleSubmitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = newQuote.trim();
    const b = newBody.trim();
    if (!q || !b) return;
    setBusyId('__new__');
    try {
      await onAddComment(q, b);
      setNewQuote('');
      setNewBody('');
      onClearPendingQuote();
    } finally {
      setBusyId(null);
    }
  };

  const handleReply = async (threadId: string) => {
    const body = (replyDrafts[threadId] ?? '').trim();
    if (!body) return;
    setBusyId(threadId);
    try {
      await onReplyComment(threadId, body);
      setReplyDrafts((prev) => ({ ...prev, [threadId]: '' }));
    } finally {
      setBusyId(null);
    }
  };

  const handleResolve = async (threadId: string) => {
    setBusyId(threadId);
    try {
      await onResolveComment(threadId);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      {compact && <div className="cleve-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside
        className={`cleve-inspector${compact ? ' drawer' : ''}`}
        aria-label="Document inspector"
      >
        <div className="cleve-inspector-header">
          <div className="cleve-segmented" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'outline'}
              className={tab === 'outline' ? 'active' : ''}
              onClick={() => onTabChange('outline')}
            >
              <ListTree size={12} />
              <span>Outline</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'comments'}
              className={tab === 'comments' ? 'active' : ''}
              onClick={() => onTabChange('comments')}
            >
              <MessageSquare size={12} />
              <span>Comments</span>
              {openCount > 0 && (
                <span className="cleve-badge cleve-badge-clay" style={{ padding: '0 5px', fontSize: 10 }}>
                  {openCount}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            className="cleve-btn cleve-btn-icon"
            aria-label="Close inspector"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="cleve-inspector-body">
          {tab === 'outline' ? (
            headings.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--cleve-ink-subtle)', padding: '8px 4px' }}>
                Add headings (H1–H4) to navigate sections here.
              </div>
            ) : (
              <nav aria-label="Document outline">
                {headings.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    className={`cleve-outline-item${activeHeadingId === h.id ? ' active' : ''}`}
                    style={{ paddingLeft: 8 + Math.max(0, h.level - 1) * 12 }}
                    onClick={() => {
                      onJumpToHeading(h.id);
                      if (compact) onClose();
                    }}
                  >
                    {h.text}
                  </button>
                ))}
              </nav>
            )
          ) : (
            <div>
              {/* Filter Open / Resolved */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <div className="cleve-segmented">
                  <button
                    type="button"
                    className={filter === 'open' ? 'active' : ''}
                    onClick={() => setFilter('open')}
                  >
                    Open ({openCount})
                  </button>
                  <button
                    type="button"
                    className={filter === 'resolved' ? 'active' : ''}
                    onClick={() => setFilter('resolved')}
                  >
                    Resolved ({resolvedCount})
                  </button>
                </div>
              </div>

              {/* New Comment Composer */}
              <form
                onSubmit={(e) => void handleSubmitNew(e)}
                className="cleve-comment-card"
                style={{ marginBottom: 14 }}
              >
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: 'var(--cleve-ink-muted)',
                    marginBottom: 6,
                  }}
                >
                  New Comment
                </div>
                <input
                  type="text"
                  className="cleve-input"
                  style={{ marginBottom: 6, fontSize: 12 }}
                  placeholder="Exact text quote from doc (or select text in preview)…"
                  value={newQuote}
                  aria-label="Quoted document text"
                  onChange={(e) => setNewQuote(e.target.value)}
                />
                <textarea
                  className="cleve-input"
                  style={{ minHeight: 56, resize: 'vertical', marginBottom: 7, fontSize: 12.5 }}
                  placeholder="Write a comment…"
                  value={newBody}
                  aria-label="Comment body"
                  onChange={(e) => setNewBody(e.target.value)}
                />
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                  {(newQuote || newBody) && (
                    <button
                      type="button"
                      className="cleve-btn"
                      style={{ minHeight: 26, fontSize: 12 }}
                      onClick={() => {
                        setNewQuote('');
                        setNewBody('');
                        onClearPendingQuote();
                      }}
                    >
                      Clear
                    </button>
                  )}
                  <button
                    type="submit"
                    className="cleve-btn cleve-btn-primary"
                    style={{ minHeight: 26, fontSize: 12 }}
                    disabled={busyId === '__new__' || !newQuote.trim() || !newBody.trim()}
                  >
                    <Send size={11} />
                    <span>{busyId === '__new__' ? 'Posting…' : 'Comment'}</span>
                  </button>
                </div>
              </form>

              {/* Thread Cards */}
              {visibleThreads.length === 0 ? (
                <div style={{ fontSize: 12.5, color: 'var(--cleve-ink-subtle)', padding: '6px 2px' }}>
                  No {filter} comments yet. Select text in the document preview to start a thread.
                </div>
              ) : (
                visibleThreads.map((thread) => {
                  const isActive = activeThreadId === thread.threadId;
                  const isBusy = busyId === thread.threadId;
                  const replyList = thread.replies ?? [];
                  const includeRoot =
                    Boolean(thread.body) &&
                    (replyList.length === 0 ||
                      replyList[0]?.body?.trim() !== thread.body?.trim());
                  const messages = [
                    ...(includeRoot
                      ? [
                          {
                            id: 'root',
                            body: thread.body!,
                            authorName: thread.authorName,
                            createdAt: thread.createdAt,
                          },
                        ]
                      : []),
                    ...replyList,
                  ];

                  return (
                    <div
                      key={thread.threadId}
                      className={`cleve-comment-card${isActive ? ' active' : ''}`}
                      onClick={() => onSelectThread(thread.threadId)}
                    >
                      {thread.quote && (
                        <div className="cleve-comment-quote">“{thread.quote}”</div>
                      )}

                      {messages.map((msg, idx) => (
                        <div key={msg.id ?? idx} className="cleve-comment-msg">
                          <div>
                            <span className="cleve-comment-author">
                              {msg.authorName || 'Comment'}
                            </span>
                            <span className="cleve-comment-time">
                              {formatShortTime(msg.createdAt)}
                            </span>
                          </div>
                          <div style={{ color: 'var(--cleve-ink-2)', marginTop: 2 }}>{msg.body}</div>
                        </div>
                      ))}

                      {thread.status === 'open' && (
                        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <div style={{ display: 'flex', gap: 5 }}>
                            <input
                              type="text"
                              className="cleve-input"
                              style={{ minHeight: 27, fontSize: 12 }}
                              placeholder="Reply…"
                              value={replyDrafts[thread.threadId] ?? ''}
                              onChange={(e) =>
                                setReplyDrafts((prev) => ({
                                  ...prev,
                                  [thread.threadId]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  void handleReply(thread.threadId);
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="cleve-btn cleve-btn-outline"
                              style={{ minHeight: 27, padding: '0 8px' }}
                              disabled={isBusy || !(replyDrafts[thread.threadId] ?? '').trim()}
                              onClick={() => void handleReply(thread.threadId)}
                              aria-label="Send reply"
                            >
                              <Send size={12} />
                            </button>
                          </div>

                          <button
                            type="button"
                            className="cleve-btn"
                            style={{
                              alignSelf: 'flex-start',
                              minHeight: 24,
                              padding: '2px 7px',
                              fontSize: 11.5,
                              color: 'var(--moss-fg)',
                            }}
                            disabled={isBusy}
                            onClick={() => void handleResolve(thread.threadId)}
                          >
                            <CheckCircle2 size={12} />
                            <span>Resolve thread</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
};
