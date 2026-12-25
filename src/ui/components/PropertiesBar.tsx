import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckSquare,
  Hash,
  Link as LinkIcon,
  List,
  Tag,
  Type,
  User,
} from 'lucide-react';
import type {
  CleveDatabaseProperty,
  ClevePropertyValue,
} from '../../shared/protocol';
import { getPillColors, type CleveThemeMode } from '../lib/cleveTheme';

interface PropertiesBarProps {
  properties: Record<string, ClevePropertyValue>;
  schema?: CleveDatabaseProperty[];
  theme: CleveThemeMode;
  canEdit?: boolean;
  onUpdateProperty?: (name: string, value: ClevePropertyValue) => Promise<void>;
  onOpenLink?: (url: string) => void;
}

const DEFAULT_STATUS_OPTIONS = ['Idea', 'Drafting', 'Ready', 'Published'];

function inferType(name: string, val: ClevePropertyValue): string {
  const lower = name.toLowerCase();
  if (typeof val === 'boolean') return 'checkbox';
  if (Array.isArray(val)) return 'multiSelect';
  if (typeof val === 'number') return 'number';
  if (lower.includes('status') || lower.includes('stage') || lower.includes('state')) return 'status';
  if (lower.includes('date') || lower.includes('deadline') || lower.includes('due')) return 'date';
  if (lower.includes('url') || lower.includes('link')) return 'url';
  if (lower.includes('owner') || lower.includes('assignee') || lower.includes('person')) return 'person';
  if (lower.includes('tag') || lower.includes('category') || lower.includes('priority')) return 'select';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) return 'date';
  if (typeof val === 'string' && /^https?:\/\//i.test(val)) return 'url';
  return 'text';
}

function propIcon(type: string) {
  switch (type) {
    case 'status':
    case 'select':
      return <Tag size={12} />;
    case 'multiSelect':
      return <List size={12} />;
    case 'date':
      return <Calendar size={12} />;
    case 'number':
      return <Hash size={12} />;
    case 'checkbox':
      return <CheckSquare size={12} />;
    case 'url':
      return <LinkIcon size={12} />;
    case 'person':
      return <User size={12} />;
    default:
      return <Type size={12} />;
  }
}

