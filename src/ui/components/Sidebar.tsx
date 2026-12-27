import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Link2,
  LogOut,
  PanelLeftClose,
  Pin,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  CleveChatLink,
  CleveFolder,
  CleveNoteSummary,
  CleveOrg,
} from '../../shared/protocol';
import { CleveLogo } from './CleveLogo';

interface SidebarProps {
  compact: boolean;
  isOpen: boolean;
  collapsed: boolean;
  onClose: () => void;
  onCollapseDesktop: () => void;
  organizations: CleveOrg[];
  selectedOrgId: string | null;
  onSwitchOrg: (orgId: string) => void;
  folders: CleveFolder[];
  folderNotesMap: Record<string, CleveNoteSummary[]>;
  loadingFolders: Record<string, boolean>;
  onExpandFolder: (folderId: string) => void;
  recentNotes: CleveNoteSummary[];
  chatLinks?: CleveChatLink[];
  activeTarget: { kind: 'note'; id: string } | { kind: 'database'; id: string } | null;
  onSelectNote: (noteId: string, title?: string, folderId?: string | null) => void;
  onSelectDatabase: (folderId: string, name?: string) => void;
  onSelectChatFolder?: (folderId: string, name?: string) => void;
  onPrefetchNote?: (noteId: string) => void;
  onPrefetchDatabase?: (folderId: string) => void;
  onCreateNote: (folderId?: string) => void;
  onCreateFolder: (name: string) => Promise<void>;
  searchQuery: string;
  searchType: 'keyword' | 'semantic';
  searchResults: CleveNoteSummary[] | null;
  searching: boolean;
  onSearchChange: (query: string) => void;
  onSearchTypeToggle: () => void;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  onSignOut: () => void;
}

interface FolderTreeNode {
  folder: CleveFolder;
  children: FolderTreeNode[];
}

