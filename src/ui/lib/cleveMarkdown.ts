/**
 * Cleve Markdown Flavor parser & segmenter.
 *
 * Splits a Cleve Markdown document into ordered segments so that rich Markdown prose
 * (headings, callouts, toggles, tables, KaTeX math, wikilinks, highlights, comment anchors,
 * interactive task checkboxes) and interactive embedded widgets (`html cleve-block`,
 * `mermaid`, `youtube`, styled code blocks) render natively with full XSS safety via DOMPurify.
 */

import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';
import type { CleveCommentAnchor, CleveCommentThread } from '../../shared/protocol';

export interface HeadingItem {
  id: string;
  level: number;
  text: string;
}

export interface CleveHtmlBlockSegment {
  type: 'html-block';
  key: string;
  index: number;
  blockId?: string;
  title?: string;
  html: string;
}

export interface MermaidBlockSegment {
  type: 'mermaid';
  key: string;
  code: string;
}

export interface YoutubeEmbedSegment {
  type: 'youtube';
  key: string;
  src: string;
  videoId?: string;
  start?: number;
}

export interface MarkdownSegment {
  type: 'markdown';
  key: string;
  html: string;
}

export type DocSegment =
  | MarkdownSegment
  | CleveHtmlBlockSegment
  | MermaidBlockSegment
  | YoutubeEmbedSegment;

export interface ParsedCleveDocument {
  title: string;
  bodyWithoutTitle: string;
  segments: DocSegment[];
  headings: HeadingItem[];
  taskCount: number;
}

/**
 * Unescape Cleve-specific Markdown serialization quirks outside code blocks:
 * `&nbsp;` -> space, `&amp;` -> `&`, `\$` -> `$` (when escaped by Tiptap serializer).
 */
export function normalizeCleveEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\\(\$)/g, '$1');
}

/**
 * Extract the leading `# H1` title (Cleve stores the document title as the first `# H1` line)
 * and return both title and remaining body so the Document Header renders `# H1` cleanly
 * with the Inline Database Properties bar right underneath it.
 */
export function splitLeadingH1(
  rawContent: string,
  fallbackTitle: string,
): { title: string; body: string; hasLeadingH1: boolean } {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  const match = normalized.match(/^\s*#\s+([^\n]+)(?:\n+|$)/);
  if (match) {
    const extracted = normalizeCleveEntities(match[1].trim());
    return {
      title: extracted || fallbackTitle || 'Untitled',
      body: normalized.slice(match[0].length),
      hasLeadingH1: true,
    };
  }
  return {
    title: normalizeCleveEntities(fallbackTitle || 'Untitled'),
    body: normalized,
    hasLeadingH1: false,
  };
}

/**
 * Toggle the Nth Markdown task list checkbox (`- [ ]` / `- [x]`) in raw Markdown,
 * skipping fenced code blocks so code examples are never mutated.
 */
export function toggleMarkdownTaskAtIndex(markdown: string, targetTaskIndex: number): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let inFence = false;
  let fenceChar = '';
  let seen = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceChar) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const taskMatch = line.match(/^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\]\s+.*)$/);
    if (taskMatch) {
      if (seen === targetTaskIndex) {
        const nextMark = taskMatch[2].toLowerCase() === 'x' ? ' ' : 'x';
        lines[i] = `${taskMatch[1]}${nextMark}${taskMatch[3]}`;
        break;
      }
      seen += 1;
    }
  }

  return lines.join('\n');
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function slugifyHeading(text: string, counts: Map<string, number>): string {
  const base =
    text
      .toLowerCase()
      .replace(/<[^>]+>/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'section';
  const prev = counts.get(base) ?? 0;
  counts.set(base, prev + 1);
  return prev === 0 ? `h-${base}` : `h-${base}-${prev + 1}`;
}

function parseYoutubeAttrs(attrStr: string): { src: string; videoId?: string; start?: number } {
  const srcMatch = attrStr.match(/src\s*=\s*"([^"]+)"|src\s*=\s*'([^']+)'/);
  const startMatch = attrStr.match(/start\s*=\s*"?(\d+)"?/);
  const src = srcMatch?.[1] ?? srcMatch?.[2] ?? '';
  let videoId: string | undefined;
  const ytMatch = src.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([A-Za-z0-9_-]{6,})/);
  if (ytMatch) videoId = ytMatch[1];
  return {
    src,
    videoId,
    start: startMatch ? Number(startMatch[1]) : undefined,
  };
}

