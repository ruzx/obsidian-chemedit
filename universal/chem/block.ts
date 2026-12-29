// Finds a code block in a note again before it is changed. The note may have moved on since the block was drawn:
// text typed above it, Sync, or the same note in another pane. A block is known by its content, not by its line numbers.

export interface Section { text: string; lineStart: number; lineEnd: number }
export interface Block {
  /** line of the opening fence, and of the closing one (the number of lines when the block is never closed) */
  start: number; end: number;
  /** quote marks and spaces in front of each line, for blocks in a callout or list */
  prefix: string;
  open: string; body: string;
}

export function blocksOf(text: string): Block[] {
  const L = text.split(/\r?\n/), out: Block[] = [];
  for (let i = 0; i < L.length; i++) {
    const m = /^(\s*(?:>\s*)*)(`{3,}|~{3,})(.*)$/.exec(L[i]);
    if (!m || (m[2][0] === "`" && m[3].includes("`"))) continue;
    const prefix = m[1], depth = (prefix.match(/>/g) ?? []).length;
    const bare = (l: string) => { let s = l; for (let k = 0; k < depth; k++) s = s.replace(/^\s*>/, ""); return s; };
    let j = i + 1;
    for (; j < L.length; j++) {
      if ((/^(\s*(?:>\s*)*)/.exec(L[j])![1].match(/>/g) ?? []).length < depth) break; // the callout ends here
      const t = bare(L[j]).trim();
      if (t.length >= m[2].length && t === m[2][0].repeat(t.length)) break;
    }
    out.push({ start: i, end: j, prefix, open: m[2] + m[3], body: L.slice(i + 1, j).map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : bare(l))).join("\n") });
    i = j;
  }
  return out;
}

const bodyId = (s: string) => s.replace(/\s+/g, "");
export const blockId = (b: { open: string; body: string }) => bodyId(b.open) + "\n" + bodyId(b.body);

/**
 * The block of `at` in the note as it is now, or null when it is no longer there or could be one of several.
 * source = what the block was drawn from; last = blockId of what was written from this same view before it was drawn again.
 */
export function locate(now: string, at: Section, source?: string, last?: string): Block | null {
  let mine = blocksOf(at.text).filter((b) => b.start >= at.lineStart && b.end <= at.lineEnd + 1);
  if (source !== undefined) mine = mine.filter((b) => bodyId(b.body) === bodyId(source));
  else if (mine.length > 1) mine = [];
  const ids = new Set(mine.map(blockId));
  if (last !== undefined) ids.add(last);
  const hits = blocksOf(now).filter((b) => ids.has(blockId(b)));
  if (hits.length < 2) return hits[0] ?? null;
  // the same block more than once: only safe when nothing around it moved
  const want = mine.length === 1 ? mine[0].start : at.lineStart;
  return blocksOf(now).length === blocksOf(at.text).length ? hits.find((b) => b.start === want) ?? null : null;
}

/** The note with this block changed. Line ends and quote marks stay as they are. */
export function replaceBlock(now: string, b: Block, to: { open?: string; body?: string; after?: string }): string {
  const eol = now.includes("\r\n") ? "\r\n" : "\n", L = now.split(/\r?\n/), fence = /^(`+|~+)/.exec(b.open)![1];
  const body = (to.body ?? b.body), lines = body === "" ? [] : body.split("\n");
  return [
    ...L.slice(0, b.start), b.prefix + (to.open ?? b.open), ...lines.map((l) => b.prefix + l),
    b.end < L.length && /^[\s>]*(`{3,}|~{3,})\s*$/.test(L[b.end]) ? L[b.end] : b.prefix + fence,
    ...(to.after === undefined ? [] : ["", to.after]),
    ...L.slice(b.end < L.length && !/^[\s>]*(`{3,}|~{3,})\s*$/.test(L[b.end]) ? b.end : b.end + 1),
  ].join(eol);
}
