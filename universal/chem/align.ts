// Line up or space out the structures, arrows and texts of a drawing. Pure, no DOM.
import { type ChemDoc, components, docBBox, translateDoc } from "./model";

export type Arrange = "row" | "column" | "left" | "right" | "top" | "bottom" | "gapX" | "gapY";
interface Box { minX: number; minY: number; maxX: number; maxY: number }
/** Things that move as one: a structure with the number under it, an arrow with its conditions. */
interface Unit { ids: Set<number>; main: Box; all: Box }

function units(doc: ChemDoc, sel: Set<number> | null): Unit[] {
  const out: Unit[] = [];
  const add = (ids: number[]) => { const s = new Set(ids), b = docBBox(doc, s); out.push({ ids: s, main: b, all: b }); };
  const has = (id: number) => !sel || sel.has(id);
  for (const c of components(doc)) if (c.some(has)) add(c);
  const structures = out.length;
  for (const r of doc.arrows) if (has(r.id)) add([r.id]);
  for (const p of doc.pluses) if (has(p.id)) add([p.id]);
  const owners = out.slice();
  const lines: Unit[] = []; // texts that belong to no structure or arrow; a text right below one belongs to it
  const texts = doc.texts.filter((t) => has(t.id)).map((t) => ({ t, b: docBBox(doc, new Set([t.id])) })).sort((p, q) => p.b.minY - q.b.minY);
  for (const { t, b } of texts) {
    const cx = (b.minX + b.maxX) / 2;
    let best: Unit | null = null, bd = 2.2;
    owners.forEach((u, i) => {
      const isArrow = i >= structures && u.main.maxX - u.main.minX > 1.5;
      if ((i >= structures && !isArrow) || cx < u.main.minX - 0.6 || cx > u.main.maxX + 0.6) return;
      const below = b.minY - u.main.maxY, above = u.main.minY - b.maxY;
      const d = isArrow ? Math.max(below, above, 0) : below > -0.6 ? Math.max(below, 0) : Infinity;
      if (d < bd) { bd = d; best = u; }
    });
    best ??= lines.find((u) => cx > u.all.minX && cx < u.all.maxX && b.minY - u.all.maxY < 0.8) ?? null;
    const o: Unit | null = best;
    if (o) { o.ids.add(t.id); o.all = { minX: Math.min(o.all.minX, b.minX), minY: Math.min(o.all.minY, b.minY), maxX: Math.max(o.all.maxX, b.maxX), maxY: Math.max(o.all.maxY, b.maxY) }; }
    else { add([t.id]); lines.push(out[out.length - 1]); }
  }
  return out;
}

/**
 * Where the middle of the structures next to a level (or upright) arrow lies, when that is close to the arrow; else null.
 * With a structure on both sides at different heights the nearer middle counts.
 */
export function besideArrow(doc: ChemDoc, a: { x1: number; y1: number; x2: number; y2: number }, reach = 0.35): { x: number; y: number } | null {
  const level = Math.abs(a.y1 - a.y2) < 1e-3, upright = Math.abs(a.x1 - a.x2) < 1e-3;
  if (level === upright) return null;
  const at = level ? a.y1 : a.x1, lo = level ? Math.min(a.x1, a.x2) : Math.min(a.y1, a.y2), hi = level ? Math.max(a.x1, a.x2) : Math.max(a.y1, a.y2);
  let best: number | null = null, near = reach;
  for (const c of components(doc)) {
    const b = docBBox(doc, new Set(c)), from = level ? b.minX : b.minY, to = level ? b.maxX : b.maxY, mid = level ? (b.minY + b.maxY) / 2 : (b.minX + b.maxX) / 2;
    const gap = Math.max(from - hi, lo - to); // beside the arrow, not above or below it
    if (c.length > 1 && gap > -0.5 && gap < 4 && Math.abs(mid - at) < near) { near = Math.abs(mid - at); best = mid; }
  }
  return best === null ? null : { x: level ? 0 : best - at, y: level ? best - at : 0 };
}

/** How many things `arrange` would move separately. */
export const arrangeCount = (doc: ChemDoc, sel: Set<number> | null) => units(doc, sel).length;

/** Changes `doc`. `sel`: ids to arrange (a structure counts as soon as one atom is in it); null: everything. */
export function arrange(doc: ChemDoc, how: Arrange, sel: Set<number> | null = null): void {
  const us = units(doc, sel);
  if (us.length < 2) return;
  const midX = (b: Box) => (b.minX + b.maxX) / 2, midY = (b: Box) => (b.minY + b.maxY) / 2;
  const move = (u: Unit, dx: number, dy: number) => { if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) translateDoc(doc, dx, dy, u.ids); };
  if (how === "gapX" || how === "gapY") {
    const x = how === "gapX";
    const lo = (u: Unit) => (x ? u.all.minX : u.all.minY), hi = (u: Unit) => (x ? u.all.maxX : u.all.maxY);
    us.sort((a, b) => lo(a) + hi(a) - lo(b) - hi(b));
    const first = us[0], last = us[us.length - 1];
    // the outer two stay; if everything does not fit between them, a small gap is used and the rest moves on
    const free = lo(last) - hi(first) - us.slice(1, -1).reduce((s, u) => s + hi(u) - lo(u), 0);
    const gap = Math.max(0.5, free / (us.length - 1));
    let at = hi(first) + gap;
    for (const u of us.slice(1)) { const d = at - lo(u); at += hi(u) - lo(u) + gap; move(u, x ? d : 0, x ? 0 : d); }
    return;
  }
  const edge = (f: (b: Box) => number, pick: (...v: number[]) => number) => pick(...us.map((u) => f(u.main)));
  const mean = (f: (b: Box) => number) => us.reduce((s, u) => s + f(u.main), 0) / us.length;
  const to = how === "row" ? mean(midY) : how === "column" ? mean(midX) : how === "left" ? edge((b) => b.minX, Math.min) : how === "right" ? edge((b) => b.maxX, Math.max) : how === "top" ? edge((b) => b.minY, Math.min) : edge((b) => b.maxY, Math.max);
  for (const u of us) {
    const b = u.main;
    if (how === "row") move(u, 0, to - midY(b));
    else if (how === "column") move(u, to - midX(b), 0);
    else if (how === "left") move(u, to - b.minX, 0);
    else if (how === "right") move(u, to - b.maxX, 0);
    else if (how === "top") move(u, 0, to - b.minY);
    else move(u, 0, to - b.maxY);
  }
}
