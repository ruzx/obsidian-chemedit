// Core document model: atoms, bonds, reaction arrows, plus signs and free text.
// Coordinates are in "bond units" (standard bond length = 1), y axis pointing down.

import { implicitHydrogens, maxValence } from "./elements";

export type BondStereo = 0 | 1 | 4 | 6; // 0 none, 1 wedge (a narrow -> b wide), 6 hash, 4 wavy/either
export type DoublePos = 0 | 1 | -1 | 2; // 0 auto, 1 / -1 = right / left of a→b as seen on screen (y down; ChemDraw "Right"/"Left"), 2 centred

export interface Atom {
  id: number;
  el: string; // element symbol, or "*" for a free label / R group
  x: number;
  y: number;
  charge: number;
  isotope?: number;
  /** explicit hydrogen count (from bracket atoms); undefined => compute implicitly */
  hCount?: number;
  radical?: number;
  /** abbreviation / label text shown instead of the element, e.g. "OMe" */
  label?: string;
  /** SMILES fragment the label expands to (first atom attaches) */
  expand?: string;
  /** SMILES chirality from input (@ / @@), with neighbour order; used to place wedges */
  chiral?: { tag: "@" | "@@"; order: number[] };
  map?: number;
  /** oxidation state of a metal, shown as a superscript: "0", "II", "III" … It is a note: charge and formula do not change. */
  oxid?: string;
  /** label colour (CSS) from ChemDraw; undefined = default ink */
  color?: string;
  /** show the element label even for carbon (ChemDraw node with a visible text label, e.g. CH3) */
  showLabel?: boolean;
  /** ChemDraw label justification: "r" = the label ends at the atom (HO, MeO), "l" = starts at it, "u"/"d" = H stacked above/below */
  labelSide?: "l" | "r" | "u" | "d";
  /** the label exactly as ChemDraw drew it: rich text (<sub>/<sup>), its baseline justification point and
   *  bounding box relative to the atom (bond units). Used while it still matches the atom (element, H count). */
  cdLabel?: { text: string; dx: number; dy: number; align: "left" | "right" | "center"; size?: number; box?: [number, number, number, number]; bold?: boolean; italic?: boolean };
  /** ChemDraw highlight colour: a filled rounded box behind the label */
  highlight?: string;
  /** where ChemDraw put the charge symbol (relative to the atom, bond units) */
  chargeMark?: { dx: number; dy: number; r: number; circled?: boolean };
  /** a ChemDraw radical symbol is drawn for this atom, so the label shows no "•" */
  radicalMark?: boolean;
  /** label text is already oriented (from ChemDraw) — never auto-reverse it */
  labelFixed?: boolean;
}

export interface Bond {
  id: number;
  a: number;
  b: number;
  order: number; // 1,2,3 ; 4 = aromatic (transient, only during parsing)
  stereo: BondStereo;
  dbl?: DoublePos;
  /** E/Z request from SMILES: reference neighbours and whether they are cis */
  ez?: { ra: number; rb: number; cis: boolean };
  /** extra ChemDraw display style for the bond (or for the first line of a double bond) */
  disp?: BondDisplay;
  /** ChemDraw highlightColor: a wide soft band in this colour behind the bond */
  highlight?: string;
  /** display style of the second line of a double bond */
  disp2?: BondDisplay;
  /** bond colour (CSS); undefined = default ink */
  color?: string;
  /** ChemDraw per-object style that differs from the document: line spacing (fraction of the bond length), line width (pt) */
  cdSpacing?: number;
  cdLine?: number;
}

/** The oxidation state written in a label: Co<sup>III</sup> */
export const oxidOf = (text: string) => /<sup>\s*([IVX]+|0)\s*(?:\d*[+\-−])?\s*<\/sup>/.exec(text)?.[1];

/** Visual-only bond styles from ChemDraw (Display / Display2 / Order="dative"/"hydrogen"). */
export type BondDisplay = "bold" | "dash" | "hash" | "dot" | "hollow" | "dative" | "hbond";