function renderKatexSafe(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'html',
    });
  } catch {
    return `<code>${escapeHtmlText(tex)}</code>`;
  }
}

const CALLOUT_LABELS: Record<string, string> = {
  NOTE: 'Note',
  TIP: 'Tip',
  IMPORTANT: 'Important',
  WARNING: 'Warning',
  CAUTION: 'Caution',
};

const CALLOUT_SVG: Record<string, string> = {
  NOTE: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
  TIP: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>',
  IMPORTANT:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v2"/><path d="M12 13h.01"/></svg>',
  WARNING:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  CAUTION:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="7.86 2 16.14 2 22 7.86 22 16.14 16.14 22 7.86 22 2 16.14 2 7.86 7.86 2"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
};

function sanitizeCleveHtml(dirty: string): string {
  return DOMPurify.sanitize(dirty, {
    ADD_TAGS: [
      'details',
      'summary',
      'mark',
      'input',
      'svg',
      'path',
      'circle',
      'line',
      'polygon',
      'rect',
      'span',
      'button',
      'math',
      'semantics',
      'mrow',
      'mi',
      'mo',
      'mn',
      'msup',
      'msub',
      'mfrac',
      'msqrt',
      'annotation',
    ],
    ADD_ATTR: [
      'data-color',
      'data-align',
      'data-wikilink-kind',
      'data-wikilink-id',
      'data-person-id',
      'data-person-name',
      'data-comment-thread',
      'data-task-index',
      'data-copy-code',
      'open',
      'checked',
      'type',
      'target',
      'rel',
      'aria-hidden',
      'aria-label',
      'viewBox',
      'width',
      'height',
      'fill',
      'stroke',
      'stroke-width',
      'stroke-linecap',
      'stroke-linejoin',
      'd',
      'cx',
      'cy',
      'r',
      'x1',
      'y1',
      'x2',
      'y2',
      'points',
      'style',
      'class',
      'id',
      'title',
    ],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
  });
}

/**
 * Highlight open comment quotes directly in sanitized HTML text nodes
 * using `cleve-comment-mark` spans so clicking a highlight focuses the thread.
 */
function applyCommentHighlightsToHtml(
  html: string,
  anchors: CleveCommentAnchor[],
  threads: CleveCommentThread[],
): string {
  const quoteList: Array<{ threadId: string; quote: string }> = [];
  const seen = new Set<string>();

  for (const a of anchors) {
    const q = a.quote?.trim();
    if (q && q.length >= 2 && !seen.has(`${a.threadId}:${q}`)) {
      seen.add(`${a.threadId}:${q}`);
      quoteList.push({ threadId: a.threadId, quote: q });
    }
  }
  for (const t of threads) {
    if (t.status !== 'open' || t.orphaned) continue;
    const q = t.quote?.trim();
    if (q && q.length >= 2 && !seen.has(`${t.threadId}:${q}`)) {
      seen.add(`${t.threadId}:${q}`);
      quoteList.push({ threadId: t.threadId, quote: q });
    }
  }

  if (quoteList.length === 0 || typeof DOMParser === 'undefined') {
    return html;
  }

  try {
    const doc = new DOMParser().parseFromString(`<div id="r">${html}</div>`, 'text/html');
    const root = doc.getElementById('r');
    if (!root) return html;

    // Normalize existing data-comment-thread spans from cleve_view_note if present
    root.querySelectorAll('span[data-comment-thread]').forEach((el) => {
      el.classList.add('cleve-comment-mark');
    });

    for (const item of quoteList) {
      if (root.querySelector(`[data-comment-thread="${CSS.escape(item.threadId)}"]`)) {
        continue;
      }
      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node: Node | null = walker.nextNode();
      while (node) {
        const parentEl = node.parentElement;
        if (
          parentEl &&
          !parentEl.closest('code, pre, .katex, .cleve-comment-mark, script, style')
        ) {
          const text = node.nodeValue ?? '';
          const idx = text.indexOf(item.quote);
          if (idx !== -1) {
            const before = text.slice(0, idx);
            const matched = text.slice(idx, idx + item.quote.length);
            const after = text.slice(idx + item.quote.length);
            const frag = doc.createDocumentFragment();
            if (before) frag.appendChild(doc.createTextNode(before));
            const span = doc.createElement('span');
            span.className = 'cleve-comment-mark';
            span.setAttribute('data-comment-thread', item.threadId);
            span.textContent = matched;
            frag.appendChild(span);
            if (after) frag.appendChild(doc.createTextNode(after));
            node.parentNode?.replaceChild(frag, node);
            break;
          }
        }
        node = walker.nextNode();
      }
    }
    return root.innerHTML;
  } catch {
    return html;
  }
}

