/**
 * Lightweight, zero-dependency, CSP-safe SVG Mermaid renderer.
 * Supports flowcharts/graphs (TD/TB/LR/RL/BT), sequenceDiagram, pie, and stateDiagram
 * styled authentically in Cleve's warm stone & nature-accent palette.
 * Falls back gracefully to a clean diagram code card for unsupported syntax.
 */

import type { CleveThemeMode } from './cleveTheme';

export interface MermaidRenderResult {
  svg: string | null;
  diagramType: string;
  error?: string;
}

interface Palette {
  bg: string;
  nodeBg: string;
  nodeBorder: string;
  text: string;
  muted: string;
  line: string;
  accent: string;
  labelBg: string;
  charts: string[];
}

function getPalette(theme: CleveThemeMode): Palette {
  if (theme === 'dark') {
    return {
      bg: '#1b1917',
      nodeBg: '#201e1c',
      nodeBorder: '#3e3a36',
      text: '#fbfaf9',
      muted: '#a3a09d',
      line: '#8e8882',
      accent: '#e9a37f',
      labelBg: '#191715',
      charts: ['#e9a37f', '#8db4d4', '#86c29a', '#e0b04a', '#c49ac4', '#ea7f78'],
    };
  }
  return {
    bg: '#fcfcfc',
    nodeBg: '#f6f5f3',
    nodeBorder: '#d6d2cc',
    text: '#191715',
    muted: '#55524f',
    line: '#75706a',
    accent: '#d16e3f',
    labelBg: '#fcfcfc',
    charts: ['#d16e3f', '#3f6d92', '#3b7a4f', '#b38616', '#85578a', '#bb4038'],
  };
}

function escXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapText(text: string, maxChars: number): string[] {
  const clean = text.replace(/<br\s*\/?>/gi, '\n').trim();
  const paragraphs = clean.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
      if ((current + ' ' + words[i]).length <= maxChars) {
        current += ' ' + words[i];
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines.length > 0 ? lines : [''];
}

/* ---------- Flowchart / Graph / State Renderer ---------- */

interface FlowNode {
  id: string;
  label: string;
  shape: 'rect' | 'round' | 'stadium' | 'diamond' | 'circle' | 'cylinder';
}

interface FlowEdge {
  from: string;
  to: string;
  label?: string;
  dashed?: boolean;
}

function parseNodeToken(raw: string): FlowNode {
  const trimmed = raw.trim();
  const patterns: Array<[RegExp, FlowNode['shape']]> = [
    [/^([A-Za-z0-9_.-]+)\s*\(\[(.+?)\]\)$/, 'stadium'],
    [/^([A-Za-z0-9_.-]+)\s*\[\((.+?)\)\]$/, 'cylinder'],
    [/^([A-Za-z0-9_.-]+)\s*\(\((.+?)\)\)$/, 'circle'],
    [/^([A-Za-z0-9_.-]+)\s*\{(.+?)\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)\s*\((.+?)\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\s*\[(.+?)\]$/, 'rect'],
  ];
  for (const [regex, shape] of patterns) {
    const m = trimmed.match(regex);
    if (m) {
      const label = m[2].replace(/^["']|["']$/g, '').trim();
      return { id: m[1], label, shape };
    }
  }
  const cleanId = trimmed.replace(/^["']|["']$/g, '');
  return { id: cleanId, label: cleanId, shape: 'rect' };
}

function renderFlowchart(code: string, p: Palette, isState = false): string | null {
  const lines = code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%') && !l.startsWith('classDef') && !l.startsWith('style ') && !l.startsWith('linkStyle'));

  if (lines.length < 2) return null;

  const header = lines[0];
  let horizontal = false;
  const dirMatch = header.match(/\b(LR|RL|TD|TB|BT)\b/i);
  if (dirMatch && /LR|RL/i.test(dirMatch[1])) {
    horizontal = true;
  }

  const nodeMap = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];

  const ensureNode = (token: string): FlowNode => {
    const parsed = parseNodeToken(token);
    const existing = nodeMap.get(parsed.id);
    if (!existing) {
      nodeMap.set(parsed.id, parsed);
      return parsed;
    }
    // Upgrade generic id-only node if a shaped/labeled version appears later
    if (existing.label === existing.id && parsed.label !== parsed.id) {
      nodeMap.set(parsed.id, parsed);
      return parsed;
    }
    return existing;
  };

  for (let i = 1; i < lines.length; i += 1) {
    let line = lines[i].replace(/;$/, '').trim();
    if (/^(subgraph|end|direction)\b/i.test(line)) continue;

    if (isState) {
      // stateDiagram: A --> B : label
      const sm = line.match(/^(.+?)\s*-->\s*(.+?)(?:\s*:\s*(.+))?$/);
      if (sm) {
        const fromId = sm[1].trim() === '[*]' ? '__start__' : sm[1].trim();
        const toId = sm[2].trim() === '[*]' ? '__end__' : sm[2].trim();
        const fromNode = ensureNode(fromId === '__start__' ? '__start__((Start))' : `${fromId}(${fromId})`);
        const toNode = ensureNode(toId === '__end__' ? '__end__((End))' : `${toId}(${toId})`);
        edges.push({ from: fromNode.id, to: toNode.id, label: sm[3]?.trim() });
        continue;
      }
      const desc = line.match(/^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)/i);
      if (desc) {
        nodeMap.set(desc[2], { id: desc[2], label: desc[1], shape: 'round' });
        continue;
      }
    }

    // Handle edge syntax: A -->|label| B, A -- label --> B, A -.-> B, A ==> B, A --> B
    const pipeEdge = line.match(/^(.+?)\s*(--+>|-\.+->|==+>|---+)\s*\|([^|]+)\|\s*(.+)$/);
    if (pipeEdge) {
      const from = ensureNode(pipeEdge[1]);
      const to = ensureNode(pipeEdge[4]);
      edges.push({
        from: from.id,
        to: to.id,
        label: pipeEdge[3].trim(),
        dashed: pipeEdge[2].includes('.'),
      });
      continue;
    }

    const textEdge = line.match(/^(.+?)\s*(?:--\s+([^-=]+?)\s+-->|-\.\s+([^.]+?)\s+\.->)\s*(.+)$/);
    if (textEdge) {
      const from = ensureNode(textEdge[1]);
      const to = ensureNode(textEdge[4]);
      edges.push({
        from: from.id,
        to: to.id,
        label: (textEdge[2] || textEdge[3] || '').trim(),
        dashed: Boolean(textEdge[3]),
      });
      continue;
    }

    const plainEdge = line.match(/^(.+?)\s*(--+>|-\.+->|==+>|---+)\s*(.+)$/);
    if (plainEdge) {
      const from = ensureNode(plainEdge[1]);
      const to = ensureNode(plainEdge[3]);
      edges.push({
        from: from.id,
        to: to.id,
        dashed: plainEdge[2].includes('.'),
      });
      continue;
    }

    // Standalone node declaration
    if (/^[A-Za-z0-9_.-]+\s*[\[\(\{]/.test(line)) {
      ensureNode(line);
    }
  }

  const nodes = Array.from(nodeMap.values());
  if (nodes.length === 0) return null;

  // Assign topological layers via BFS/longest-path (with cycle guard)
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    adj.get(e.from)?.push(e.to);
    inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      layer.set(n.id, 0);
      queue.push(n.id);
    }
  }
  if (queue.length === 0) {
    layer.set(nodes[0].id, 0);
    queue.push(nodes[0].id);
  }

  let guard = 0;
  while (queue.length > 0 && guard < 500) {
    guard += 1;
    const curr = queue.shift()!;
    const currL = layer.get(curr) ?? 0;
    for (const next of adj.get(curr) ?? []) {
      const prevL = layer.get(next);
      if (prevL === undefined || (prevL < currL + 1 && currL + 1 < nodes.length)) {
        layer.set(next, currL + 1);
        queue.push(next);
      }
    }
  }
  for (const n of nodes) {
    if (!layer.has(n.id)) layer.set(n.id, 0);
  }

  // Group nodes by layer
  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const l = layer.get(n.id) ?? 0;
    if (!layers.has(l)) layers.set(l, []);
    layers.get(l)!.push(n);
  }

  const sortedLayerKeys = Array.from(layers.keys()).sort((a, b) => a - b);

  // Measure each node
  const dims = new Map<string, { w: number; h: number; lines: string[] }>();
  for (const n of nodes) {
    const wrapped = wrapText(n.label, 20);
    const maxLen = Math.max(...wrapped.map((l) => l.length), 4);
    const w = Math.max(92, Math.min(200, maxLen * 7.6 + 32));
    const baseH = wrapped.length * 17 + 22;
    const h = n.shape === 'diamond' ? Math.max(54, baseH + 16) : Math.max(40, baseH);
    dims.set(n.id, { w, h, lines: wrapped });
  }

  const gapX = horizontal ? 64 : 36;
  const gapY = horizontal ? 30 : 54;
  const pad = 28;

  const pos = new Map<string, { x: number; y: number; w: number; h: number }>();

  if (horizontal) {
    let cursorX = pad;
    let maxTotalH = 0;
    const colHeights: number[] = [];
    for (const lk of sortedLayerKeys) {
      const col = layers.get(lk)!;
      const totalH = col.reduce((sum, n) => sum + dims.get(n.id)!.h, 0) + (col.length - 1) * gapY;
      colHeights.push(totalH);
      if (totalH > maxTotalH) maxTotalH = totalH;
    }

    sortedLayerKeys.forEach((lk, idx) => {
      const col = layers.get(lk)!;
      const colMaxW = Math.max(...col.map((n) => dims.get(n.id)!.w));
      let cursorY = pad + (maxTotalH - colHeights[idx]) / 2;
      for (const n of col) {
        const d = dims.get(n.id)!;
        pos.set(n.id, {
          x: cursorX + (colMaxW - d.w) / 2,
          y: cursorY,
          w: d.w,
          h: d.h,
        });
        cursorY += d.h + gapY;
      }
      cursorX += colMaxW + gapX;
    });
  } else {
    let cursorY = pad;
    let maxTotalW = 0;
    const rowWidths: number[] = [];
    for (const lk of sortedLayerKeys) {
      const row = layers.get(lk)!;
      const totalW = row.reduce((sum, n) => sum + dims.get(n.id)!.w, 0) + (row.length - 1) * gapX;
      rowWidths.push(totalW);
      if (totalW > maxTotalW) maxTotalW = totalW;
    }

    sortedLayerKeys.forEach((lk, idx) => {
      const row = layers.get(lk)!;
      const rowMaxH = Math.max(...row.map((n) => dims.get(n.id)!.h));
      let cursorX = pad + (maxTotalW - rowWidths[idx]) / 2;
      for (const n of row) {
        const d = dims.get(n.id)!;
        pos.set(n.id, {
          x: cursorX,
          y: cursorY + (rowMaxH - d.h) / 2,
          w: d.w,
          h: d.h,
        });
        cursorX += d.w + gapX;
      }
      cursorY += rowMaxH + gapY;
    });
  }

  let maxX = 240;
  let maxY = 120;
  for (const box of pos.values()) {
    maxX = Math.max(maxX, box.x + box.w + pad);
    maxY = Math.max(maxY, box.y + box.h + pad);
  }

  const markerId = 'cleve-arrow';
  const svgParts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(maxX)} ${Math.ceil(maxY)}" width="100%" style="max-width:${Math.ceil(maxX)}px;height:auto;display:block;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">`,
    `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${p.line}"/></marker></defs>`,
  ];

  // Draw edges first
  for (const e of edges) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) continue;

    let x1: number;
    let y1: number;
    let x2: number;
    let y2: number;
    let pathD: string;

    if (horizontal) {
      x1 = a.x + a.w;
      y1 = a.y + a.h / 2;
      x2 = b.x;
      y2 = b.y + b.h / 2;
      if (x2 < x1) {
        // Back edge curves above
        const topY = Math.min(a.y, b.y) - 22;
        pathD = `M ${a.x + a.w / 2} ${a.y} Q ${(a.x + b.x + b.w) / 2} ${topY} ${b.x + b.w / 2} ${b.y}`;
      } else {
        const mx = (x1 + x2) / 2;
        pathD = `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`;
      }
    } else {
      x1 = a.x + a.w / 2;
      y1 = a.y + a.h;
      x2 = b.x + b.w / 2;
      y2 = b.y;
      if (y2 < y1) {
        const sideX = Math.max(a.x + a.w, b.x + b.w) + 26;
        pathD = `M ${a.x + a.w} ${a.y + a.h / 2} Q ${sideX} ${(a.y + b.y) / 2} ${b.x + b.w} ${b.y + b.h / 2}`;
      } else {
        const my = (y1 + y2) / 2;
        pathD = `M ${x1} ${y1} C ${x1} ${my}, ${x2} ${my}, ${x2} ${y2}`;
      }
    }

    svgParts.push(
      `<path d="${pathD}" fill="none" stroke="${p.line}" stroke-width="1.5"${e.dashed ? ' stroke-dasharray="5 4"' : ''} marker-end="url(#${markerId})"/>`,
    );

    if (e.label) {
      const lx = (x1 + x2) / 2;
      const ly = (y1 + y2) / 2;
      const lw = e.label.length * 6.5 + 14;
      svgParts.push(
        `<rect x="${lx - lw / 2}" y="${ly - 10}" width="${lw}" height="20" rx="5" fill="${p.labelBg}" stroke="${p.nodeBorder}" stroke-width="1"/>`,
        `<text x="${lx}" y="${ly + 3.5}" text-anchor="middle" font-size="11" fill="${p.muted}">${escXml(e.label)}</text>`,
      );
    }
  }

  // Draw nodes
  nodes.forEach((n, idx) => {
    const box = pos.get(n.id)!;
    const d = dims.get(n.id)!;
    const isAccent = idx === 0 || n.shape === 'diamond';
    const stroke = isAccent ? p.accent : p.nodeBorder;
    const strokeW = isAccent ? '1.6' : '1.25';

    if (n.shape === 'diamond') {
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      svgParts.push(
        `<polygon points="${cx},${box.y} ${box.x + box.w},${cy} ${cx},${box.y + box.h} ${box.x},${cy}" fill="${p.nodeBg}" stroke="${stroke}" stroke-width="${strokeW}"/>`,
      );
    } else if (n.shape === 'circle') {
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const rx = box.w / 2;
      const ry = box.h / 2;
      svgParts.push(
        `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${p.nodeBg}" stroke="${stroke}" stroke-width="${strokeW}"/>`,
      );
    } else {
      const rx = n.shape === 'stadium' ? box.h / 2 : n.shape === 'round' ? 12 : 8;
      svgParts.push(
        `<rect x="${box.x}" y="${box.y}" width="${box.w}" height="${box.h}" rx="${rx}" fill="${p.nodeBg}" stroke="${stroke}" stroke-width="${strokeW}"/>`,
      );
    }

    const startY = box.y + box.h / 2 - ((d.lines.length - 1) * 16) / 2 + 4.5;
    d.lines.forEach((line, li) => {
      svgParts.push(
        `<text x="${box.x + box.w / 2}" y="${startY + li * 16}" text-anchor="middle" font-size="12.5" font-weight="500" fill="${p.text}">${escXml(line)}</text>`,
      );
    });
  });

  svgParts.push('</svg>');
  return svgParts.join('');
}