export type ArrowKind = "forward" | "equilibrium" | "retro" | "resonance" | "dashed";
export type ArrowHead = "full" | "half-left" | "half-right" | "none";
export interface Arrow { id: number; x1: number; y1: number; x2: number; y2: number; kind: ArrowKind;
  /** ChemDraw-style details (optional; when absent the kind decides) */
  head?: ArrowHead; tail?: ArrowHead;
  /** arrowhead style: filled (default), hollow outline or open "angle" */
  headType?: "solid" | "hollow" | "angle";
  /** arc arrows: signed sagitta in bond units (+ = bulges to the left of tail→head on screen) */
  bend?: number;
  /** arrowhead size relative to the line width (ChemDraw HeadSize/CenterSize/Width ÷ 100) */
  headLen?: number; headCenter?: number; headWidth?: number;
  line?: "dashed" | "bold";
  /** crossed-out ("failed") arrow; true = cross */
  nogo?: boolean | "cross" | "hash";
  color?: string }
export interface Plus { id: number; x: number; y: number }
export interface TextItem { id: number; x: number; y: number; text: string;
  /** text uses <sub>/<sup>/<b>/<i>, _x / ^x and auto formula subscripts (exports only) */
  rich?: boolean; size?: number; bold?: boolean;
  /** rich text without automatic formula subscripts (exactly as ChemDraw had it) */
  noAuto?: boolean;
  /** horizontal anchor: x is the left edge / centre / right edge (default centre) */
  align?: "left" | "center" | "right";
  color?: string; font?: string; italic?: boolean;
  /** line pitch in font sizes (ChemDraw "auto" ≈ 1.2, "variable" ≈ 1.06) */
  lineHeight?: number;
  /** clockwise rotation in degrees about the first line's baseline anchor (ChemDraw RotationAngle) */
  rotate?: number }

/** A picture from a ChemDraw <embeddedobject>, as a data: URL, placed in its box (bond units). */
export interface EmbeddedImage { x1: number; y1: number; x2: number; y2: number; href: string; z?: number }

/** Non-chemical drawing objects from ChemDraw (brackets, boxes, ovals, lines, symbols). */
export interface Shape {
  id: number;
  kind: "line" | "rect" | "oval" | "bracket" | "symbol";
  x1: number; y1: number; x2: number; y2: number;
  /** bracket: round | square | curly, pair or single side; symbol: plus | minus | circleplus | circleminus | radical | lonepair */
  sub?: string;
  pair?: boolean;
  dashed?: boolean; bold?: boolean; filled?: boolean; rounded?: boolean; shadow?: boolean;
  /** solid fill in the shape's colour (ChemDraw "Filled"); `filled` alone is a light shade */
  solid?: boolean;
  /** rounded-corner radius in bond units */
  corner?: number;
  /** ChemDraw drawing order */
  z?: number;
  color?: string;
}

/** ChemDraw "coloured molecular area": a filled polygon (usually a ring) behind the bonds. */
export interface Area { bonds: number[]; color: string }

/** ChemDraw document style (all lengths in points, BondSpacing in % of the bond length). */
export interface DocStyle {
  bondLength: number; lineWidth: number; boldWidth: number; hashSpacing: number; marginWidth: number; bondSpacing: number;
  labelSize: number; captionSize: number; labelFont?: string; captionFont?: string;
}

export interface ChemDoc {
  atoms: Atom[];
  bonds: Bond[];
  arrows: Arrow[];
  pluses: Plus[];
  texts: TextItem[];
  nextId: number;
  /** drawing objects (ChemDraw graphics) — rendered, kept on export, not edited */
  shapes?: Shape[];
  /** filled ring/region highlights (ChemDraw ColoredMolecularArea) */
  areas?: Area[];
  /** pictures embedded in a ChemDraw file (shown only; the file keeps the original object) */
  images?: EmbeddedImage[];
  /** export-only frames (e.g. synthesis-plan groups), written to CDXML as rounded dashed boxes */
  frames?: Frame[];
  /** document style read from a ChemDraw file; makes the renderer use its exact proportions */
  style?: DocStyle;
  /** where this drawing came from, when it was read from CDXML: lets the writer keep everything untouched exactly as ChemDraw wrote it */
  cdxmlSource?: CdxmlSource;
}