function buildFolderTree(folders: CleveFolder[]): FolderTreeNode[] {
  const byId = new Map<string, FolderTreeNode>();
  for (const f of folders) {
    byId.set(f._id, { folder: f, children: [] });
  }
  const roots: FolderTreeNode[] = [];
  for (const node of byId.values()) {
    const pid = node.folder.parentId;
    if (pid && byId.has(pid)) {
      byId.get(pid)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortNodes = (arr: FolderTreeNode[]) => {
    arr.sort((a, b) => {
      if (Boolean(a.folder.isDatabase) !== Boolean(b.folder.isDatabase)) {
        return a.folder.isDatabase ? -1 : 1;
      }
      return a.folder.name.localeCompare(b.folder.name);
    });
    arr.forEach((n) => sortNodes(n.children));
  };
  sortNodes(roots);
  return roots;
}

export const Sidebar: React.FC<SidebarProps> = ({
  compact,
  isOpen,
  collapsed,
  onClose,
  onCollapseDesktop,
  organizations,
  selectedOrgId,
  onSwitchOrg,
  folders,
  folderNotesMap,
  loadingFolders,
  onExpandFolder,
  recentNotes,
  chatLinks = [],
  activeTarget,
  onSelectNote,
  onSelectDatabase,
  onSelectChatFolder,
  onPrefetchNote,
  onPrefetchDatabase,
  onCreateNote,
  onCreateFolder,
  searchQuery,
  searchType,
  searchResults,
  searching,
  onSearchChange,
  onSearchTypeToggle,
  onSearchSubmit,
  onClearSearch,
  onSignOut,
}) => {
  const [orgMenuOpen, setOrgMenuOpen] = useState(false);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [submittingFolder, setSubmittingFolder] = useState(false);

  const selectedOrg = useMemo(
    () => organizations.find((o) => o.orgId === selectedOrgId) ?? organizations[0] ?? null,
    [organizations, selectedOrgId],
  );

  const tree = useMemo(() => buildFolderTree(folders), [folders]);

  if (compact && !isOpen) return null;

  const toggleExpand = (folder: CleveFolder) => {
    const next = !expandedIds[folder._id];
    setExpandedIds((prev) => ({ ...prev, [folder._id]: next }));
    if (next && !folderNotesMap[folder._id]) {
      onExpandFolder(folder._id);
    }
  };

  const handleFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed || submittingFolder) return;
    setSubmittingFolder(true);
    try {
      await onCreateFolder(trimmed);
      setNewFolderName('');
      setCreatingFolder(false);
    } finally {
      setSubmittingFolder(false);
    }
  };

  const renderFolderNode = (node: FolderTreeNode, depth: number) => {
    const { folder, children } = node;
    const isDb = Boolean(folder.isDatabase);
    const isExpanded = Boolean(expandedIds[folder._id]);
    const isActiveDb = activeTarget?.kind === 'database' && activeTarget.id === folder._id;
    const notesInFolder = folderNotesMap[folder._id] ?? [];
    const isLoading = Boolean(loadingFolders[folder._id]);

    return (
      <div key={folder._id}>
        <div
          className={`cleve-tree-row${isActiveDb ? ' active' : ''}`}
          style={{ paddingLeft: 7 + depth * 14 }}
          role="button"
          tabIndex={0}
          onMouseEnter={() => {
            if (isDb) onPrefetchDatabase?.(folder._id);
          }}
          onClick={() => {
            if (isDb) {
              onSelectDatabase(folder._id, folder.name);
              if (compact) onClose();
            } else {
              toggleExpand(folder);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              if (isDb) {
                onSelectDatabase(folder._id, folder.name);
                if (compact) onClose();
              } else {
                toggleExpand(folder);
              }
            }
          }}
        >
          <span
            className="cleve-tree-chevron"
            role="button"
            tabIndex={-1}
            aria-label={isExpanded ? 'Collapse folder' : 'Expand folder'}
            onClick={(e) => {
              e.stopPropagation();
              toggleExpand(folder);
            }}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </span>

          {isDb ? (
            <Database size={14} className="cleve-db-icon" />
          ) : isExpanded ? (
            <FolderOpen size={14} className="cleve-folder-icon" />
          ) : (
            <Folder size={14} className="cleve-folder-icon" />
          )}

          <span className="cleve-tree-label">{folder.name}</span>

          {isDb && (
            <span className="cleve-badge cleve-badge-clay" style={{ fontSize: 10, padding: '1px 5px' }}>
              DB
            </span>
          )}
        </div>

        {isExpanded && (
          <div>
            {children.map((child) => renderFolderNode(child, depth + 1))}
            {isLoading && (
              <div
                style={{
                  paddingLeft: 32 + depth * 14,
                  paddingTop: 4,
                  paddingBottom: 4,
                  fontSize: 11.5,
                  color: 'var(--cleve-ink-subtle)',
                }}
              >
                Loading docs…
              </div>
            )}
            {!isLoading &&
              notesInFolder.map((note) => {
                const isActive = activeTarget?.kind === 'note' && activeTarget.id === note._id;
                return (
                  <button
                    key={note._id}
                    type="button"
                    className={`cleve-tree-row${isActive ? ' active' : ''}`}
                    style={{ paddingLeft: 26 + depth * 14 }}
                    onMouseEnter={() => onPrefetchNote?.(note._id)}
                    onClick={() => {
                      onSelectNote(note._id, note.title, folder._id);
                      if (compact) onClose();
                    }}
                  >
                    <FileText size={13} className="cleve-note-icon" />
                    <span className="cleve-tree-label">{note.title || 'Untitled'}</span>
                    {note.isPinned && <Pin size={11} className="cleve-pin-dot" />}
                  </button>
                );
              })}
            {!isLoading && notesInFolder.length === 0 && children.length === 0 && (
              <div
                style={{
                  paddingLeft: 32 + depth * 14,
                  paddingTop: 3,
                  paddingBottom: 5,
                  fontSize: 11.5,
                  color: 'var(--cleve-ink-subtle)',
                }}
              >
                Empty
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {compact && <div className="cleve-backdrop" onClick={onClose} aria-hidden="true" />}
      <aside
        className={`cleve-sidebar${compact ? ' drawer' : collapsed ? ' collapsed' : ''}`}
        aria-label="Cleve workspace navigation"
        aria-hidden={!compact && collapsed}
      >
        <div className="cleve-sidebar-inner">
        {/* Workspace / Organization Switcher */}
        <div className="cleve-sidebar-header" style={{ position: 'relative' }}>
          <button
            type="button"
            className="cleve-org-btn"
            aria-expanded={orgMenuOpen}
            onClick={() => setOrgMenuOpen((v) => !v)}
          >
            <CleveLogo size={22} />
            <span className="cleve-org-name">{selectedOrg?.name || 'Cleve Workspace'}</span>
            {organizations.length > 1 && (
              <ChevronDown size={13} style={{ color: 'var(--cleve-ink-subtle)', flexShrink: 0 }} />
            )}
          </button>

          {compact ? (
            <button
              type="button"
              className="cleve-btn cleve-btn-icon"
              aria-label="Close sidebar"
              onClick={onClose}
            >
              <X size={15} />
            </button>
          ) : (
            <button
              type="button"
              className="cleve-btn cleve-btn-icon"
              title="Collapse documents sidebar (⌘\)"
              aria-label="Collapse documents sidebar"
              onClick={onCollapseDesktop}
            >
              <PanelLeftClose size={15} />
            </button>
          )}

          {orgMenuOpen && organizations.length > 0 && (
            <div className="cleve-popover" style={{ top: 44, left: 10, right: 10 }}>
              <div
                style={{
                  padding: '4px 8px 6px',
                  fontSize: 11,
                  fontWeight: 600,
                  color: 'var(--cleve-ink-subtle)',
                  textTransform: 'uppercase',
                }}
              >
                Workspaces
              </div>
              {organizations.map((org) => (
                <button
                  key={org.orgId}
                  type="button"
                  className={`cleve-popover-item${org.orgId === selectedOrg?.orgId ? ' active' : ''}`}
                  onClick={() => {
                    setOrgMenuOpen(false);
                    if (org.orgId !== selectedOrg?.orgId) {
                      onSwitchOrg(org.orgId);
                    }
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {org.name}
                  </span>
                  {org.role && (
                    <span className="cleve-badge" style={{ fontSize: 10 }}>
                      {org.role}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Search Input with Keyword / Semantic Toggle */}
        <div className="cleve-search-box">
          <form
            className="cleve-search-input-wrap"
            onSubmit={(e) => {
              e.preventDefault();
              onSearchSubmit();
            }}
          >
            <Search size={13} style={{ color: 'var(--cleve-ink-subtle)', flexShrink: 0 }} />
            <input
              type="text"
              value={searchQuery}
              placeholder={searchType === 'semantic' ? 'Semantic search…' : 'Search docs…'}
              aria-label="Search Cleve documents"
              onChange={(e) => onSearchChange(e.target.value)}
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 2,
                  color: 'var(--cleve-ink-subtle)',
                  display: 'inline-flex',
                }}
                onClick={onClearSearch}
              >
                <X size={12} />
              </button>
            )}
            <button
              type="button"
              className={`cleve-search-mode-btn${searchType === 'semantic' ? ' semantic' : ''}`}
              title={
                searchType === 'semantic'
                  ? 'Semantic AI search (click to switch to keyword)'
                  : 'Keyword search (click to switch to semantic)'
              }
              onClick={onSearchTypeToggle}
            >
              {searchType === 'semantic' ? (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <Sparkles size={10} />
                  AI
                </span>
              ) : (
                'Key'
              )}
            </button>
          </form>
        </div>

        {/* Quick Actions: New Note & New Folder */}
        <div className="cleve-quick-actions">
          <button
            type="button"
            className="cleve-btn"
            onClick={() => {
              onCreateNote();
              if (compact) onClose();
            }}
          >
            <FilePlus size={13} style={{ color: 'var(--clay-fg)' }} />
            <span>New Note</span>
          </button>
          <button
            type="button"
            className="cleve-btn"
            onClick={() => setCreatingFolder((v) => !v)}
          >
            <FolderPlus size={13} />
            <span>Folder</span>
          </button>
        </div>

        {creatingFolder && (
          <form
            onSubmit={(e) => void handleFolderSubmit(e)}
            style={{ padding: '0 10px 8px', display: 'flex', gap: 5 }}
          >
            <input
              type="text"
              className="cleve-input"
              style={{ minHeight: 28, fontSize: 12.5 }}
              placeholder="Folder name…"
              value={newFolderName}
              autoFocus
              onChange={(e) => setNewFolderName(e.target.value)}
            />
            <button
              type="submit"
              className="cleve-btn cleve-btn-primary"
              style={{ minHeight: 28, padding: '0 9px' }}
              disabled={submittingFolder || !newFolderName.trim()}
            >
              Add
            </button>
          </form>
        )}

        {/* Scrollable Navigation Tree */}
        <div className="cleve-sidebar-scroll">
          {searchResults !== null ? (
            <div>
              <div className="cleve-section-label">
                <span>
                  {searching ? 'Searching…' : `Results (${searchResults.length})`}
                </span>
                <button
                  type="button"
                  style={{
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--clay-fg)',
                    fontSize: 11,
                    fontWeight: 550,
                    padding: 0,
                  }}
                  onClick={onClearSearch}
                >
                  Clear
                </button>
              </div>
              {searchResults.length === 0 && !searching && (
                <div style={{ padding: '10px 8px', fontSize: 12, color: 'var(--cleve-ink-subtle)' }}>
                  No matching documents found.
                </div>
              )}
              {searchResults.map((note) => {
                const isActive = activeTarget?.kind === 'note' && activeTarget.id === note._id;
                return (
                  <button
                    key={note._id}
                    type="button"
                    className={`cleve-tree-row${isActive ? ' active' : ''}`}
                    onMouseEnter={() => onPrefetchNote?.(note._id)}
                    onClick={() => {
                      onSelectNote(note._id, note.title, note.folderId);
                      if (compact) onClose();
                    }}
                  >
                    <FileText size={13} className="cleve-note-icon" />
                    <span className="cleve-tree-label">{note.title || 'Untitled'}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <>
              {/* Cleve Links Mentioned in This Conversation */}
              {chatLinks.length > 0 && (
                <div style={{ marginBottom: 8 }}>
                  <div className="cleve-section-label">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--clay-fg)' }}>
                      <Link2 size={11} />
                      In This Chat
                    </span>
                    <span style={{ fontVariantNumeric: 'tabular-nums' }}>{chatLinks.length}</span>
                  </div>
                  {chatLinks.map((link) => {
                    const folderMatch =
                      link.kind === 'folder'
                        ? folders.find((f) => f._id === link.id)
                        : undefined;
                    const noteMatch =
                      link.kind === 'note'
                        ? recentNotes.find((n) => n._id === link.id)
                        : undefined;
                    const label =
                      link.title ||
                      folderMatch?.name ||
                      noteMatch?.title ||
                      (link.kind === 'folder' ? `Folder ${link.id.slice(0, 8)}` : `Doc ${link.id.slice(0, 8)}`);
                    const isDb = Boolean(folderMatch?.isDatabase);
                    const isActive =
                      (link.kind === 'note' &&
                        activeTarget?.kind === 'note' &&
                        activeTarget.id === link.id) ||
                      (link.kind === 'folder' &&
                        activeTarget?.kind === 'database' &&
                        activeTarget.id === link.id);
                    return (
                      <button
                        key={`${link.kind}:${link.id}`}
                        type="button"
                        className={`cleve-tree-row${isActive ? ' active' : ''}`}
                        title={link.url}
                        onMouseEnter={() => {
                          if (link.kind === 'note') onPrefetchNote?.(link.id);
                          else if (isDb) onPrefetchDatabase?.(link.id);
                        }}
                        onClick={() => {
                          if (link.kind === 'note') {
                            onSelectNote(link.id, label);
                          } else if (isDb) {
                            onSelectDatabase(link.id, label);
                          } else if (onSelectChatFolder) {
                            onSelectChatFolder(link.id, label);
                          } else {
                            onExpandFolder(link.id);
                          }
                          if (compact) onClose();
                        }}
                      >
                        {link.kind === 'folder' ? (
                          isDb ? (
                            <Database size={13} className="cleve-db-icon" />
                          ) : (
                            <Folder size={13} className="cleve-folder-icon" />
                          )
                        ) : (
                          <FileText size={13} className="cleve-note-icon" />
                        )}
                        <span className="cleve-tree-label">{label}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Recent Notes */}
              <div className="cleve-section-label">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Clock size={11} />
                  Recent
                </span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{recentNotes.length}</span>
              </div>
              {recentNotes.slice(0, 8).map((note) => {
                const isActive = activeTarget?.kind === 'note' && activeTarget.id === note._id;
                return (
                  <button
                    key={note._id}
                    type="button"
                    className={`cleve-tree-row${isActive ? ' active' : ''}`}
                    onMouseEnter={() => onPrefetchNote?.(note._id)}
                    onClick={() => {
                      onSelectNote(note._id, note.title, note.folderId);
                      if (compact) onClose();
                    }}
                  >
                    <FileText size={13} className="cleve-note-icon" />
                    <span className="cleve-tree-label">{note.title || 'Untitled'}</span>
                    {note.isPinned && <Pin size={11} className="cleve-pin-dot" />}
                  </button>
                );
              })}

              {/* Folders & Databases Tree */}
              <div className="cleve-section-label" style={{ marginTop: 6 }}>
                <span>Folders & Databases</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{folders.length}</span>
              </div>
              {tree.length === 0 ? (
                <div style={{ padding: '6px 8px', fontSize: 12, color: 'var(--cleve-ink-subtle)' }}>
                  No folders yet.
                </div>
              ) : (
                tree.map((node) => renderFolderNode(node, 0))
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="cleve-sidebar-footer">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Cleve Connected
          </span>
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 24, padding: '2px 6px', fontSize: 11.5 }}
            title="Sign out of Cleve"
            onClick={onSignOut}
          >
            <LogOut size={12} />
            <span>Sign out</span>
          </button>
        </div>
        </div>
      </aside>
    </>
  );
};