/* ---------- Sequence Diagram Renderer ---------- */

function renderSequence(code: string, p: Palette): string | null {
  const lines = code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%') && !/^sequenceDiagram/i.test(l));

  const participants: string[] = [];
  const labels = new Map<string, string>();
  const messages: Array<{ from: string; to: string; text: string; dashed: boolean }> = [];

  const addP = (id: string, label?: string) => {
    if (!participants.includes(id)) participants.push(id);
    if (label) labels.set(id, label);
    else if (!labels.has(id)) labels.set(id, id);
  };

  for (const line of lines) {
    const pm = line.match(/^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i);
    if (pm) {
      addP(pm[1].trim(), pm[2]?.trim());
      continue;
    }
    const mm = line.match(/^([^:-]+?)\s*(->>|-->>|->|-->)\s*([^:]+?)\s*:\s*(.*)$/);
    if (mm) {
      const from = mm[1].trim();
      const to = mm[3].trim();
      addP(from);
      addP(to);
      messages.push({
        from,
        to,
        text: mm[4].trim(),
        dashed: mm[2].startsWith('--'),
      });
    }
  }

  if (participants.length === 0 || messages.length === 0) return null;

  const colW = 165;
  const padX = 32;
  const topH = 54;
  const rowH = 44;
  const width = padX * 2 + participants.length * colW;
  const height = topH + messages.length * rowH + 46;
  const xFor = (id: string) => padX + participants.indexOf(id) * colW + colW / 2;

  const markerId = 'cleve-seq-arrow';
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;display:block;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">`,
    `<defs><marker id="${markerId}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${p.accent}"/></marker></defs>`,
  ];

  // Lifelines & headers
  participants.forEach((id, idx) => {
    const cx = xFor(id);
    const label = labels.get(id) ?? id;
    const boxW = Math.min(colW - 18, Math.max(88, label.length * 7.5 + 24));
    parts.push(
      `<line x1="${cx}" y1="${topH}" x2="${cx}" y2="${height - 20}" stroke="${p.nodeBorder}" stroke-width="1.25" stroke-dasharray="4 4"/>`,
      `<rect x="${cx - boxW / 2}" y="14" width="${boxW}" height="34" rx="8" fill="${p.nodeBg}" stroke="${idx === 0 ? p.accent : p.nodeBorder}" stroke-width="1.35"/>`,
      `<text x="${cx}" y="35" text-anchor="middle" font-size="12.5" font-weight="550" fill="${p.text}">${escXml(label)}</text>`,
    );
  });

  // Messages
  messages.forEach((m, idx) => {
    const y = topH + 26 + idx * rowH;
    const x1 = xFor(m.from);
    const x2 = xFor(m.to);
    if (x1 === x2) {
      parts.push(
        `<path d="M ${x1} ${y - 8} H ${x1 + 36} V ${y + 10} H ${x1 + 4}" fill="none" stroke="${p.accent}" stroke-width="1.5"${m.dashed ? ' stroke-dasharray="5 3"' : ''} marker-end="url(#${markerId})"/>`,
        `<text x="${x1 + 42}" y="${y + 4}" font-size="11.5" fill="${p.muted}">${escXml(m.text)}</text>`,
      );
    } else {
      parts.push(
        `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${p.accent}" stroke-width="1.5"${m.dashed ? ' stroke-dasharray="5 3"' : ''} marker-end="url(#${markerId})"/>`,
        `<text x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" font-size="11.5" fill="${p.text}">${escXml(m.text)}</text>`,
      );
    }
  });

  parts.push('</svg>');
  return parts.join('');
}