/** Decorative rounded frame (synthesis-plan groups), bond-length units. */
export interface Frame { x1: number; y1: number; x2: number; y2: number; color?: string; title?: string }

/**
 * One top-level object of the original CDXML page, in document order.
 * "tracked": made our atoms/bonds/texts/arrows/pluses/shapes — written back verbatim while they are unchanged;
 * "raw": something we do not edit (tables, curves, images…) — always written back verbatim;
 * "scheme": reaction bookkeeping that refers to object ids — kept only while nothing changed;
 * "superseded": the old-style twin of an arrow — kept together with its arrow.
 */
export interface CdxmlObject {
  kind: "tracked" | "raw" | "scheme" | "superseded";
  xml: string;
  origId?: string;
  ref?: string;
  atoms?: number[]; bonds?: number[]; texts?: number[]; arrows?: number[]; pluses?: number[]; shapes?: number[];
  sig?: string;
}
export interface CdxmlSource { head: string; pageOpen: string; tail: string; bl: number; maxId: number; objects: CdxmlObject[] }

export function emptyDoc(): ChemDoc {
  return { atoms: [], bonds: [], arrows: [], pluses: [], texts: [], nextId: 1 };
}

export function cloneDoc(d: ChemDoc): ChemDoc {
  return JSON.parse(JSON.stringify(d)) as ChemDoc;
}

export function newId(d: ChemDoc): number {
  return d.nextId++;
}

export function addAtom(d: ChemDoc, el: string, x: number, y: number, extra: Partial<Atom> = {}): Atom {
  const a: Atom = { id: newId(d), el, x, y, charge: 0, ...extra };
  d.atoms.push(a);
  return a;
}

export function addBond(d: ChemDoc, a: number, b: number, order = 1, stereo: BondStereo = 0): Bond | null {
  if (a === b) return null;
  const ex = findBond(d, a, b);
  if (ex) return ex;
  const bond: Bond = { id: newId(d), a, b, order, stereo };
  d.bonds.push(bond);
  return bond;
}

export function getAtom(d: ChemDoc, id: number): Atom | undefined {
  return d.atoms.find((a) => a.id === id);
}

export function findBond(d: ChemDoc, a: number, b: number): Bond | undefined {
  return d.bonds.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
}

export function removeAtom(d: ChemDoc, id: number) {
  d.atoms = d.atoms.filter((a) => a.id !== id);
  d.bonds = d.bonds.filter((b) => b.a !== id && b.b !== id);
}

export function removeBond(d: ChemDoc, id: number) {
  d.bonds = d.bonds.filter((b) => b.id !== id);
}

/** Fast lookup structures (rebuild after mutations). */
export interface Graph {
  atomById: Map<number, Atom>;
  index: Map<number, number>;
  adj: Map<number, Array<{ nb: number; bond: Bond }>>;
}

export function buildGraph(d: ChemDoc): Graph {
  const atomById = new Map<number, Atom>();
  const index = new Map<number, number>();
  const adj = new Map<number, Array<{ nb: number; bond: Bond }>>();
  d.atoms.forEach((a, i) => {
    atomById.set(a.id, a);
    index.set(a.id, i);
    adj.set(a.id, []);
  });
  for (const b of d.bonds) {
    if (!adj.has(b.a) || !adj.has(b.b)) continue;
    adj.get(b.a)!.push({ nb: b.b, bond: b });
    adj.get(b.b)!.push({ nb: b.a, bond: b });
  }
  return { atomById, index, adj };
}

/**
 * What a bond uses of the valence of one of its atoms. A donor bond (disp "dative", drawn from `a` to `b`) takes
 * nothing from the donor; the receiver pays, except boron and aluminium, which have a free place for it, and an
 * oxygen or sulfur that gets its second pair this way (R3N→O). A hydrogen bond uses nothing.
 */
