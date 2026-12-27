/**
 * Conservative line-based 3-way merge, unified diff, and cursor offset preservation
 * shared by both the Cleve MCP App server (pre-save conflict guard) and UI.
 *
 * Design invariant: NEVER silently drop either side's edit. Disjoint edits merge
 * cleanly; overlapping differing edits always report `conflict: true`.
 */

export interface MergeResult {
  merged: string;
  conflict: boolean;
  /** True when remote contributed at least one non-empty change into the merged output. */
  hadRemoteChanges: boolean;
}

export interface DiffLine {
  type: "same" | "added" | "removed";
  text: string;
}

interface EditHunk {
  /** Start line index in base (inclusive). */
  baseStart: number;
  /** End line index in base (exclusive). */
  baseEnd: number;
  /** Replacement lines in the target document. */
  lines: string[];
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.split("\n");
}

/**
 * Computes edit hunks turning `base` into `target`.
 * Uses common-prefix/suffix trimming + DP LCS on the changed middle window so
 * typical Markdown edits run in sub-millisecond time.
 */
function diffHunks(base: string[], target: string[]): EditHunk[] {
  let prefix = 0;
  const minLen = Math.min(base.length, target.length);
  while (prefix < minLen && base[prefix] === target[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    base[base.length - 1 - suffix] === target[target.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const baseMid = base.slice(prefix, base.length - suffix);
  const targetMid = target.slice(prefix, target.length - suffix);

  if (baseMid.length === 0 && targetMid.length === 0) {
    return [];
  }

  // Guard against huge worst-case O(N*M) matrices on giant pasted docs (>1500 changed lines):
  // fall back to a single whole-window hunk (strictly safe — forces explicit conflict if overlapped).
  if (baseMid.length * targetMid.length > 1_500_000) {
    return [
      {
        baseStart: prefix,
        baseEnd: base.length - suffix,
        lines: targetMid,
      },
    ];
  }

  const m = baseMid.length;
  const n = targetMid.length;
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    for (let j = n - 1; j >= 0; j -= 1) {
      if (baseMid[i] === targetMid[j]) {
        row[j] = nextRow[j + 1] + 1;
      } else {
        row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
      }
    }
  }

  const hunks: EditHunk[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && baseMid[i] === targetMid[j]) {
      i += 1;
      j += 1;
      continue;
    }
    const startI = i;
    const lines: string[] = [];
    while (i < m || j < n) {
      if (i < m && j < n && baseMid[i] === targetMid[j]) break;
      if (i < m && (j >= n || dp[i + 1][j] >= dp[i][j + 1])) {
        i += 1;
      } else if (j < n) {
        lines.push(targetMid[j]);
        j += 1;
      }
    }
    hunks.push({
      baseStart: prefix + startI,
      baseEnd: prefix + i,
      lines,
    });
  }

  return hunks;
}

function hunksOverlap(a: EditHunk, b: EditHunk): boolean {
  // Two pure insertions at the exact same base line collide unless identical.
  if (a.baseStart === a.baseEnd && b.baseStart === b.baseEnd) {
    return a.baseStart === b.baseStart;
  }
  // Pure insertion strictly inside or at the boundary of a deletion/replacement collides.
  if (a.baseStart === a.baseEnd) {
    return a.baseStart >= b.baseStart && a.baseStart <= b.baseEnd;
  }
  if (b.baseStart === b.baseEnd) {
    return b.baseStart >= a.baseStart && b.baseStart <= a.baseEnd;
  }
  // Non-empty base ranges overlap if they share any line or touch at a replacement boundary.
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

function hunksEqual(a: EditHunk, b: EditHunk): boolean {
  if (a.baseStart !== b.baseStart || a.baseEnd !== b.baseEnd) return false;
  if (a.lines.length !== b.lines.length) return false;
  for (let i = 0; i < a.lines.length; i += 1) {
    if (a.lines[i] !== b.lines[i]) return false;
  }
  return true;
}

/**
 * Performs a conservative 3-way merge of `local` and `remote` against `base`.
 */
export function mergeThreeWay(baseText: string, localText: string, remoteText: string): MergeResult {
  if (localText === remoteText) {
    return { merged: localText, conflict: false, hadRemoteChanges: remoteText !== baseText };
  }
  if (remoteText === baseText) {
    return { merged: localText, conflict: false, hadRemoteChanges: false };
  }
  if (localText === baseText) {
    return { merged: remoteText, conflict: false, hadRemoteChanges: true };
  }

  const base = splitLines(baseText);
  const local = splitLines(localText);
  const remote = splitLines(remoteText);

  const localHunks = diffHunks(base, local);
  const remoteHunks = diffHunks(base, remote);

  if (remoteHunks.length === 0) {
    return { merged: localText, conflict: false, hadRemoteChanges: false };
  }
  if (localHunks.length === 0) {
    return { merged: remoteText, conflict: false, hadRemoteChanges: true };
  }

  const out: string[] = [];
  let baseIdx = 0;
  let li = 0;
  let ri = 0;

  while (li < localHunks.length || ri < remoteHunks.length) {
    const lh = li < localHunks.length ? localHunks[li] : null;
    const rh = ri < remoteHunks.length ? remoteHunks[ri] : null;

    if (lh && rh && hunksOverlap(lh, rh)) {
      if (hunksEqual(lh, rh)) {
        while (baseIdx < lh.baseStart) {
          out.push(base[baseIdx]);
          baseIdx += 1;
        }
        out.push(...lh.lines);
        baseIdx = lh.baseEnd;
        li += 1;
        ri += 1;
        continue;
      }
      return { merged: localText, conflict: true, hadRemoteChanges: true };
    }

    const pickLocal =
      lh !== null &&
      (rh === null ||
        lh.baseStart < rh.baseStart ||
        (lh.baseStart === rh.baseStart && lh.baseEnd <= rh.baseEnd));

    const chosen = pickLocal ? lh! : rh!;
    if (pickLocal) li += 1;
    else ri += 1;

    while (baseIdx < chosen.baseStart) {
      out.push(base[baseIdx]);
      baseIdx += 1;
    }
    out.push(...chosen.lines);
    baseIdx = chosen.baseEnd;
  }

  while (baseIdx < base.length) {
    out.push(base[baseIdx]);
    baseIdx += 1;
  }

  return {
    merged: out.join("\n"),
    conflict: false,
    hadRemoteChanges: true,
  };
}

/**
 * Compact line-level diff between local draft (`removed`) and remote Cleve version (`added`)
 * for display inside the conflict review drawer.
 */
export function computeCompactDiff(localText: string, remoteText: string, maxLines = 120): DiffLine[] {
  const local = splitLines(localText);
  const remote = splitLines(remoteText);
  const hunks = diffHunks(local, remote);
  if (hunks.length === 0) return [];

  const result: DiffLine[] = [];
  let cursor = 0;
  for (const h of hunks) {
    // Include 1 line of context before each hunk when available
    if (h.baseStart > cursor) {
      const ctxIdx = h.baseStart - 1;
      if (ctxIdx >= cursor) {
        result.push({ type: "same", text: local[ctxIdx] });
      }
    }
    for (let i = h.baseStart; i < h.baseEnd; i += 1) {
      result.push({ type: "removed", text: local[i] });
    }
    for (const line of h.lines) {
      result.push({ type: "added", text: line });
    }
    cursor = h.baseEnd;
    if (cursor < local.length) {
      result.push({ type: "same", text: local[cursor] });
      cursor += 1;
    }
    if (result.length >= maxLines) break;
  }
  return result.slice(0, maxLines);
}

/**
 * Adjusts a textarea selection range when `prevText` is updated externally to `nextText`
 * so the caret stays anchored to the same surrounding text instead of jumping to the end.
 */
export function adjustSelectionForRemoteUpdate(
  prevText: string,
  nextText: string,
  selectionStart: number,
  selectionEnd: number,
): { start: number; end: number } {
  if (prevText === nextText) {
    return { start: selectionStart, end: selectionEnd };
  }

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevText.charCodeAt(prevText.length - 1 - suffix) ===
      nextText.charCodeAt(nextText.length - 1 - suffix)
  ) {
    suffix += 1;
  }

  const prevChangedEnd = prevText.length - suffix;
  const delta = nextText.length - prevText.length;

  const mapOffset = (pos: number): number => {
    if (pos <= prefix) return pos;
    if (pos >= prevChangedEnd) return Math.max(0, Math.min(nextText.length, pos + delta));
    return Math.min(nextText.length, prefix + Math.max(0, nextText.length - suffix - prefix));
  };

  const start = mapOffset(selectionStart);
  const end = Math.max(start, mapOffset(selectionEnd));
  return { start, end };
}
