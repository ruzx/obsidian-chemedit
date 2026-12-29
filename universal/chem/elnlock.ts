// Locked experiments: what may still change after an experiment is finished. No Obsidian or editor code here.
import type { ElnData } from "./eln";
import { sha256Now } from "./sha256";

export const isLocked = (d: ElnData): boolean => d.locked === true || d.locked === "true";

/** Line in the experiment's own change log. */
export function log(d: ElnData, when: string, what: string) { d.changes = [...(Array.isArray(d.changes) ? (d.changes as unknown[]) : []), `${when} ${what}`]; }
const by = (who?: string) => (who?.trim() ? ` by ${who.trim()}` : "");
export function lock(d: ElnData, when: string, who?: string) { d.locked = true; delete d.seal; log(d, when, `locked${by(who)}`); }
export function unlock(d: ElnData, when: string, reason: string, who?: string) { delete d.locked; delete d.seal; log(d, when, `unlocked${by(who)}: ${reason}`); }

/** Set a status; "Completed" locks the experiment when `lockCompleted` is on. */
export function setStatus(d: ElnData, status: string, when: string, lockCompleted: boolean, who?: string) {
  const was = d.status;
  d.status = status;
  if (lockCompleted && status === "Completed" && was !== "Completed" && !isLocked(d)) lock(d, when, who);
}

/** Text ranges that stay open in a locked note: the properties at the top, analytical data and the conclusion.
 *  null when the note holds no locked experiment. */
export function openRanges(txt: string): Array<[number, number]> | null {
  let locked = false;
  for (const m of txt.matchAll(/^[ \t>]*(`{3,}|~{3,})eln[ \t]*\r?\n([\s\S]*?)^[ \t>]*\1/gm)) if (/^[ \t>]*locked:[ \t]*["']?true["']?[ \t]*\r?$/m.test(m[2])) { locked = true; break; }
  if (!locked) return null;
  const out: Array<[number, number]> = [];
  const fm = /^---\r?\n[\s\S]*?\n---(?=\r?\n|$)/.exec(txt);
  if (fm) out.push([3, fm[0].length - 3]);
  const heads: Array<{ at: number; end: number; open: boolean }> = [];
  let fence = "", pos = 0;
  for (const line of txt.split("\n")) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) { if (!fence) fence = f; else if (f[0] === fence[0] && f.length >= fence.length) fence = ""; }
    else if (!fence && /^#{1,2}\s/.test(line)) heads.push({ at: pos, end: pos + line.length, open: /analytic|characteri[sz]ation|conclusion/i.test(line) });
    pos += line.length + 1;
  }
  heads.forEach((h, i) => { if (h.open) out.push([h.end, (heads[i + 1]?.at ?? txt.length + 1) - 1]); });
  return out;
}
export const allowed = (ranges: Array<[number, number]>, from: number, to: number) => ranges.some(([a, b]) => from >= a && to <= b);

// ---- the seal: a checksum of everything that is locked, kept in the table's own text. It shows changes that were made
// outside ChemEdit. It is not a signature: somebody who knows how it works can calculate it again.

const SEAL = /^([ \t>]*)seal:[ \t]*["']?([0-9a-f]*)["']?[ \t]*\r?\n/m;
const BLOCK = /^[ \t>]*(`{3,}|~{3,})eln[ \t]*\r?\n([\s\S]*?)^[ \t>]*\1/gm;
/** Where the text of the first locked experiment table starts and ends. */
function lockedBlock(txt: string): [number, number] | null {
  for (const m of txt.matchAll(BLOCK)) if (/^[ \t>]*locked:[ \t]*["']?true["']?[ \t]*\r?$/m.test(m[2])) { const a = m.index + m[0].indexOf("\n") + 1; return [a, a + m[2].length]; }
  return null;
}
/** Checksum of the locked text: without the parts that stay open, the properties, the seal itself, empty lines and line ends. */
export function sealOf(txt: string): string | null {
  const at = lockedBlock(txt), open = openRanges(txt);
  if (!at || !open) return null;
  const fm = /^---\r?\n[\s\S]*?\n---(?=\r?\n|$)/.exec(txt)?.[0].length ?? 0;
  let out = "", pos = fm;
  const add = (to: number) => { if (to > pos) { out += txt.slice(pos, to); pos = to; } };
  for (const [a, b] of open) if (a >= fm) { add(a); pos = Math.max(pos, b); }
  add(txt.length);
  const body = txt.slice(...at), seal = SEAL.exec(body);
  if (seal) out = out.replace(body, () => body.slice(0, seal.index) + body.slice(seal.index + seal[0].length));
  return sha256Now(out.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean).join("\n"));
}
/** "ok" or "changed" since it was locked; null when it is not locked or was locked before there were seals. */
export function sealState(txt: string): "ok" | "changed" | null {
  const at = lockedBlock(txt), s = at ? SEAL.exec(txt.slice(...at))?.[2] : undefined;
  return s ? (s === sealOf(txt) ? "ok" : "changed") : null;
}
/** For the text that ChemEdit is about to write: seal a new lock, renew a seal that was right before, never repair a broken one. */
export function reseal(now: string, before: string): string {
  const at = lockedBlock(now);
  if (!at || (lockedBlock(before) && sealState(before) !== "ok")) return now;
  const hash = sealOf(now), body = now.slice(...at).replace(SEAL, "");
  return now.slice(0, at[0]) + body.replace(/^([ \t>]*)locked:[^\r\n]*(\r?\n)/m, (l: string, pre: string, eol: string) => `${l}${pre}seal: ${hash}${eol}`) + now.slice(at[1]);
}