export function valenceShare(g: Graph, bond: Bond, id: number): number {
  if (!bond.disp || bond.order !== 1) return bond.order;
  if (bond.disp === "hbond") return 0;
  if (bond.disp !== "dative") return 1;
  if (bond.a === id) return 0;
  const to = g.atomById.get(id);
  if (to?.el === "B" || to?.el === "Al") return 0;
  return (to?.el === "O" || to?.el === "S") && !to.charge ? 2 : 1;
}

export function bondOrderSum(g: Graph, id: number): number {
  let s = 0;
  for (const { bond } of g.adj.get(id) ?? []) s += bond.order === 4 ? 1.5 : valenceShare(g, bond, id);
  return Math.round(s);
}

export function hydrogenCount(g: Graph, a: Atom): number {
  if (a.hCount !== undefined) return a.hCount;
  if (a.label || a.el === "*") return 0;
  return implicitHydrogens(a.el, a.charge, bondOrderSum(g, a.id), a.radical ?? 0);
}

export function isOverValent(g: Graph, a: Atom): boolean {
  if (a.label || a.el === "*") return false;
  const max = maxValence(a.el, a.charge);
  if (max === null) return false;
  return bondOrderSum(g, a.id) + (a.hCount ?? 0) > max;
}

/** Connected components of atom ids. */
export function components(d: ChemDoc, g = buildGraph(d)): number[][] {
  const seen = new Set<number>();
  const out: number[][] = [];
  for (const a of d.atoms) {
    if (seen.has(a.id)) continue;
    const comp: number[] = [];
    const stack = [a.id];
    seen.add(a.id);
    while (stack.length) {
      const u = stack.pop()!;
      comp.push(u);
      for (const { nb } of g.adj.get(u)!) if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
    }
    out.push(comp);
  }
  return out;
}

export function docBBox(d: ChemDoc, ids?: Set<number>) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const take = (x: number, y: number) => {
    if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  };
  for (const a of d.atoms) if (!ids || ids.has(a.id)) take(a.x, a.y);
  for (const r of d.arrows) if (!ids || ids.has(r.id)) { take(r.x1, r.y1); take(r.x2, r.y2); }
  for (const p of d.pluses) if (!ids || ids.has(p.id)) take(p.x, p.y);
  for (const t of d.texts) if (!ids || ids.has(t.id)) { take(t.x - 0.3 * t.text.length * 0.5, t.y - 0.4); take(t.x + 0.3 * t.text.length * 0.5, t.y + 0.4); }
  for (const s of d.shapes ?? []) if (!ids || ids.has(s.id)) { take(s.x1, s.y1); take(s.x2, s.y2); }
  if (minX === Infinity) return { minX: 0, minY: 0, maxX: 0, maxY: 0, w: 0, h: 0 };
  return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
}

export function translateDoc(d: ChemDoc, dx: number, dy: number, ids?: Set<number>) {
  for (const a of d.atoms) if (!ids || ids.has(a.id)) { a.x += dx; a.y += dy; }
  for (const r of d.arrows) if (!ids || ids.has(r.id)) { r.x1 += dx; r.y1 += dy; r.x2 += dx; r.y2 += dy; }
  for (const p of d.pluses) if (!ids || ids.has(p.id)) { p.x += dx; p.y += dy; }
  for (const t of d.texts) if (!ids || ids.has(t.id)) { t.x += dx; t.y += dy; }
  for (const s of d.shapes ?? []) if (!ids || ids.has(s.id)) { s.x1 += dx; s.y1 += dy; s.x2 += dx; s.y2 += dy; }
}