/**
 * Pre-process a single Markdown chunk (with no html cleve-block / mermaid / youtube blocks)
 * into sanitized HTML with KaTeX, wikilinks, highlights, callouts, toggles, and task indices.
 */
function renderMarkdownChunk(
  chunk: string,
  state: {
    headings: HeadingItem[];
    headingCounts: Map<string, number>;
    taskIndex: number;
  },
  anchors: CleveCommentAnchor[],
  threads: CleveCommentThread[],
): string {
  const placeholders: Array<{ token: string; html: string }> = [];
  const stash = (html: string): string => {
    const token = `CLEVEPLACEHOLDERX${placeholders.length}XEND`;
    placeholders.push({ token, html });
    return token;
  };

  // Preserve fenced code blocks while pre-processing Cleve inline syntax outside code
  let working = chunk.replace(/\r\n/g, '\n');

  const codeFences: Array<{ token: string; raw: string }> = [];
  working = working.replace(/(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)\n\2(?=\n|$)/g, (m) => {
    const token = `CLEVECODEFENCEX${codeFences.length}XEND`;
    codeFences.push({ token, raw: m });
    return `\n${token}\n`;
  });

  // Preserve inline backtick code spans
  const inlineCodes: Array<{ token: string; raw: string }> = [];
  working = working.replace(/(`+)([^`\n]+?)\1/g, (m) => {
    const token = `CLEVEINLINECODEX${inlineCodes.length}XEND`;
    inlineCodes.push({ token, raw: m });
    return token;
  });

  // Normalize Cleve HTML entities & escaped dollar signs outside code
  working = working.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&');

  // Protect escaped \$
  working = working.replace(/\\\$/g, () => stash('$'));

  // Block math: $$ ... $$
  working = working.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => {
    const rendered = renderKatexSafe(tex, true);
    return `\n\n${stash(`<div class="cleve-math-block">${rendered}</div>`)}\n\n`;
  });

  // Inline math: $...$ (avoid currency like "$5 and $10" by requiring non-space edges & non-pure-number start)
  working = working.replace(/(?<!\$)\$(?!\s)((?:[^$\n]|\\\$)+?)(?<!\s)\$(?!\$)/g, (match, tex: string) => {
    if (/^\d[\d,.\s]*$/.test(tex)) return match;
    const rendered = renderKatexSafe(tex, false);
    return stash(`<span class="cleve-math-inline">${rendered}</span>`);
  });

  // Wikilinks: [[Label|/notes/<id>]] or [[Label|/folders/<id>]]
  working = working.replace(
    /\[\[([^\]|]+)\|\/(notes|folders)\/([^\]]+)\]\]/g,
    (_m, label: string, kind: string, id: string) => {
      const cleanKind = kind === 'folders' ? 'folder' : 'note';
      const cleanId = id.trim();
      const icon =
        cleanKind === 'folder'
          ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/></svg>'
          : '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/></svg>';
      return stash(
        `<a href="#cleve-${cleanKind}/${escapeHtmlAttr(cleanId)}" class="cleve-wikilink" data-wikilink-kind="${cleanKind}" data-wikilink-id="${escapeHtmlAttr(cleanId)}">${icon}<span>${escapeHtmlText(label.trim())}</span></a>`,
      );
    },
  );

  // Person mentions: <a data-person-id="..." ...>@Name</a>
  working = working.replace(
    /<a\b([^>]*data-person-id="([^"]+)"[^>]*)>([\s\S]*?)<\/a>/gi,
    (_m, attrs: string, personId: string, inner: string) => {
      const nameMatch = attrs.match(/data-person-name="([^"]+)"/i);
      const displayName = inner.trim() || (nameMatch ? `@${nameMatch[1]}` : '@User');
      return stash(
        `<span class="cleve-person-mention" data-person-id="${escapeHtmlAttr(personId)}">${escapeHtmlText(displayName)}</span>`,
      );
    },
  );

  // Highlights ==text== and underline ++text++
  working = working.replace(/==([^=\n][^=\n]*?)==/g, '<mark data-color="yellow">$1</mark>');
  working = working.replace(/\+\+([^+\n][^+]*?)\+\+/g, '<u>$1</u>');

  // Restore inline code spans and code fences before running Marked
  for (const item of inlineCodes) {
    working = working.replace(item.token, () => item.raw);
  }
  for (const item of codeFences) {
    working = working.replace(item.token, () => item.raw);
  }

  // Handle Cleve <details><summary>...</summary> Markdown body </details> recursively
  working = working.replace(
    /<details(\s+open)?>\s*<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi,
    (_m, openAttr: string | undefined, summaryHtml: string, innerBody: string) => {
      const innerRendered = renderMarkdownChunk(innerBody.trim(), state, anchors, threads);
      return `\n\n${stash(
        `<details${openAttr ? ' open' : ''}><summary>${summaryHtml.trim()}</summary><div class="cleve-details-body">${innerRendered}</div></details>`,
      )}\n\n`;
    },
  );

  const markedInstance = new Marked({
    gfm: true,
    breaks: false,
  });

  markedInstance.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const plain = decodeHtmlEntities(inner.replace(/<[^>]+>/g, '')).trim();
        const id = slugifyHeading(plain, state.headingCounts);
        if (depth >= 1 && depth <= 4 && plain) {
          state.headings.push({ id, level: depth, text: plain });
        }
        return `<h${depth} id="${escapeHtmlAttr(id)}">${inner}</h${depth}>\n`;
      },
      blockquote({ tokens }) {
        const inner = this.parser.parse(tokens);
        const calloutMatch = inner.match(
          /^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*\n|\s*)([\s\S]*?)<\/p>([\s\S]*)$/i,
        );
        if (calloutMatch) {
          const kind = calloutMatch[1].toUpperCase();
          const firstPara = calloutMatch[2].trim();
          const rest = calloutMatch[3] ?? '';
          const icon = CALLOUT_SVG[kind] ?? CALLOUT_SVG.NOTE;
          const label = CALLOUT_LABELS[kind] ?? kind;
          return `<div class="cleve-callout cleve-callout-${kind.toLowerCase()}"><span class="cleve-callout-icon" aria-hidden="true">${icon}</span><div class="cleve-callout-body"><div class="cleve-callout-title">${label}</div>${firstPara ? `<p>${firstPara}</p>` : ''}${rest}</div></div>\n`;
        }
        return `<blockquote>${inner}</blockquote>\n`;
      },
      listitem(item) {
        const inner = this.parser.parse(item.tokens);
        if (item.task) {
          const idx = state.taskIndex;
          state.taskIndex += 1;
          const checked = item.checked ? ' checked' : '';
          // Strip leading default checkbox if present and render our interactive checkbox
          const cleaned = inner.replace(/^\s*<p>/, '').replace(/<\/p>\s*$/, '');
          return `<li class="cleve-task-item${item.checked ? ' checked' : ''}"><input type="checkbox" data-task-index="${idx}"${checked} aria-label="Toggle task" /><span>${cleaned}</span></li>\n`;
        }
        return `<li>${inner}</li>\n`;
      },
      code({ text, lang }) {
        const language = (lang || 'text').trim().split(/\s+/)[0];
        const encoded = escapeHtmlAttr(text);
        return `<div class="cleve-code-wrap"><div class="cleve-code-header"><span>${escapeHtmlText(language)}</span><button type="button" class="cleve-btn" style="min-height:22px;padding:2px 7px;font-size:11px;" data-copy-code="${encoded}">Copy</button></div><pre><code>${escapeHtmlText(text)}</code></pre></div>\n`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        const safeHref = href || '#';
        // Check if href points to Cleve note/folder URL
        const noteLink = safeHref.match(/(?:https?:\/\/app\.cleve\.ai)?\/(notes|folders)\/([A-Za-z0-9_-]+)/);
        if (noteLink) {
          const kind = noteLink[1] === 'folders' ? 'folder' : 'note';
          return `<a href="${escapeHtmlAttr(safeHref)}" class="cleve-wikilink" data-wikilink-kind="${kind}" data-wikilink-id="${escapeHtmlAttr(noteLink[2])}">${inner}</a>`;
        }
        const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
        return `<a href="${escapeHtmlAttr(safeHref)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`;
      },
    },
  });

  let html = markedInstance.parse(working) as string;

  // Restore stashed HTML fragments (KaTeX, wikilinks, details, mentions)
  for (let i = placeholders.length - 1; i >= 0; i -= 1) {
    const { token, html: fragment } = placeholders[i];
    html = html.replace(new RegExp(`<p>${token}</p>`, 'g'), fragment);
    html = html.replace(token, () => fragment);
  }

  let safe = sanitizeCleveHtml(html);
  safe = applyCommentHighlightsToHtml(safe, anchors, threads);
  return safe;
}