export const PropertiesBar: React.FC<PropertiesBarProps> = ({
  properties,
  schema,
  theme,
  canEdit = true,
  onUpdateProperty,
  onOpenLink,
}) => {
  const [savingProp, setSavingProp] = useState<string | null>(null);

  const items = useMemo(() => {
    const map = new Map<string, CleveDatabaseProperty>();
    for (const def of schema ?? []) {
      map.set(def.name, def);
    }
    const keys = new Set<string>([
      ...(schema ?? []).map((d) => d.name),
      ...Object.keys(properties),
    ]);

    return Array.from(keys).map((name) => {
      const val = properties[name] ?? null;
      const def = map.get(name);
      const type = def?.type ?? inferType(name, val);
      const options = def?.options?.map((o) => o.name) ?? (type === 'status' ? DEFAULT_STATUS_OPTIONS : []);
      return { name, value: val, type, options };
    });
  }, [properties, schema]);

  if (items.length === 0) return null;

  const commit = async (name: string, nextVal: ClevePropertyValue) => {
    if (!onUpdateProperty || !canEdit) return;
    setSavingProp(name);
    try {
      await onUpdateProperty(name, nextVal);
    } finally {
      setSavingProp(null);
    }
  };

  return (
    <div className="cleve-props-bar" aria-label="Document database properties">
      {items.map((item) => {
        const isBusy = savingProp === item.name;
        const val = item.value;

        return (
          <div key={item.name} className="cleve-prop-row">
            <div className="cleve-prop-label" title={item.name}>
              {propIcon(item.type)}
              <span>{item.name}</span>
            </div>

            <div className="cleve-prop-value">
              {item.type === 'checkbox' ? (
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: canEdit ? 'pointer' : 'default' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(val)}
                    disabled={!canEdit || isBusy}
                    style={{ accentColor: 'var(--clay-solid)', width: 15, height: 15 }}
                    onChange={(e) => void commit(item.name, e.target.checked)}
                  />
                  <span style={{ fontSize: 12, color: 'var(--cleve-ink-muted)' }}>
                    {val ? 'Yes' : 'No'}
                  </span>
                </label>
              ) : item.type === 'status' || item.type === 'select' ? (
                <SelectPillEditor
                  value={typeof val === 'string' ? val : ''}
                  options={item.options}
                  theme={theme}
                  disabled={!canEdit || isBusy}
                  onChange={(next) => void commit(item.name, next || null)}
                />
              ) : item.type === 'multiSelect' ? (
                <MultiSelectEditor
                  values={Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : []}
                  options={item.options}
                  theme={theme}
                  disabled={!canEdit || isBusy}
                  onChange={(next) => void commit(item.name, next)}
                />
              ) : item.type === 'date' ? (
                <input
                  type="date"
                  className="cleve-prop-inline-input"
                  value={typeof val === 'string' ? val.slice(0, 10) : ''}
                  disabled={!canEdit || isBusy}
                  aria-label={item.name}
                  onChange={(e) => void commit(item.name, e.target.value || null)}
                />
              ) : item.type === 'number' ? (
                <NumberInlineEditor
                  value={typeof val === 'number' ? val : val ? Number(val) : null}
                  disabled={!canEdit || isBusy}
                  label={item.name}
                  onCommit={(n) => void commit(item.name, n)}
                />
              ) : item.type === 'url' ? (
                <UrlInlineEditor
                  value={typeof val === 'string' ? val : ''}
                  disabled={!canEdit || isBusy}
                  label={item.name}
                  onCommit={(u) => void commit(item.name, u || null)}
                  onOpenLink={onOpenLink}
                />
              ) : (
                <TextInlineEditor
                  value={val === null || val === undefined ? '' : String(val)}
                  disabled={!canEdit || isBusy}
                  label={item.name}
                  onCommit={(t) => void commit(item.name, t || null)}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const SelectPillEditor: React.FC<{
  value: string;
  options: string[];
  theme: CleveThemeMode;
  disabled: boolean;
  onChange: (next: string) => void;
}> = ({ value, options, theme, disabled, onChange }) => {
  const [editing, setEditing] = useState(false);
  const allOptions = useMemo(() => {
    const set = new Set<string>(options);
    if (value) set.add(value);
    return Array.from(set);
  }, [options, value]);

  if (editing && !disabled) {
    return (
      <select
        className="cleve-prop-inline-select"
        value={value}
        autoFocus
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          setEditing(false);
          onChange(e.target.value);
        }}
      >
        <option value="">Empty</option>
        {allOptions.map((opt) => (
          <option key={opt} value={opt}>
            {opt}
          </option>
        ))}
      </select>
    );
  }

  if (!value) {
    return (
      <button
        type="button"
        className="cleve-btn"
        style={{ minHeight: 24, padding: '2px 7px', fontSize: 12, color: 'var(--cleve-ink-subtle)' }}
        disabled={disabled}
        onClick={() => setEditing(true)}
      >
        Set…
      </button>
    );
  }

  const colors = getPillColors(value, theme);
  return (
    <button
      type="button"
      className="cleve-pill"
      disabled={disabled}
      style={{
        background: colors.bg,
        color: colors.fg,
        border: 'none',
        cursor: disabled ? 'default' : 'pointer',
      }}
      onClick={() => setEditing(true)}
      title="Click to edit"
    >
      <span className="cleve-pill-dot" style={{ background: colors.dot }} />
      <span>{value}</span>
    </button>
  );
};

const MultiSelectEditor: React.FC<{
  values: string[];
  options: string[];
  theme: CleveThemeMode;
  disabled: boolean;
  onChange: (next: string[]) => void;
}> = ({ values, options, theme, disabled, onChange }) => {
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState('');

  const available = options.filter((o) => !values.includes(o));

  const addTag = (tag: string) => {
    const t = tag.trim();
    if (!t || values.includes(t)) return;
    onChange([...values, t]);
    setCustom('');
    setAdding(false);
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
      {values.map((v) => {
        const colors = getPillColors(v, theme);
        return (
          <span
            key={v}
            className="cleve-pill"
            style={{ background: colors.bg, color: colors.fg }}
          >
            <span>{v}</span>
            {!disabled && (
              <button
                type="button"
                aria-label={`Remove ${v}`}
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: 0,
                  marginLeft: 2,
                  color: 'inherit',
                  fontSize: 12,
                  lineHeight: 1,
                }}
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                ×
              </button>
            )}
          </span>
        );
      })}

      {!disabled &&
        (adding ? (
          available.length > 0 ? (
            <select
              className="cleve-prop-inline-select"
              autoFocus
              defaultValue=""
              onBlur={() => setAdding(false)}
              onChange={(e) => {
                if (e.target.value) addTag(e.target.value);
              }}
            >
              <option value="">Choose option…</option>
              {available.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              className="cleve-prop-inline-input"
              placeholder="Add tag…"
              value={custom}
              autoFocus
              onChange={(e) => setCustom(e.target.value)}
              onBlur={() => setAdding(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTag(custom);
                }
              }}
            />
          )
        ) : (
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 22, padding: '1px 6px', fontSize: 11.5, color: 'var(--cleve-ink-subtle)' }}
            onClick={() => setAdding(true)}
          >
            + Add
          </button>
        ))}
    </div>
  );
};

const TextInlineEditor: React.FC<{
  value: string;
  disabled: boolean;
  label: string;
  onCommit: (next: string) => void;
}> = ({ value, disabled, label, onCommit }) => {
  const [draft, setDraft] = useState(value);
  React.useEffect(() => setDraft(value), [value]);

  return (
    <input
      type="text"
      className="cleve-prop-inline-input"
      style={{ width: '100%', maxWidth: 260 }}
      value={draft}
      placeholder="Empty"
      disabled={disabled}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.target as HTMLInputElement).blur();
        }
      }}
    />
  );
};