/** Append all objects of src into dst (ids remapped). Returns map old->new. */
export function mergeInto(dst: ChemDoc, src: ChemDoc): Map<number, number> {
  const map = new Map<number, number>();
  if (src.style && !dst.style && isEmpty(dst)) dst.style = { ...src.style };
  for (const a of src.atoms) {
    const n = { ...a, id: newId(dst) };
    if (a.chiral) n.chiral = { tag: a.chiral.tag, order: a.chiral.order.slice() };
    map.set(a.id, n.id);
    dst.atoms.push(n);
  }
  for (const b of src.bonds) {
    const n: Bond = { ...b, id: newId(dst), a: map.get(b.a)!, b: map.get(b.b)! };
    if (b.ez) n.ez = { ra: map.get(b.ez.ra) ?? b.ez.ra, rb: map.get(b.ez.rb) ?? b.ez.rb, cis: b.ez.cis };
    map.set(b.id, n.id);
    dst.bonds.push(n);
  }
  for (const r of src.arrows) { const n = { ...r, id: newId(dst) }; map.set(r.id, n.id); dst.arrows.push(n); }
  for (const p of src.pluses) { const n = { ...p, id: newId(dst) }; map.set(p.id, n.id); dst.pluses.push(n); }
  for (const t of src.texts) { const n = { ...t, id: newId(dst) }; map.set(t.id, n.id); dst.texts.push(n); }
  for (const s of src.shapes ?? []) { const n = { ...s, id: newId(dst) }; map.set(s.id, n.id); (dst.shapes ??= []).push(n); }
  // remap chirality orders
  for (const a of src.atoms) {
    const na = dst.atoms.find((x) => x.id === map.get(a.id));
    if (na?.chiral) na.chiral.order = na.chiral.order.map((o) => (o < 0 ? o : map.get(o) ?? o));
  }
  return map;
}

export function isEmpty(d: ChemDoc) {
  return !d.atoms.length && !d.arrows.length && !d.texts.length && !d.pluses.length && !(d.shapes ?? []).length;
}

// ---------- native (lossless) serialisation ----------

interface NativeAtom { e: string; x: number; y: number; c?: number; i?: number; h?: number; r?: number; l?: string; x2?: string; m?: number; ox?: string; k?: string; g?: string }
/** [atomIndexA, atomIndexB, order, stereo?, doublePos?, look?, colour?, band?] (look: place in LOOKS, from 1) */
type NativeBond = Array<number | string>;
const LOOKS: BondDisplay[] = ["bold", "dash", "hash", "dot", "hollow", "dative", "hbond"];
interface NativeDoc {
  v?: number; a?: NativeAtom[]; b?: NativeBond[];
  ar?: Array<[number, number, number, number, ArrowKind?]>; p?: Array<[number, number]>; t?: Array<[number, number, string]>;
  /** filled rings: places of the bonds, colour */
  f?: Array<[number[], string]>;
  /** look of the texts: [place, colour, 1 = bold, 1 = starts at x] */
  tl?: Array<[number, string, number, number]>;
}

export function toNative(d: ChemDoc): string {
  const idx = new Map<number, number>();
  d.atoms.forEach((a, i) => idx.set(a.id, i));
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const out: NativeDoc = {
    v: 1,
    a: d.atoms.map((a) => {
      const o: NativeAtom = { e: a.el, x: r(a.x), y: r(a.y) };
      if (a.charge) o.c = a.charge;
      if (a.isotope) o.i = a.isotope;
      if (a.hCount !== undefined) o.h = a.hCount;
      if (a.radical) o.r = a.radical;
      if (a.label) o.l = a.label;
      if (a.expand) o.x2 = a.expand;
      if (a.map) o.m = a.map;
      if (a.oxid) o.ox = a.oxid;
      if (a.color) o.k = a.color;
      if (a.highlight) o.g = a.highlight;
      return o;
    }),
    b: d.bonds.map((b) => {
      const o: NativeBond = [idx.get(b.a) ?? 0, idx.get(b.b) ?? 0, b.order];
      if (b.color || b.highlight) o.push(b.stereo, b.dbl ?? 0, b.disp ? LOOKS.indexOf(b.disp) + 1 : 0, b.color ?? "", b.highlight ?? "");
      else if (b.disp) o.push(b.stereo, b.dbl ?? 0, LOOKS.indexOf(b.disp) + 1);
      else if (b.dbl) o.push(b.stereo, b.dbl);
      else if (b.stereo) o.push(b.stereo);
      return o;
    }),
  };
  if (d.arrows.length) out.ar = d.arrows.map((a): [number, number, number, number, ArrowKind] => [r(a.x1), r(a.y1), r(a.x2), r(a.y2), a.kind]);
  if (d.pluses.length) out.p = d.pluses.map((p): [number, number] => [r(p.x), r(p.y)]);
  if (d.texts.length) out.t = d.texts.map((t): [number, number, string] => [r(t.x), r(t.y), t.text]);
  const looks = d.texts.flatMap((t, i): Array<[number, string, number, number]> => (t.color ? [[i, t.color, t.bold ? 1 : 0, t.align === "left" ? 1 : 0]] : []));
  if (looks.length) out.tl = looks;
  if (d.areas?.length) { const at = new Map(d.bonds.map((b, i) => [b.id, i])); out.f = d.areas.filter((r) => r.bonds.every((b) => at.has(b))).map((r): [number[], string] => [r.bonds.map((b) => at.get(b)!), r.color]); }
  return JSON.stringify(out);
}

