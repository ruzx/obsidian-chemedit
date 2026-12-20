// Saved views for the experiment lists: a named combination of filters the user can bring back with one click.
// Pure logic, no DOM, so both apps and the tests use the same code.

export interface SavedView {
  id: string;
  name: string;
  /** status chip ("" = all) */
  status?: string;
  project?: string;
  /** only experiments with a recorded yield of at least this many percent */
  minYield?: number;
  /** search words, all must match */
  search?: string;
  /** colour the cards by their yield (red to green) instead of leaving them plain */
  colorBy?: "yield";
}

export interface ViewRow { status: string; project: string; yieldPct: number | null; text: string }

/** Does one experiment pass the view's filters? */
export function rowPasses(v: Partial<SavedView>, r: ViewRow): boolean {
  if (v.status && r.status !== v.status) return false;
  if (v.project && r.project !== v.project) return false;
  if (v.minYield !== undefined && v.minYield !== null && !(r.yieldPct !== null && r.yieldPct >= v.minYield)) return false;
  const words = (v.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((w) => r.text.includes(w));
}

/** red (0 %) to green (100 %), the same scale as the HTE plate */
export function yieldColor(y: number | null | undefined): string | null {
  if (y === null || y === undefined || !isFinite(y)) return null;
  const t = Math.max(0, Math.min(1, y / 100));
  return `hsl(${5 + t * 125} 70% ${48 - t * 6}%)`;
}

export function newViewId(existing: SavedView[]): string {
  let n = existing.length + 1;
  while (existing.some((v) => v.id === "v" + n)) n++;
  return "v" + n;
}

/** Find a view by id or (case-insensitive) name; used by the `view:` option of embedded blocks. */
export function findView(views: SavedView[], key: string): SavedView | undefined {
  const k = key.trim().toLowerCase();
  return views.find((v) => v.id.toLowerCase() === k || v.name.toLowerCase() === k);
}