const NumberInlineEditor: React.FC<{
  value: number | null;
  disabled: boolean;
  label: string;
  onCommit: (next: number | null) => void;
}> = ({ value, disabled, label, onCommit }) => {
  const [draft, setDraft] = useState(value === null || Number.isNaN(value) ? '' : String(value));
  React.useEffect(() => {
    setDraft(value === null || Number.isNaN(value) ? '' : String(value));
  }, [value]);

  return (
    <input
      type="number"
      className="cleve-prop-inline-input"
      style={{ width: 120, fontVariantNumeric: 'tabular-nums' }}
      value={draft}
      placeholder="0"
      disabled={disabled}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const next = draft.trim() === '' ? null : Number(draft);
        if (next !== value) onCommit(Number.isNaN(next) ? null : next);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
};

const UrlInlineEditor: React.FC<{
  value: string;
  disabled: boolean;
  label: string;
  onCommit: (next: string) => void;
  onOpenLink?: (url: string) => void;
}> = ({ value, disabled, label, onCommit, onOpenLink }) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  React.useEffect(() => setDraft(value), [value]);

  if (!editing && value && /^https?:\/\//i.test(value)) {
    return (
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        <a
          href={value}
          style={{
            color: 'var(--mention-fg)',
            fontSize: 12.5,
            textDecoration: 'underline',
            maxWidth: 240,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          onClick={(e) => {
            e.preventDefault();
            onOpenLink?.(value);
          }}
        >
          {value.replace(/^https?:\/\//i, '')}
        </a>
        {!disabled && (
          <button
            type="button"
            className="cleve-btn"
            style={{ minHeight: 20, padding: '1px 5px', fontSize: 11, color: 'var(--cleve-ink-subtle)' }}
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        )}
      </div>
    );
  }

  return (
    <input
      type="url"
      className="cleve-prop-inline-input"
      style={{ width: '100%', maxWidth: 260 }}
      value={draft}
      placeholder="https://…"
      disabled={disabled}
      aria-label={label}
      autoFocus={editing}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        setEditing(false);
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
};