export function fromNative(s: string): ChemDoc {
  const o = JSON.parse(s) as NativeDoc;
  const d = emptyDoc();
  const ids: number[] = [];
  for (const a of o.a ?? []) {
    const at = addAtom(d, a.e, a.x, a.y, { charge: a.c ?? 0 });
    if (a.i) at.isotope = a.i;
    if (a.h !== undefined) at.hCount = a.h;
    if (a.r) at.radical = a.r;
    if (a.l) at.label = a.l;
    if (a.x2) at.expand = a.x2;
    if (a.m) at.map = a.m;
    if (a.ox) at.oxid = a.ox;
    if (a.k) at.color = a.k;
    if (a.g) at.highlight = a.g;
    ids.push(at.id);
  }
  const drawn: number[] = [];
  for (const b of o.b ?? []) {
    const bd = addBond(d, ids[b[0] as number], ids[b[1] as number], b[2] as number, (b[3] ?? 0) as BondStereo);
    drawn.push(bd?.id ?? -1);
    if (bd && b[4]) bd.dbl = b[4] as DoublePos;
    if (bd && b[5]) bd.disp = LOOKS[(b[5] as number) - 1];
    if (bd && b[6]) bd.color = String(b[6]);
    if (bd && b[7]) bd.highlight = String(b[7]);
  }
  for (const a of o.ar ?? []) d.arrows.push({ id: newId(d), x1: a[0], y1: a[1], x2: a[2], y2: a[3], kind: a[4] ?? "forward" });
  for (const p of o.p ?? []) d.pluses.push({ id: newId(d), x: p[0], y: p[1] });
  for (const t of o.t ?? []) d.texts.push({ id: newId(d), x: t[0], y: t[1], text: t[2] });
  for (const [i, color, bold, start] of o.tl ?? []) { const t = d.texts[i]; if (t) { t.color = color; if (bold) t.bold = true; if (start) t.align = "left"; } }
  if (o.f?.length) d.areas = o.f.map(([list, color]) => ({ bonds: list.map((i) => drawn[i]), color }));
  return d;
}

/** Remove explicit hydrogens on carbon (plain H, single bond, no stereo/isotope) — for clean previews. */
export function stripCarbonHydrogens(d: ChemDoc): ChemDoc {
  const byId = new Map(d.atoms.map((a) => [a.id, a]));
  const drop = new Set<number>();
  for (const h of d.atoms) {
    if (h.el !== "H" || h.isotope || h.charge || h.label) continue;
    const bs = d.bonds.filter((b) => b.a === h.id || b.b === h.id);
    if (bs.length !== 1 || bs[0].order !== 1 || bs[0].stereo) continue;
    const other = byId.get(bs[0].a === h.id ? bs[0].b : bs[0].a);
    if (other && other.el === "C") drop.add(h.id);
  }
  if (!drop.size) return d;
  d.atoms = d.atoms.filter((a) => !drop.has(a.id));
  d.bonds = d.bonds.filter((b) => !drop.has(b.a) && !drop.has(b.b));
  return d;
}
