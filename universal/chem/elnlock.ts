// Locked experiments: what may still change after an experiment is finished. No Obsidian or editor code here.
import type { ElnData } from "./eln";

export const isLocked = (d: ElnData): boolean => d.locked === true || d.locked === "true";

/** Line in the experiment's own change log. */
export function log(d: ElnData, when: string, what: string) { d.changes = [...(Array.isArray(d.changes) ? (d.changes as unknown[]) : []), `${when} ${what}`]; }
export function lock(d: ElnData, when: string) { d.locked = true; log(d, when, "locked"); }
export function unlock(d: ElnData, when: string, reason: string) { delete d.locked; log(d, when, `unlocked: ${reason}`); }

/** Set a status; "Completed" locks the experiment when `lockCompleted` is on. */
export function setStatus(d: ElnData, status: string, when: string, lockCompleted: boolean) {
  const was = d.status;
  d.status = status;
  if (lockCompleted && status === "Completed" && was !== "Completed" && !isLocked(d)) lock(d, when);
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
