import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Database,
  FileText,
  Kanban,
  Plus,
  Search,
  Table2,
} from 'lucide-react';
import type {
  CleveDatabase,
  CleveDatabaseProperty,
  CleveDatabaseRow,
  ClevePropertyValue,
} from '../../shared/protocol';
import { getPillColors, type CleveThemeMode } from '../lib/cleveTheme';

export type DatabaseViewType = 'table' | 'board' | 'calendar';

interface DatabaseViewProps {
  database: CleveDatabase;
  initialView?: DatabaseViewType;
  theme: CleveThemeMode;
  onOpenNote: (noteId: string, title?: string) => void;
  onUpdateRowProperty: (
    noteId: string,
    propName: string,
    value: ClevePropertyValue,
  ) => Promise<void>;
  onAddEntry: (title: string, initialValues?: Record<string, ClevePropertyValue>) => Promise<void>;
}

const DEFAULT_STATUS_OPTIONS = ['Idea', 'Drafting', 'Ready', 'Published'];

function formatDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const DatabaseView: React.FC<DatabaseViewProps> = ({
  database,
  initialView,
  theme,
  onOpenNote,
  onUpdateRowProperty,
  onAddEntry,
}) => {
  const [activeView, setActiveView] = useState<DatabaseViewType>(() => {
    if (initialView) return initialView;
    const first = database.views[0]?.type;
    if (first === 'board' || first === 'calendar' || first === 'table') return first;
    return 'table';
  });
  const [filterText, setFilterText] = useState('');
  const [sortCol, setSortCol] = useState<string>('__title__');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [addingEntry, setAddingEntry] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [calMonth, setCalMonth] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  // Reset activeView if initialView prop changes explicitly
  React.useEffect(() => {
    if (initialView) setActiveView(initialView);
  }, [initialView, database.folderId]);

  // Identify board groupBy property and calendar dateProperty
  const groupByProp = useMemo<CleveDatabaseProperty | null>(() => {
    const boardView = database.views.find((v) => v.type === 'board' && v.groupBy);
    if (boardView?.groupBy) {
      const found = database.properties.find((p) => p.name === boardView.groupBy);
      if (found) return found;
    }
    return (
      database.properties.find((p) => p.type === 'status') ??
      database.properties.find((p) => p.type === 'select') ??
      null
    );
  }, [database]);

  const dateProp = useMemo<CleveDatabaseProperty | null>(() => {
    const calView = database.views.find((v) => v.type === 'calendar' && v.dateProperty);
    if (calView?.dateProperty) {
      const found = database.properties.find((p) => p.name === calView.dateProperty);
      if (found) return found;
    }
    return database.properties.find((p) => p.type === 'date') ?? null;
  }, [database]);

  const filteredRows = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    const list = q
      ? database.rows.filter((row) => {
          if (row.title.toLowerCase().includes(q)) return true;
          return Object.values(row.values).some((v) => {
            if (v === null || v === undefined) return false;
            if (Array.isArray(v)) return v.some((x) => x.toLowerCase().includes(q));
            return String(v).toLowerCase().includes(q);
          });
        })
      : [...database.rows];

    list.sort((a, b) => {
      const va = sortCol === '__title__' ? a.title : a.values[sortCol];
      const vb = sortCol === '__title__' ? b.title : b.values[sortCol];
      const sa = va === null || va === undefined ? '' : Array.isArray(va) ? va.join(', ') : String(va);
      const sb = vb === null || vb === undefined ? '' : Array.isArray(vb) ? vb.join(', ') : String(vb);
      const cmp =
        typeof va === 'number' && typeof vb === 'number'
          ? va - vb
          : sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [database.rows, filterText, sortCol, sortDir]);

  const toggleSort = (col: string) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  const handleCreateEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || submitting) return;
    setSubmitting(true);
    try {
      const defaults: Record<string, ClevePropertyValue> = {};
      if (groupByProp) {
        const firstOpt =
          groupByProp.options?.[0]?.name ??
          (groupByProp.type === 'status' ? DEFAULT_STATUS_OPTIONS[0] : undefined);
        if (firstOpt) defaults[groupByProp.name] = firstOpt;
      }
      await onAddEntry(title, Object.keys(defaults).length > 0 ? defaults : undefined);
      setNewTitle('');
      setAddingEntry(false);
    } finally {
      setSubmitting(false);
    }
  };

  // Board Columns
  const boardColumns = useMemo(() => {
    const propName = groupByProp?.name ?? 'Status';
    const optionNames = new Set<string>(
      groupByProp?.options?.map((o) => o.name) ??
        (groupByProp?.type === 'status' ? DEFAULT_STATUS_OPTIONS : []),
    );
    for (const r of filteredRows) {
      const raw = r.values[propName];
      if (typeof raw === 'string' && raw.trim()) {
        optionNames.add(raw.trim());
      }
    }
    const cols: Array<{ key: string; label: string; rows: CleveDatabaseRow[] }> = [];
    for (const opt of optionNames) {
      cols.push({
        key: opt,
        label: opt,
        rows: filteredRows.filter((r) => String(r.values[propName] ?? '') === opt),
      });
    }
    const unassigned = filteredRows.filter((r) => {
      const v = r.values[propName];
      return !v || !String(v).trim();
    });
    if (unassigned.length > 0 || cols.length === 0) {
      cols.push({ key: '__none__', label: 'No ' + propName, rows: unassigned });
    }
    return { propName, options: Array.from(optionNames), cols };
  }, [filteredRows, groupByProp]);

  // Calendar Cells (6x7 grid)
  const calendarDays = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDow = new Date(year, month, 1).getDay();
    const start = new Date(year, month, 1 - firstDow);
    const todayKey = formatDateKey(new Date());

    const byDate = new Map<string, CleveDatabaseRow[]>();
    if (dateProp) {
      for (const r of filteredRows) {
        const raw = r.values[dateProp.name];
        if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw)) {
          const key = raw.slice(0, 10);
          if (!byDate.has(key)) byDate.set(key, []);
          byDate.get(key)!.push(r);
        }
      }
    }

    const cells: Array<{
      key: string;
      day: number;
      inMonth: boolean;
      isToday: boolean;
      rows: CleveDatabaseRow[];
    }> = [];
    for (let i = 0; i < 42; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = formatDateKey(d);
      cells.push({
        key,
        day: d.getDate(),
        inMonth: d.getMonth() === month,
        isToday: key === todayKey,
        rows: byDate.get(key) ?? [],
      });
    }
    return cells;
  }, [calMonth, dateProp, filteredRows]);

  return (
    <div className="cleve-db-wrap">
      <div className="cleve-db-header">
        <div>
          <h1 className="cleve-db-title">
            <Database size={19} className="cleve-db-icon" />
            <span>{database.name}</span>
            <span className="cleve-badge">{database.rows.length}</span>
          </h1>
        </div>

        <div className="cleve-db-controls">
          <div className="cleve-segmented" role="tablist" aria-label="Database views">
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'table'}
              className={activeView === 'table' ? 'active' : ''}
              onClick={() => setActiveView('table')}
            >
              <Table2 size={13} />
              <span>Table</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'board'}
              className={activeView === 'board' ? 'active' : ''}
              onClick={() => setActiveView('board')}
            >
              <Kanban size={13} />
              <span>Board</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeView === 'calendar'}
              className={activeView === 'calendar' ? 'active' : ''}
              onClick={() => setActiveView('calendar')}
            >
              <CalendarIcon size={13} />
              <span>Calendar</span>
            </button>
          </div>

          <div className="cleve-search-input-wrap" style={{ width: 185 }}>
            <Search size={12} style={{ color: 'var(--cleve-ink-subtle)' }} />
            <input
              type="text"
              placeholder="Filter rows…"
              value={filterText}
              aria-label="Filter database rows"
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>

          {database.canEdit && (
            <button
              type="button"
              className="cleve-btn cleve-btn-primary"
              onClick={() => setAddingEntry((v) => !v)}
            >
              <Plus size={13} />
              <span>New Entry</span>
            </button>
          )}
        </div>
      </div>

      {addingEntry && (
        <form
          onSubmit={(e) => void handleCreateEntry(e)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '10px 20px',
            background: 'var(--cleve-sidebar)',
            borderBottom: '1px solid var(--cleve-border)',
          }}
        >
          <input
            type="text"
            className="cleve-input"
            style={{ maxWidth: 340 }}
            placeholder="New entry title…"
            value={newTitle}
            autoFocus
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <button
            type="submit"
            className="cleve-btn cleve-btn-primary"
            disabled={submitting || !newTitle.trim()}
          >
            {submitting ? 'Creating…' : 'Create'}
          </button>
          <button
            type="button"
            className="cleve-btn"
            onClick={() => {
              setAddingEntry(false);
              setNewTitle('');
            }}
          >
            Cancel
          </button>
        </form>
      )}

      <div className="cleve-db-scroll">
        {/* ---------- TABLE VIEW ---------- */}
        {activeView === 'table' && (
          <div className="cleve-db-table-wrap">
            <table className="cleve-db-table">
              <thead>
                <tr>
                  <th onClick={() => toggleSort('__title__')}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      Title
                      {sortCol === '__title__' &&
                        (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </span>
                  </th>
                  {database.properties.map((prop) => (
                    <th
                      key={prop.name}
                      style={prop.type === 'number' ? { textAlign: 'right' } : undefined}
                      onClick={() => toggleSort(prop.name)}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        {prop.name}
                        {sortCol === prop.name &&
                          (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={database.properties.length + 1}
                      style={{ textAlign: 'center', padding: 28, color: 'var(--cleve-ink-subtle)' }}
                    >
                      No entries match this filter.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => (
                    <tr key={row.noteId}>
                      <td>
                        <button
                          type="button"
                          className="cleve-db-title-cell"
                          style={{ border: 'none', background: 'transparent', padding: 0, textAlign: 'left' }}
                          onClick={() => onOpenNote(row.noteId, row.title)}
                        >
                          <FileText size={13} style={{ color: 'var(--cleve-ink-subtle)', flexShrink: 0 }} />
                          <span>{row.title || 'Untitled'}</span>
                        </button>
                      </td>
                      {database.properties.map((prop) => (
                        <DatabaseTableCell
                          key={prop.name}
                          prop={prop}
                          value={row.values[prop.name] ?? null}
                          theme={theme}
                          canEdit={database.canEdit}
                          onChange={(nextVal) =>
                            void onUpdateRowProperty(row.noteId, prop.name, nextVal)
                          }
                        />
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* ---------- BOARD (KANBAN) VIEW ---------- */}
        {activeView === 'board' && (
          <div className="cleve-board-grid">
            {boardColumns.cols.map((col) => {
              const tone = getPillColors(col.label, theme);
              return (
                <div key={col.key} className="cleve-board-col">
                  <div className="cleve-board-col-header">
                    <span className="cleve-pill" style={{ background: tone.bg, color: tone.fg }}>
                      <span className="cleve-pill-dot" style={{ background: tone.dot }} />
                      <span>{col.label}</span>
                    </span>
                    <span className="cleve-badge">{col.rows.length}</span>
                  </div>

                  {col.rows.map((row) => (
                    <div
                      key={row.noteId}
                      className="cleve-board-card"
                      onClick={() => onOpenNote(row.noteId, row.title)}
                    >
                      <div className="cleve-board-card-title">{row.title || 'Untitled'}</div>
                      <div className="cleve-board-card-meta">
                        {database.properties
                          .filter((p) => p.name !== boardColumns.propName)
                          .slice(0, 3)
                          .map((p) => {
                            const val = row.values[p.name];
                            if (val === null || val === undefined || val === '' || val === false) {
                              return null;
                            }
                            if (p.type === 'select' || p.type === 'status') {
                              const c = getPillColors(String(val), theme);
                              return (
                                <span
                                  key={p.name}
                                  className="cleve-pill"
                                  style={{ background: c.bg, color: c.fg, fontSize: 11, padding: '1px 7px' }}
                                >
                                  {String(val)}
                                </span>
                              );
                            }
                            if (Array.isArray(val)) {
                              return val.slice(0, 2).map((tag) => {
                                const c = getPillColors(tag, theme);
                                return (
                                  <span
                                    key={`${p.name}-${tag}`}
                                    className="cleve-pill"
                                    style={{ background: c.bg, color: c.fg, fontSize: 11, padding: '1px 7px' }}
                                  >
                                    {tag}
                                  </span>
                                );
                              });
                            }
                            return (
                              <span key={p.name} className="cleve-badge" style={{ fontSize: 11 }}>
                                {p.name}: {String(val)}
                              </span>
                            );
                          })}
                      </div>

                      {database.canEdit && groupByProp && boardColumns.options.length > 0 && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          style={{ paddingTop: 4, borderTop: '1px solid var(--cleve-border)' }}
                        >
                          <select
                            className="cleve-prop-inline-select"
                            style={{ width: '100%', fontSize: 11.5, height: 24 }}
                            aria-label={`Change ${boardColumns.propName} for ${row.title}`}
                            value={String(row.values[boardColumns.propName] ?? '')}
                            onChange={(e) =>
                              void onUpdateRowProperty(
                                row.noteId,
                                boardColumns.propName,
                                e.target.value || null,
                              )
                            }
                          >
                            <option value="">No {boardColumns.propName}</option>
                            {boardColumns.options.map((opt) => (
                              <option key={opt} value={opt}>
                                Move to: {opt}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  ))}

                  {col.rows.length === 0 && (
                    <div
                      style={{
                        padding: '14px 8px',
                        textAlign: 'center',
                        fontSize: 12,
                        color: 'var(--cleve-ink-subtle)',
                      }}
                    >
                      No items
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* ---------- CALENDAR VIEW ---------- */}
        {activeView === 'calendar' && (
          <div>
            <div className="cleve-cal-nav">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <strong style={{ fontSize: 15 }}>
                  {calMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
                </strong>
                {dateProp ? (
                  <span className="cleve-badge cleve-badge-creek">By {dateProp.name}</span>
                ) : (
                  <span className="cleve-badge">No date property configured</span>
                )}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <button
                  type="button"
                  className="cleve-btn cleve-btn-outline cleve-btn-icon"
                  aria-label="Previous month"
                  onClick={() =>
                    setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() - 1, 1))
                  }
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="cleve-btn cleve-btn-outline"
                  onClick={() => {
                    const now = new Date();
                    setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                  }}
                >
                  Today
                </button>
                <button
                  type="button"
                  className="cleve-btn cleve-btn-outline cleve-btn-icon"
                  aria-label="Next month"
                  onClick={() =>
                    setCalMonth((d) => new Date(d.getFullYear(), d.getMonth() + 1, 1))
                  }
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>

            <div className="cleve-cal-grid">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((dow) => (
                <div key={dow} className="cleve-cal-dow">
                  {dow}
                </div>
              ))}
              {calendarDays.map((cell) => (
                <div
                  key={cell.key}
                  className={`cleve-cal-cell${cell.inMonth ? '' : ' other-month'}`}
                >
                  <span className={`cleve-cal-day${cell.isToday ? ' today' : ''}`}>
                    {cell.day}
                  </span>
                  {cell.rows.map((r) => (
                    <button
                      key={r.noteId}
                      type="button"
                      className="cleve-cal-event"
                      title={r.title}
                      onClick={() => onOpenNote(r.noteId, r.title)}
                    >
                      {r.title || 'Untitled'}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const DatabaseTableCell: React.FC<{
  prop: CleveDatabaseProperty;
  value: ClevePropertyValue;
  theme: CleveThemeMode;
  canEdit: boolean;
  onChange: (next: ClevePropertyValue) => void;
}> = ({ prop, value, theme, canEdit, onChange }) => {
  const [editing, setEditing] = useState(false);

  if (prop.type === 'checkbox') {
    return (
      <td>
        <input
          type="checkbox"
          checked={Boolean(value)}
          disabled={!canEdit}
          aria-label={prop.name}
          style={{ accentColor: 'var(--clay-solid)', width: 15, height: 15 }}
          onChange={(e) => onChange(e.target.checked)}
        />
      </td>
    );
  }

  if (prop.type === 'status' || prop.type === 'select') {
    const strVal = typeof value === 'string' ? value : '';
    const opts = Array.from(
      new Set([
        ...(prop.options?.map((o) => o.name) ??
          (prop.type === 'status' ? DEFAULT_STATUS_OPTIONS : [])),
        ...(strVal ? [strVal] : []),
      ]),
    );

    if (editing && canEdit) {
      return (
        <td>
          <select
            className="cleve-prop-inline-select"
            autoFocus
            value={strVal}
            onBlur={() => setEditing(false)}
            onChange={(e) => {
              setEditing(false);
              onChange(e.target.value || null);
            }}
          >
            <option value="">Empty</option>
            {opts.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </td>
      );
    }

    if (!strVal) {
      return (
        <td>
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 22, padding: '1px 6px', fontSize: 11.5, color: 'var(--cleve-ink-subtle)' }}
            disabled={!canEdit}
            onClick={() => setEditing(true)}
          >
            —
          </button>
        </td>
      );
    }

    const c = getPillColors(strVal, theme);
    return (
      <td>
        <button
          type="button"
          className="cleve-pill"
          disabled={!canEdit}
          style={{
            background: c.bg,
            color: c.fg,
            border: 'none',
            cursor: canEdit ? 'pointer' : 'default',
          }}
          onClick={() => setEditing(true)}
        >
          <span className="cleve-pill-dot" style={{ background: c.dot }} />
          <span>{strVal}</span>
        </button>
      </td>
    );
  }

  if (prop.type === 'multiSelect') {
    const tags = Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : [];
    return (
      <td>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {tags.length === 0 ? (
            <span style={{ color: 'var(--cleve-ink-subtle)' }}>—</span>
          ) : (
            tags.map((t) => {
              const c = getPillColors(t, theme);
              return (
                <span key={t} className="cleve-pill" style={{ background: c.bg, color: c.fg }}>
                  {t}
                </span>
              );
            })
          )}
        </div>
      </td>
    );
  }

  if (prop.type === 'number') {
    return (
      <td className="cleve-num-cell">
        {value === null || value === undefined || value === '' ? '—' : String(value)}
      </td>
    );
  }

  if (prop.type === 'date') {
    return (
      <td style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        {typeof value === 'string' && value ? value.slice(0, 10) : '—'}
      </td>
    );
  }

  return (
    <td style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {value === null || value === undefined || value === '' ? (
        <span style={{ color: 'var(--cleve-ink-subtle)' }}>—</span>
      ) : (
        String(value)
      )}
    </td>
  );
};