/* ---------- Pie Chart Renderer ---------- */

function renderPie(code: string, p: Palette): string | null {
  const lines = code
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('%%'));

  let title = '';
  const slices: Array<{ label: string; value: number }> = [];

  for (const line of lines) {
    const tm = line.match(/^title\s+(.+)$/i);
    if (tm) {
      title = tm[1].trim();
      continue;
    }
    const sm = line.match(/^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
    if (sm) {
      slices.push({ label: sm[1], value: Number(sm[2]) });
    }
  }

  const total = slices.reduce((s, x) => s + x.value, 0);
  if (slices.length === 0 || total <= 0) return null;

  const cx = 120;
  const cy = title ? 128 : 106;
  const r = 74;
  const width = 420;
  const height = Math.max(cy + r + 24, (title ? 54 : 32) + slices.length * 24 + 20);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" style="max-width:${width}px;height:auto;display:block;margin:0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">`,
  ];

  if (title) {
    parts.push(
      `<text x="${width / 2}" y="24" text-anchor="middle" font-size="13.5" font-weight="600" fill="${p.text}">${escXml(title)}</text>`,
    );
  }

  let angle = -Math.PI / 2;
  slices.forEach((slice, i) => {
    const frac = slice.value / total;
    const sweep = frac * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(angle + sweep);
    const y2 = cy + r * Math.sin(angle + sweep);
    const largeArc = sweep > Math.PI ? 1 : 0;
    const fill = p.charts[i % p.charts.length];

    if (slices.length === 1) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`);
    } else {
      parts.push(
        `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z" fill="${fill}" stroke="${p.bg}" stroke-width="2"/>`,
      );
    }

    const ly = (title ? 62 : 40) + i * 24;
    const pct = Math.round(frac * 100);
    parts.push(
      `<rect x="226" y="${ly - 10}" width="11" height="11" rx="3" fill="${fill}"/>`,
      `<text x="244" y="${ly}" font-size="12" fill="${p.text}">${escXml(slice.label)}</text>`,
      `<text x="${width - 14}" y="${ly}" text-anchor="end" font-size="11.5" fill="${p.muted}">${pct}%</text>`,
    );

    angle += sweep;
  });

  parts.push('</svg>');
  return parts.join('');
}

export function renderMermaidSvg(code: string, theme: CleveThemeMode): MermaidRenderResult {
  const trimmed = code.trim();
  const firstLine = trimmed.split('\n')[0]?.trim() ?? '';
  const palette = getPalette(theme);

  if (/^(flowchart|graph)\b/i.test(firstLine)) {
    const svg = renderFlowchart(trimmed, palette, false);
    return { svg, diagramType: 'flowchart' };
  }
  if (/^stateDiagram/i.test(firstLine)) {
    const svg = renderFlowchart(trimmed, palette, true);
    return { svg, diagramType: 'state' };
  }
  if (/^sequenceDiagram/i.test(firstLine)) {
    const svg = renderSequence(trimmed, palette);
    return { svg, diagramType: 'sequence' };
  }
  if (/^pie\b/i.test(firstLine)) {
    const svg = renderPie(trimmed, palette);
    return { svg, diagramType: 'pie' };
  }

  return {
    svg: null,
    diagramType: firstLine.split(/\s+/)[0] || 'diagram',
  };
}
