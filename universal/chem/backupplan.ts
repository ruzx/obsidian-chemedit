// When a backup is due and which old ones may go. File names carry the time, because Sync changes file dates.
const NAME = /^ChemEdit backup (\d{4})-(\d\d)-(\d\d) (\d\d)(\d\d)(?:_\d+)?\.eln$/;
export function stampOf(name: string): number | null {
  const m = NAME.exec(name);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() : null;
}
export function due(every: "day" | "week", last: number | null, changed: number, now: number): boolean {
  if (!changed) return false;
  if (last === null || last > now + 864e5) return true;
  const day = (t: number) => { const d = new Date(t); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); };
  return changed > last && day(now) - day(last) >= (every === "day" ? 1 : 7);
}
/** The oldest backups beyond `keep`. Anything else in the folder is never touched. */
export function surplus(names: string[], keep: number): string[] {
  const mine = names.filter((n) => stampOf(n) !== null).sort((a, b) => stampOf(a)! - stampOf(b)! || a.localeCompare(b));
  return mine.slice(0, Math.max(0, mine.length - keep));
}
