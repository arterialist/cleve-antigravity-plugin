/**
 * Cleve authentic visual design tokens & iframe theme bridge.
 * Matches live app.cleve.ai `pebble` warm stone surfaces, `clay` terracotta brand accent,
 * and nature-named semantic accents (`creek`, `moss`, `clay`, `pollen`, `berry`, `orchid`).
 */

export type CleveThemeMode = 'light' | 'dark';
export type CleveStyleVariant = 'original' | 'paper';

export const CLEVE_BLOCK_VARS: Record<CleveThemeMode, Record<string, string>> = {
  light: {
    '--cleve-bg': '#fcfcfc',
    '--cleve-page': '#f6f5f3',
    '--cleve-fg': '#0b0a09',
    '--cleve-muted': '#55524f',
    '--cleve-surface': '#eeecea',
    '--cleve-border': '#e7e5e2',
    '--cleve-accent': '#d16e3f',
    '--cleve-primary': '#191715',
    '--cleve-primary-fg': '#fbfaf9',
    '--cleve-ring': '#d16e3f',
    '--cleve-chart-1': '#d16e3f',
    '--cleve-chart-2': '#3f6d92',
    '--cleve-chart-3': '#3b7a4f',
    '--cleve-chart-4': '#8f6a0e',
    '--cleve-chart-5': '#85578a',
  },
  dark: {
    '--cleve-bg': '#1b1917',
    '--cleve-page': '#131110',
    '--cleve-fg': '#fbfaf9',
    '--cleve-muted': '#a3a09d',
    '--cleve-surface': '#201e1c',
    '--cleve-border': '#282624',
    '--cleve-accent': '#e9a37f',
    '--cleve-primary': '#fbfaf9',
    '--cleve-primary-fg': '#191715',
    '--cleve-ring': '#e9a37f',
    '--cleve-chart-1': '#e9a37f',
    '--cleve-chart-2': '#8db4d4',
    '--cleve-chart-3': '#86c29a',
    '--cleve-chart-4': '#e0b04a',
    '--cleve-chart-5': '#c49ac4',
  },
};

export interface PropertyPillColor {
  bg: string;
  fg: string;
  dot: string;
}

const PILL_PALETTE_LIGHT: Record<string, PropertyPillColor> = {
  clay: { bg: '#f9e4d8', fg: '#9c4822', dot: '#d16e3f' },
  creek: { bg: '#e3edf5', fg: '#2f5878', dot: '#3f6d92' },
  moss: { bg: '#e2f0e5', fg: '#2b613c', dot: '#3b7a4f' },
  pollen: { bg: '#faf0cc', fg: '#785708', dot: '#b38616' },
  berry: { bg: '#fae3e0', fg: '#9e312a', dot: '#bb4038' },
  orchid: { bg: '#f3e6f1', fg: '#6d4472', dot: '#85578a' },
  pebble: { bg: '#e7e5e2', fg: '#3f3c39', dot: '#78746f' },
};

const PILL_PALETTE_DARK: Record<string, PropertyPillColor> = {
  clay: { bg: '#2d160c', fg: '#f0b696', dot: '#e9a37f' },
  creek: { bg: '#1d2833', fg: '#a5c8e3', dot: '#8db4d4' },
  moss: { bg: '#1e2c22', fg: '#9cd2ae', dot: '#86c29a' },
  pollen: { bg: '#302812', fg: '#ebd57c', dot: '#e0b04a' },
  berry: { bg: '#35191b', fg: '#f09c96', dot: '#ea7f78' },
  orchid: { bg: '#2a1f2b', fg: '#d4b0d4', dot: '#c49ac4' },
  pebble: { bg: '#282624', fg: '#d4d1ce', dot: '#a3a09d' },
};

const SEMANTIC_STATUS_TONES: Record<string, keyof typeof PILL_PALETTE_LIGHT> = {
  idea: 'orchid',
  backlog: 'pebble',
  todo: 'pebble',
  'to do': 'pebble',
  planned: 'creek',
  drafting: 'pollen',
  'in progress': 'pollen',
  review: 'clay',
  'in review': 'clay',
  ready: 'creek',
  published: 'moss',
  done: 'moss',
  complete: 'moss',
  completed: 'moss',
  shipped: 'moss',
  blocked: 'berry',
  urgent: 'berry',
  high: 'berry',
  medium: 'pollen',
  low: 'creek',
};

const COLOR_ORDER: Array<keyof typeof PILL_PALETTE_LIGHT> = [
  'clay',
  'creek',
  'moss',
  'pollen',
  'orchid',
  'berry',
  'pebble',
];

