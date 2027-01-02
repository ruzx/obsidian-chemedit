// Chemistry marks: what an atom or bond does in a step (new bond, forms next, directing group, partner, metal, spectator, new ring).
// A mark is only a look: colour, band and thickness, which CDXML keeps too, so ChemDraw shows the same. Atoms, charges and formula never
// change. A mark is known again by its colours.
import { type Atom, type Bond, buildGraph, type ChemDoc, docBBox, findBond, newId } from "./model";
import { isMetalEl } from "./check";

export type Mark = "new" | "next" | "directing" | "partner" | "metal" | "spectator" | "ring";
interface Look { name: string; color?: string; band?: string }
export const MARKS: Record<Mark, Look> = {
  new: { name: "New bond", color: "#115b9e", band: "#cce2f4" },
  next: { name: "Forms next", color: "#a7afb5" },
  ring: { name: "New ring", band: "#f7bebe" },
  directing: { name: "Directing group", color: "#2d7c77" },
  partner: { name: "Coupling partner", color: "#115b9e" },
  metal: { name: "Metal", color: "#723f99", band: "#e4d7ee" },
  spectator: { name: "Spectator", color: "#9aa2a8" },
};
const same = (a: string | undefined, b: string | undefined) => a?.toLowerCase() === b;
const INKS = new Set(Object.values(MARKS).map((m) => m.color)), BANDS = new Set([MARKS.new.band, MARKS.metal.band]);

export function atomMark(a: Atom): Mark | null {
  if (!a.color) return null;
  return (["directing", "partner", "metal", "spectator"] as Mark[]).find((k) => same(a.color, MARKS[k].color)) ?? null;
}
export function bondMark(b: Bond): Mark | null {
  if (same(b.color, MARKS.next.color) && b.disp === "hbond") return "next";
  if (same(b.highlight, MARKS.new.band)) return "new";
  return b.color ? (["directing", "partner", "spectator"] as Mark[]).find((k) => same(b.color, MARKS[k].color)) ?? null : null;
}

/** What is selected: the atoms (also the ends of selected bonds) and the bonds (also those between selected atoms). */
function picked(doc: ChemDoc, ids: Set<number>) {
  const atoms = doc.atoms.filter((a) => ids.has(a.id)), on = new Set(atoms.map((a) => a.id));
  const own = doc.bonds.filter((b) => ids.has(b.id)), bonds = doc.bonds.filter((b) => ids.has(b.id) || (on.has(b.a) && on.has(b.b)));
  return { atoms, own, bonds };
}
function paint(o: { color?: string; highlight?: string }, color?: string, band?: string) {
  if (color) o.color = color; else delete o.color;
  if (band) o.highlight = band; else if (BANDS.has(o.highlight?.toLowerCase())) delete o.highlight;
}

/** The smallest ring through these bonds, as bond ids. */
function ringOf(doc: ChemDoc, must: Bond[]): number[] | null {
  const g = buildGraph(doc), first = must[0];
  if (!first) return null;
  // all shortest-first walks from one end to the other, without the bond itself
  let walks: Array<{ at: number; seen: number[]; bonds: number[] }> = [{ at: first.a, seen: [first.a], bonds: [] }];
  for (let n = 1; n < 12; n++) {
    const next: typeof walks = [];
    for (const w of walks) for (const { nb, bond } of g.adj.get(w.at) ?? []) {
      if (bond.id === first.id || bond.disp === "hbond" || (w.seen.includes(nb))) continue;
      const bonds = [...w.bonds, bond.id];
      if (nb === first.b) { const all = [first.id, ...bonds]; if (must.every((b) => all.includes(b.id))) return all; continue; }
      next.push({ at: nb, seen: [...w.seen, nb], bonds });
    }
    walks = next.slice(0, 5000);
  }
  return null;
}

