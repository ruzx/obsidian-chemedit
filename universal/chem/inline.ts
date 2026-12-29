// Inline structures in a line of text ("… gives $smiles=CCO in 90 % …").

export interface InlineHit { start: number; from: number; to: number; smiles: string }

/** All inline structures of a line: `start` = the prefix, `from`–`to` = the SMILES. */
export function inlineIn(line: string, prefix: string): InlineHit[] {
  const out: InlineHit[] = [];
  if (!prefix) return out;
  for (let i = line.indexOf(prefix); i >= 0; i = line.indexOf(prefix, i + prefix.length)) {
    const from = i + prefix.length, smiles = /^[^\s`]*/.exec(line.slice(from))![0];
    out.push({ start: i, from, to: from + smiles.length, smiles });
  }
  return out;
}

/** The inline structure under the cursor; with `orOnly`, also the only one of the line. */
export function inlineAt(line: string, ch: number, prefix: string, orOnly = false): InlineHit | null {
  const all = inlineIn(line, prefix);
  return all.find((h) => ch >= h.start && ch <= h.to) ?? (orOnly && all.length === 1 ? all[0] : null);
}

/** Text to insert at `ch`, with the spaces that keep it apart from the words around it. */
export function inlineText(line: string, ch: number, prefix: string, smiles: string): string {
  const before = line.slice(0, ch), after = line.slice(ch);
  return `${before && !/\s$/.test(before) ? " " : ""}${prefix}${smiles.trim()}${/^\s/.test(after) ? "" : " "}`;
}