export function getPillTone(value: string): keyof typeof PILL_PALETTE_LIGHT {
  const normalized = value.trim().toLowerCase();
  if (SEMANTIC_STATUS_TONES[normalized]) {
    return SEMANTIC_STATUS_TONES[normalized];
  }
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) | 0;
  }
  return COLOR_ORDER[Math.abs(hash) % COLOR_ORDER.length];
}

export function getPillColors(value: string, theme: CleveThemeMode): PropertyPillColor {
  const tone = getPillTone(value);
  return theme === 'dark' ? PILL_PALETTE_DARK[tone] : PILL_PALETTE_LIGHT[tone];
}

/**
 * Builds the sandboxed iframe `srcdoc` HTML for a `html cleve-block` snippet.
 * Injects all 15 `--cleve-*` variables, sets `data-theme` + `.dark`, listens for
 * parent theme updates (`cleve:set-theme`) to re-dispatch `cleve:themechange`,
 * and posts auto-resize height updates back to the parent frame.
 */
export function buildCleveBlockSrcdoc(
  rawHtml: string,
  theme: CleveThemeMode,
  frameKey: string,
): string {
  const vars = CLEVE_BLOCK_VARS[theme];
  const cssVarLines = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');

  const safeLightJson = JSON.stringify(CLEVE_BLOCK_VARS.light);
  const safeDarkJson = JSON.stringify(CLEVE_BLOCK_VARS.dark);
  const safeFrameKey = JSON.stringify(frameKey);

  // Strip full html/head/body wrappers if author supplied a full document so we can cleanly wrap it
  const hasFullDoc = /<!doctype|<html[\s>]/i.test(rawHtml);
  const bodyContent = hasFullDoc
    ? rawHtml
        .replace(/<!doctype[^>]*>/i, '')
        .replace(/<\/?html[^>]*>/gi, '')
        .replace(/<\/?head[^>]*>/gi, '')
        .replace(/<\/?body[^>]*>/gi, '')
    : rawHtml;

  const injectedHead = `<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style id="cleve-host-vars">
:root {
${cssVarLines}
  color-scheme: ${theme};
}
html, body {
  margin: 0;
  padding: 0;
  background: var(--cleve-bg);
  color: var(--cleve-fg);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
  overflow-x: auto;
  overflow-y: hidden;
}
*, *::before, *::after { box-sizing: border-box; }
#cleve-block-root {
  padding: 16px;
  min-height: 48px;
}
</style>
<script>
(function() {
  var THEMES = { light: ${safeLightJson}, dark: ${safeDarkJson} };
  var FRAME_KEY = ${safeFrameKey};

  function applyTheme(mode) {
    var m = mode === 'dark' ? 'dark' : 'light';
    var root = document.documentElement;
    root.setAttribute('data-theme', m);
    if (m === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    root.style.colorScheme = m;
    var vars = THEMES[m];
    for (var key in vars) {
      root.style.setProperty(key, vars[key]);
    }
    try {
      window.dispatchEvent(new CustomEvent('cleve:themechange', { detail: { theme: m } }));
    } catch (e) {}
  }

  function postHeight() {
    var root = document.getElementById('cleve-block-root');
    var rectH = root ? Math.ceil(root.getBoundingClientRect().height) : 0;
    var scrollH = root ? Math.ceil(root.scrollHeight) : 0;
    var h = Math.max(rectH, scrollH, 64);
    var clamped = Math.min(h, 8000);
    try {
      window.parent.postMessage({ type: 'cleve-block:resize', frameKey: FRAME_KEY, height: clamped }, '*');
    } catch (e) {}
  }

  window.addEventListener('message', function(ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'cleve-block:theme' && d.frameKey === FRAME_KEY) {
      applyTheme(d.theme);
      setTimeout(postHeight, 30);
    }
  });

  window.addEventListener('DOMContentLoaded', function() {
    var root = document.getElementById('cleve-block-root');
    postHeight();
    if (root && typeof ResizeObserver !== 'undefined') {
      var ro = new ResizeObserver(function() { postHeight(); });
      ro.observe(root);
    }
    if (root && typeof MutationObserver !== 'undefined') {
      var mo = new MutationObserver(function() { postHeight(); });
      mo.observe(root, { childList: true, subtree: true, attributes: true });
    }
    setTimeout(postHeight, 120);
    setTimeout(postHeight, 450);
  });
  window.addEventListener('load', postHeight);
})();
</script>`;

  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}" class="${theme === 'dark' ? 'dark' : ''}">
<head>${injectedHead}</head>
<body>
<div id="cleve-block-root">
${bodyContent}
</div>
</body>
</html>`;
}