/** Changes `doc`. Returns "" or the reason why nothing was marked. */
export function setMark(doc: ChemDoc, ids: Set<number>, mark: Mark): string {
  const { atoms, own, bonds } = picked(doc, ids), look = MARKS[mark];
  if (mark === "new") {
    const on = own.length ? own : atoms.length === 2 ? bonds : [];
    if (!on.length) return "Select the new bond, or its two atoms";
    for (const b of on) { paint(b, look.color, look.band); if (b.order === 1 && !b.stereo && !b.disp) b.disp = "bold"; }
    return "";
  }
  if (mark === "next") {
    if (atoms.length !== 2) return "Select the two atoms that will be joined";
    const old = findBond(doc, atoms[0].id, atoms[1].id);
    if (old && old.disp !== "hbond") return "These two atoms are bonded already";
    if (old) paint(old, look.color); else doc.bonds.push({ id: newId(doc), a: atoms[0].id, b: atoms[1].id, order: 1, stereo: 0, disp: "hbond", color: look.color });
    return "";
  }
  if (mark === "ring") {
    const must = own.length ? own : bonds.slice(0, 1).length && atoms.length > 1 ? bonds : [];
    const ring = ringOf(doc, must);
    if (!ring) return "Select a bond of the new ring";
    const key = (x: number[]) => [...x].sort((p, q) => p - q).join();
    doc.areas = [...(doc.areas ?? []).filter((r) => key(r.bonds) !== key(ring)), { bonds: ring, color: look.band! }];
    return "";
  }
  if (!atoms.length && !bonds.length) return "Select atoms first";
  if (mark === "metal") {
    const m = atoms.filter((a) => isMetalEl(a));
    if (!m.length) return "No metal is selected";
    for (const a of m) paint(a, look.color, look.band);
    return "";
  }
  // a metal stays visible: it is never a spectator and never part of a partner
  const on = atoms.filter((a) => !isMetalEl(a));
  if (!on.length && !own.length) return "A metal keeps its own mark";
  for (const a of on) paint(a, look.color);
  for (const b of bonds) if (bondMark(b) !== "new" && bondMark(b) !== "next") paint(b, look.color);
  return "";
}

/** Takes marks away, and nothing that has another colour. */
export function clearMarks(doc: ChemDoc, ids: Set<number>): void {
  const { atoms, bonds } = picked(doc, ids), gone = new Set<number>();
  for (const b of bonds) {
    const m = bondMark(b);
    if (m === "next") { gone.add(b.id); continue; }
    if (m === "new" && b.disp === "bold") delete b.disp;
    if (m) paint(b);
  }
  for (const a of atoms) if (a.color && INKS.has(a.color.toLowerCase())) paint(a);
  doc.bonds = doc.bonds.filter((b) => !gone.has(b.id));
  const on = new Set(bonds.map((b) => b.id));
  if (doc.areas) { doc.areas = doc.areas.filter((r) => !same(r.color, MARKS.ring.band) || !r.bonds.some((b) => on.has(b))); if (!doc.areas.length) delete doc.areas; }
}

export function marksIn(doc: ChemDoc): Mark[] {
  const s = new Set<Mark | null>([...doc.atoms.map(atomMark), ...doc.bonds.map(bondMark)]);
  if (doc.areas?.some((r) => same(r.color, MARKS.ring.band))) s.add("ring");
  return (Object.keys(MARKS) as Mark[]).filter((k) => s.has(k));
}

/** One line of text per mark, under the drawing. Returns how many were added. */
export function addLegend(doc: ChemDoc): number {
  const list = marksIn(doc);
  if (!list.length) return 0;
  const names = new Set(list.map((k) => MARKS[k].name)), bb = docBBox(doc);
  doc.texts = doc.texts.filter((t) => !names.has(t.text));
  let x = bb.minX;
  // a pale band is no ink for text: the ring and the "forms next" dots get a darker tone
  const ink: Partial<Record<Mark, string>> = { ring: "#b8504f", next: "#7c858c" };
  for (const k of list) { const text = MARKS[k].name; doc.texts.push({ id: newId(doc), x, y: bb.maxY + 1.1, text, align: "left", color: ink[k] ?? MARKS[k].color, bold: k === "new" }); x += 0.38 * text.length + 0.9; }
  return list.length;
}

/** Does the drawing hold something that SMILES and Molfile cannot keep? */
export const hasLook = (doc: ChemDoc) => !!doc.areas?.length || doc.atoms.some((a) => a.color || a.highlight || a.oxid) || doc.bonds.some((b) => b.color || b.highlight);