/**
 * Parse a full Cleve Markdown document into renderable segments and outline headings.
 */
export function parseCleveDocument(
  rawContent: string,
  fallbackTitle: string,
  options?: {
    stripLeadingH1?: boolean;
    anchors?: CleveCommentAnchor[];
    threads?: CleveCommentThread[];
  },
): ParsedCleveDocument {
  const stripH1 = options?.stripLeadingH1 ?? true;
  const { title, body } = stripH1
    ? splitLeadingH1(rawContent, fallbackTitle)
    : { title: normalizeCleveEntities(fallbackTitle || 'Untitled'), body: rawContent.replace(/\r\n/g, '\n') };

  const anchors = options?.anchors ?? [];
  const threads = options?.threads ?? [];

  const segments: DocSegment[] = [];
  const state = {
    headings: [] as HeadingItem[],
    headingCounts: new Map<string, number>(),
    taskIndex: 0,
  };

  // Walk lines to cleanly split out:
  // 1) ```html cleve-block id="..." title="..." ... ```
  // 2) ```mermaid ... ```
  // 3) :::youtube {...} :::
  const lines = body.split('\n');
  let buffer: string[] = [];
  let htmlBlockIdx = 0;
  let segSeq = 0;

  const flushMarkdown = () => {
    const md = buffer.join('\n');
    buffer = [];
    if (!md.trim()) return;
    const html = renderMarkdownChunk(md, state, anchors, threads);
    if (html.trim()) {
      segments.push({
        type: 'markdown',
        key: `md-${segSeq++}`,
        html,
      });
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Check YouTube block: :::youtube {src="..." ...} :::
    const ytMatch = line.match(/^\s*:::youtube\s*\{([^}]*)\}\s*:::\s*$/i);
    if (ytMatch) {
      flushMarkdown();
      const parsedYt = parseYoutubeAttrs(ytMatch[1]);
      segments.push({
        type: 'youtube',
        key: `yt-${segSeq++}`,
        src: parsedYt.src,
        videoId: parsedYt.videoId,
        start: parsedYt.start,
      });
      i += 1;
      continue;
    }

    // Check ```html cleve-block ... fence
    const cleveBlockMatch = line.match(/^\s*(`{3,})\s*html\s+cleve-block\b(.*)$/i);
    if (cleveBlockMatch) {
      flushMarkdown();
      const fence = cleveBlockMatch[1];
      const info = cleveBlockMatch[2] || '';
      const idMatch = info.match(/\bid="([^"]+)"/i);
      const titleMatch = info.match(/\btitle="([^"]+)"/i);
      const blockLines: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${fence}\\s*$`).test(lines[i])) {
        blockLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      segments.push({
        type: 'html-block',
        key: `hb-${idMatch?.[1] ?? htmlBlockIdx}-${segSeq++}`,
        index: htmlBlockIdx,
        blockId: idMatch?.[1],
        title: titleMatch?.[1],
        html: blockLines.join('\n'),
      });
      htmlBlockIdx += 1;
      continue;
    }

    // Check ```mermaid fence
    const mermaidMatch = line.match(/^\s*(`{3,})\s*mermaid\s*$/i);
    if (mermaidMatch) {
      flushMarkdown();
      const fence = mermaidMatch[1];
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !new RegExp(`^\\s*${fence}\\s*$`).test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      i += 1; // skip closing fence
      segments.push({
        type: 'mermaid',
        key: `mm-${segSeq++}`,
        code: codeLines.join('\n'),
      });
      continue;
    }

    buffer.push(line);
    i += 1;
  }

  flushMarkdown();

  return {
    title,
    bodyWithoutTitle: body,
    segments,
    headings: state.headings,
    taskCount: state.taskIndex,
  };
}
