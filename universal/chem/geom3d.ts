// A 3D shape for a structure that was drawn in 2D: no force-field library, no network, no RDKit.
//
// The drawing is read as a graph (implicit hydrogens become real atoms), every atom is given a shape from its
// bonds (linear, trigonal, bent, tetrahedral), and a small energy is taken downhill from a start guess that keeps
// the drawing's own layout: bond lengths, 1-3 distances from the target angle, flat sp2 centres and flat rings,
// a 1-4 distance for each drawn cis/trans double bond, a signed volume for each wedge-defined stereocentre, and a
// least distance between atoms that are not bonded. Saturated six-rings start as a chair, five-rings as an envelope.
//
// Everything here is deterministic: the same drawing always gives the same model. The result is a preview of one
// plausible conformation, not the lowest-energy one, not an experimental structure and not a docking pose.
// check3D() verifies the final numbers (lengths, clashes, stereocentres, double-bond sides) independently of the solver.

import { Atom, ChemDoc, Graph, buildGraph, components, hydrogenCount } from "./model";
import { expandAbbreviations } from "./abbrev";
import { findRings, perceiveAromaticity, RingInfo } from "./rings";
import { parityFromDrawing } from "./stereo";

export interface Atom3 {
  el: string;
  x: number; y: number; z: number;
  charge: number;
  /** unpaired electrons */
  radical?: number;
  /** atom id in the drawing, or null for a hydrogen this module added */
  from: number | null;
  /** label shown instead of the element (R, Ar …) */
  label?: string;
  /** true for an added hydrogen */
  added?: boolean;
}
/** `gives`: a donor bond, from atom `a` to the metal `b` */
export interface Bond3 { a: number; b: number; order: number; arom?: boolean; gives?: boolean }
export interface Model3D {
  atoms: Atom3[];
  bonds: Bond3[];
  /** how far the solver got: "ok" = every check passed, "rough" = delivered with the problems in `issues` */
  quality: "ok" | "rough";
  issues: string[];
  /** largest extent in Å, for the camera */
  radius: number;
  /** true when the coordinates come from a file (src/chem/coords3d.ts) and are not an estimate */
  given?: boolean;
  /** kcal/mol, when the shape was optimized with MMFF94 */
  energy?: number;
  /** what the energy and the shape come from, when it is not MMFF94 */
  method?: string;
  /** what the reader should know about a file: water left out, disorder … */
  notes?: string[];
}

export const MAX_3D_ATOMS = 400;

/** Covalent radii in Å (Cordero et al., Dalton Trans. 2008, 2832; single-bond values). */
const COV: Record<string, number> = {
  H: 0.31, B: 0.84, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, Br: 1.2, I: 1.39,
  Se: 1.2, As: 1.19, Te: 1.38, Li: 1.28, Na: 1.66, K: 2.03, Mg: 1.41, Ca: 1.76, Al: 1.21, Zn: 1.22, Fe: 1.32,
  Cu: 1.32, Ni: 1.24, Co: 1.26, Mn: 1.39, Pd: 1.39, Pt: 1.36, Ru: 1.46, Rh: 1.42, Ir: 1.41, Ag: 1.45, Au: 1.36,
  Sn: 1.39, Ti: 1.6, Cr: 1.39, Mo: 1.54, W: 1.62, V: 1.53, Hg: 1.32, Pb: 1.46, Bi: 1.48, Ge: 1.2, Sb: 1.39,
};
/** van der Waals radii in Å (Bondi 1964; Alvarez 2013 where Bondi has none) — only for the least distance apart. */
const VDW: Record<string, number> = {
  H: 1.1, B: 1.8, C: 1.7, N: 1.55, O: 1.52, F: 1.47, Si: 2.1, P: 1.8, S: 1.8, Cl: 1.75, Br: 1.85, I: 1.98,
  Se: 1.9, As: 1.85, Li: 1.82, Na: 2.27, K: 2.75, Mg: 1.73, Ca: 2.31, Al: 1.84, Zn: 1.39, Fe: 2.04, Cu: 1.4,
  Ni: 1.63, Co: 2.0, Mn: 2.05, Pd: 1.63, Pt: 1.75, Ag: 1.72, Au: 1.66, Sn: 2.17, Hg: 1.55, Pb: 2.02,
};
const cov = (el: string) => COV[el] ?? 1.3;
/** Covalent radius in Å, for finding the bonds of a file that lists only atoms. Heavy metals without an entry count as 1.5 Å. */
export const covalentRadius = (el: string) => COV[el] ?? 1.5;
const vdw = (el: string) => VDW[el] ?? 1.9;

/** Bond length in Å: sum of covalent radii, shortened for higher bond orders (about the usual values: C–C 1.53, C=C 1.34, C≡C 1.21, aromatic C–C 1.39). */
function bondLength(ea: string, eb: string, order: number): number {
  const sum = cov(ea) + cov(eb);
  const f = order >= 3 ? 0.79 : order === 2 ? 0.875 : order === 1.5 ? 0.915 : 1;
  return sum * f;
}

type Shape = "lin" | "tri" | "bent" | "tet";
const ANGLE: Record<Shape, number> = { lin: 180, tri: 120, bent: 104.5, tet: 109.47 };
const rad = (d: number) => (d * Math.PI) / 180;

interface Node { el: string; shape: Shape; flat: boolean; nb: number[] }

/** One number for a pair of atoms, as a key into a Map. */
const key = (i: number, j: number) => (i < j ? i * 100000 + j : j * 100000 + i);

interface Springs {
  /** i, j, target length, weight */
  pair: Float64Array;
  /** quadruple volumes: i, j, k, l, target (0 = flat), sign (0 = either), weight */
  vol: Float64Array;
  /** pairs with a least distance only: i, j, least, weight */
  push: Float64Array;
}

/** Everything the solver needs about one set of atoms. */
interface Setup {
  n: number;
  el: string[];
  node: Node[];
  bonds: Bond3[];
  springs: Springs;
  /** 2D start positions (Å, y already up), or null for an atom the drawing does not place */
  flat: Array<[number, number] | null>;
  rings: number[][];
  parent: number[];
  /** how many bonds apart, up to 3 (for the least-distance pairs) */
  near: Set<number>;
}

// --------------------------------------------------------------------------------------------- reading the drawing

function shapeOf(el: string, order: number[], charge: number, arom: boolean, hs: number, conj: boolean): Shape {
  const heavy = order.length, max = order.length ? Math.max(...order) : 0;
  const both = order.filter((o) => o === 2).length;
  if (arom) return "tri";                                   // a ring atom of an aromatic ring is always flat
  if ((max >= 3 || both >= 2) && heavy + hs <= 2) return "lin"; // alkyne, nitrile, allene, CO2 — only with two neighbours
  if (both >= 2 && heavy + hs >= 4) return "tet";             // sulfone, sulfonamide, phosphate: still tetrahedral
  // sulfoxide, phosphine oxide, phosphate ester: not flat, in spite of the double bond
  if (max === 2 && (((el === "S" || el === "Se") && heavy + hs === 3 && both === 1) || (heavy + hs === 4 && el !== "C"))) return "tet";
  if (max === 2 || (el === "C" && charge > 0 && heavy + hs <= 3)) return "tri";
  // an amine or an ether next to a C=O or a ring is flattened by conjugation (amide, aniline, ester)
  if (conj && el === "N" && charge === 0 && heavy + hs === 3) return "tri";
  if ((el === "O" || el === "S" || el === "Se") && heavy + hs <= 2 && charge <= 0) return "bent";
  if (el === "N" && charge === 0 && heavy + hs === 3) return "tet"; // pyramidal, about 107 degrees
  return "tet";
}

/**
 * Atoms, bonds and restraints of one drawing. Hydrogens the drawing leaves implicit become real atoms here; they
 * are never written back into the drawing.
 */
function setup(doc: ChemDoc, only: Set<number> | null): Setup {
  const g = buildGraph(doc);
  const ri: RingInfo = findRings(doc, g);
  const ar = perceiveAromaticity(doc, g, ri);
  const keep = (a: Atom) => !only || only.has(a.id);
  const atoms = doc.atoms.filter(keep);
  const index = new Map<number, number>();
  const el: string[] = [], node: Node[] = [], flat: Array<[number, number] | null> = [], parent: number[] = [];
  atoms.forEach((a) => { index.set(a.id, el.length); el.push(a.el === "*" ? "C" : a.el); flat.push([a.x, -a.y]); parent.push(-1); node.push({ el: a.el, shape: "tet", flat: false, nb: [] }); });
  const bonds: Bond3[] = [];
  for (const b of doc.bonds) {
    const i = index.get(b.a), j = index.get(b.b);
    if (i === undefined || j === undefined || b.disp === "hbond") continue;
    const arom = b.order === 4 || ar.aromBonds.has(b.id);
    bonds.push({ a: i, b: j, order: arom ? 1.5 : Math.min(3, Math.max(1, b.order)), arom, ...(b.disp === "dative" && b.order === 1 ? { gives: true } : {}) });
  }
  // each atom's shape, from the bonds it has in the drawing
  const ordersOf = (i: number) => bonds.filter((b) => b.a === i || b.b === i).map((b) => b.order);
  const nbOf = (i: number) => bonds.filter((b) => b.a === i || b.b === i).map((b) => (b.a === i ? b.b : b.a));
  atoms.forEach((a, i) => {
    const arom = ar.aromAtoms.has(a.id);
    const hs = hydrogenCount(g, a);
    // conjugation: a neighbour that is aromatic or carries a double bond pulls this atom flat (amide, aniline)
    const conj = nbOf(i).some((j) => {
      const aj = atoms[j];
      return (aj !== undefined && ar.aromAtoms.has(aj.id)) || ordersOf(j).some((o) => o >= 1.5);
    });
    const sh = shapeOf(el[i], ordersOf(i), a.charge, arom, hs, conj);
    node[i] = { el: el[i], shape: sh, flat: sh === "tri" || arom, nb: [] };
  });
  // implicit hydrogens become atoms (they decide how a ring or a chain really sits)
  const added: Array<{ on: number }> = [];
  atoms.forEach((a, i) => {
    if (a.label || a.el === "*") return;
    const h = hydrogenCount(g, a);
    for (let k = 0; k < h && el.length < MAX_3D_ATOMS; k++) added.push({ on: i });
  });
  for (const { on } of added) {
    const i = el.length;
    el.push("H"); flat.push(null); parent.push(on);
    node.push({ el: "H", shape: "tet", flat: false, nb: [] });
    bonds.push({ a: on, b: i, order: 1 });
  }
  const n = el.length;
  for (const b of bonds) { node[b.a].nb.push(b.b); node[b.b].nb.push(b.a); }
  const rings = ri.rings.map((r) => r.map((id) => index.get(id)).filter((x): x is number => x !== undefined)).filter((r) => r.length >= 3);
  const charges = atoms.map((a) => a.charge);
  const s: Setup = { n, el, node, bonds, flat, rings, parent, near: new Set(), springs: { pair: new Float64Array(0), vol: new Float64Array(0), push: new Float64Array(0) } };
  s.springs = restraints(s, doc, g, ri, index, charges);
  return s;
}

const HALOGEN = new Set(["F", "Cl", "Br", "I"]);

/** Bond lengths, 1-3 distances, flat centres and rings, drawn cis/trans, wedge stereo, least distances. */
function restraints(s: Setup, doc: ChemDoc, g: Graph, ri: RingInfo, index: Map<number, number>, charges: number[]): Springs {
  const { n, el, node, bonds, rings } = s;
  const pair: number[] = [], vol: number[] = [], push: number[] = [];
  const len = new Map<number, number>();
  const ringOf = (i: number, j: number) => rings.find((r) => r.includes(i) && r.includes(j));
  for (const b of bonds) {
    const L = bondLength(el[b.a], el[b.b], b.order);
    len.set(key(b.a, b.b), L);
    // a bond to hydrogen has nothing else holding it, so it is kept stiffest of all
    pair.push(b.a, b.b, L, el[b.a] === "H" || el[b.b] === "H" ? 4 : 2.5);
    s.near.add(key(b.a, b.b));
  }
  // 1-3: the distance that gives the target angle
  for (let c = 0; c < n; c++) {
    const nb = node[c].nb;
    let angle = ANGLE[node[c].shape];
    for (let p = 0; p < nb.length; p++) for (let q = p + 1; q < nb.length; q++) {
      const i = nb[p], j = nb[q];
      const a = len.get(key(c, i))!, b = len.get(key(c, j))!;
      let th = angle;
      const small = rings.find((r) => r.length <= 5 && r.includes(c) && r.includes(i) && r.includes(j));
      if (small) th = Math.min(th, ((small.length - 2) * 180) / small.length);
      else if (nb.length === 4 && node[c].shape === "tet") th = 109.47;
      else if (nb.length === 3 && node[c].shape === "tet") th = 110.5; // one lone pair squeezes the rest a little
      pair.push(i, j, Math.sqrt(a * a + b * b - 2 * a * b * Math.cos(rad(th))), 0.45);
      s.near.add(key(i, j));
    }
    // flat centre: the three neighbours and the centre in one plane
    if (node[c].flat && nb.length === 3) vol.push(c, nb[0], nb[1], nb[2], 0, 0, 0.7);
  }
  // flat rings (aromatic or all-sp2): every four atoms in a row lie in one plane
  for (const r of rings) {
    if (r.length > 7 || !r.every((i) => node[i].flat)) continue;
    for (let k = 0; k < r.length; k++) vol.push(r[k], r[(k + 1) % r.length], r[(k + 2) % r.length], r[(k + 3) % r.length], 0, 0, 0.5);
  }
  // double bonds: the four atoms around them stay in one plane, and the drawn side is kept as a 1-4 distance
  for (const b of bonds) {
    if (b.order !== 2 && !(b.order === 1.5 && !ringOf(b.a, b.b))) continue;
    const ia = node[b.a].nb.filter((x) => x !== b.b), ib = node[b.b].nb.filter((x) => x !== b.a);
    for (const i of ia) for (const j of ib) vol.push(i, b.a, b.b, j, 0, 0, 0.45);
    if (ringOf(b.a, b.b)) continue;
    const heavy = (list: number[]) => list.filter((x) => el[x] !== "H").concat(list.filter((x) => el[x] === "H"));
    const [i] = heavy(ia), [j] = heavy(ib);
    if (i === undefined || j === undefined) continue;
    const side = drawnSide(doc, g, index, b.a, b.b, i, j);
    if (side === 0) continue;
    const a = len.get(key(i, b.a))!, m = len.get(key(b.a, b.b))!, c = len.get(key(b.b, j))!;
    const ta = rad(ANGLE[node[b.a].shape]), tb = rad(ANGLE[node[b.b].shape]);
    const x = a * Math.sin(Math.PI - ta), y = c * Math.sin(Math.PI - tb);
    const base = m - a * Math.cos(ta) - c * Math.cos(tb);
    // cis (side = +1): the two ends are on one side, so their distance is the short one
    const d = Math.sqrt(base * base + (side > 0 ? (x - y) * (x - y) : (x + y) * (x + y)));
    pair.push(i, j, d, 0.5);
    s.near.add(key(i, j));
  }
  // stereocentres: the hand the wedges draw, as a signed volume
  for (const a of doc.atoms) {
    const c = index.get(a.id);
    if (c === undefined || node[c].shape !== "tet") continue;
    const nb = node[c].nb, sign = drawnHand(g, index, a, nb);
    if (!sign) continue;
    // with four neighbours every three of them have their hand; one alone would let the fourth sit on the wrong side
    for (let leave = nb.length - 1; leave >= (nb.length === 4 ? 0 : nb.length - 1); leave--) {
      const ids = nb.length === 4 ? nb.filter((_, k) => k !== leave) : nb.slice(0, 3);
      const target = 0.38 * ids.reduce((t, i) => t * (len.get(key(c, i)) ?? 1.1), 1);
      vol.push(c, ids[0], ids[1], ids[2], target, leave % 2 || nb.length < 4 ? sign : -sign, 1);
    }
  }
  // atoms that are not bonded and not 1-3/1-4: keep them apart
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (s.near.has(key(i, j))) continue;
    if (node[i].nb.some((x) => node[j].nb.includes(x))) continue;
    const oneFour = node[i].nb.some((x) => node[j].nb.some((y) => x === y || node[x].nb.includes(y)));
    // two halogens on neighbouring carbons keep their distance (dibromides)
    const least = 0.78 * (vdw(el[i]) + vdw(el[j])) * (oneFour ? (HALOGEN.has(el[i]) && HALOGEN.has(el[j]) ? 1.09 : 0.86) : 1);
    push.push(i, j, least, oneFour ? 0.3 : 0.45);
  }
  void charges;
  return { pair: Float64Array.from(pair), vol: Float64Array.from(vol), push: Float64Array.from(push) };
}

/** +1 when i and j are drawn on the same side of the double bond a=b, -1 opposite, 0 when the drawing cannot say. */
function drawnSide(doc: ChemDoc, g: Graph, index: Map<number, number>, a: number, b: number, i: number, j: number): number {
  const id = (x: number) => [...index.entries()].find(([, v]) => v === x)?.[0];
  const A = id(a), B = id(b), I = id(i), J = id(j);
  if (A === undefined || B === undefined || I === undefined || J === undefined) return 0;
  const P = g.atomById.get(A), Q = g.atomById.get(B), R = g.atomById.get(I), S = g.atomById.get(J);
  if (!P || !Q || !R || !S) return 0;
  const dx = Q.x - P.x, dy = Q.y - P.y;
  const s1 = dx * (R.y - P.y) - dy * (R.x - P.x);
  const s2 = dx * (S.y - P.y) - dy * (S.x - P.x);
  if (Math.abs(s1) < 1e-6 || Math.abs(s2) < 1e-6) return 0;
  void doc;
  return s1 * s2 > 0 ? 1 : -1;
}

/**
 * The hand of a stereocentre as the wedges draw it: the sign that (c-n1)·((n2-n1)×(n3-n1)) must have, with the
 * neighbours in the order the solver uses. 0 when the drawing marks no wedge at this centre. All neighbours count:
 * the wedge can sit on the fourth one.
 */
function drawnHand(g: Graph, index: Map<number, number>, a: Atom, nb: number[]): number {
  if (!g.adj.get(a.id)!.some(({ bond }) => bond.a === a.id && (bond.stereo === 1 || bond.stereo === 6))) return 0;
  const idOf = new Map([...index.entries()].map(([id, i]) => [i, id]));
  const tag = parityFromDrawing(g, a, nb.map((i) => idOf.get(i) ?? -1)); // -1: an added hydrogen
  return tag === "@@" ? 1 : tag === "@" ? -1 : 0;
}

// --------------------------------------------------------------------------------------------- the start guess

/** A small deterministic generator, so the same drawing always gives the same model. */
function random(seed: number) {
  let s = (seed * 1103515245 + 12345) >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296 - 0.5; };
}

function startPoints(s: Setup, trial: number): Float64Array {
  const { n, flat, node, rings, el, parent } = s;
  const p = new Float64Array(3 * n);
  const rnd = random(trial * 7919 + 17);
  // the drawing's own layout, scaled so that its median bond matches the target length
  const drawn = s.springs.pair;
  let scale = 1.5;
  const spans: number[] = [];
  for (const b of s.bonds) {
    const A = flat[b.a], B = flat[b.b];
    if (A && B) spans.push(Math.hypot(A[0] - B[0], A[1] - B[1]));
  }
  spans.sort((a, b) => a - b);
  const median = spans.length ? spans[spans.length >> 1] : 0;
  if (median > 1e-6) {
    let want = 0, count = 0;
    for (let k = 0; k < drawn.length; k += 4) { want += drawn[k + 2]; count++; }
    scale = count ? want / count / median : 1.5;
  }
  for (let i = 0; i < n; i++) {
    const f = flat[i];
    if (f) { p[3 * i] = f[0] * scale; p[3 * i + 1] = f[1] * scale; p[3 * i + 2] = node[i].flat ? 0 : rnd() * (trial ? 0.9 : 0.5); }
  }
  // a saturated six-ring starts as a chair, a five-ring as an envelope: the drawing gives no depth for them.
  // Fused rings share atoms, so only the first ring of a cage is puckered; the rest follow during the relaxing.
  const puckered = new Set<number>();
  for (const r of rings) {
    if (r.some((i) => node[i].flat || puckered.has(i))) continue;
    if (r.length === 6) { const way = trial % 2 ? -1 : 1; r.forEach((i, k) => { p[3 * i + 2] = way * (k % 2 ? -0.26 : 0.26); }); }
    else if (r.length === 5) r.forEach((i, k) => { p[3 * i + 2] = k === trial % 5 ? 0.45 : 0; });
    else continue;
    r.forEach((i) => puckered.add(i));
  }
  // later trials start further from the drawing, so a cage that settled wrongly gets another way out
  if (trial >= 2) {
    const spread = 0.35 * trial;
    for (let i = 0; i < n; i++) if (flat[i] && !node[i].flat) p[3 * i + 2] += rnd() * 2 * spread;
  }
  // atoms with no place in the drawing (added hydrogens) start next to the atom they hang on
  for (let i = 0; i < n; i++) {
    if (flat[i] || parent[i] < 0) continue;
    const q = parent[i];
    let vx = 0, vy = 0, vz = 0;
    for (const o of s.node[q].nb) { if (o === i || !flat[o]) continue; vx += p[3 * o] - p[3 * q]; vy += p[3 * o + 1] - p[3 * q + 1]; vz += p[3 * o + 2] - p[3 * q + 2]; }
    const L = Math.hypot(vx, vy, vz) || 1;
    const d = bondLength(el[q], "H", 1);
    p[3 * i] = p[3 * q] - (vx / L) * d + rnd() * 0.25;
    p[3 * i + 1] = p[3 * q + 1] - (vy / L) * d + rnd() * 0.25;
    p[3 * i + 2] = p[3 * q + 2] - (vz / L) * d + (node[q].flat ? 0 : rnd() * 0.6 + (i % 2 ? 0.5 : -0.5));
  }
  return p;
}

// --------------------------------------------------------------------------------------------- the solver

/**
 * The pairs that are kept apart are almost all of the work, and most of them are far apart. Only pairs closer than
 * their least distance + SKIN are looked at; the list is made again before any atom could have moved half of SKIN,
 * so the result is the same as with every pair.
 */
const SKIN = 1.5;
interface Near { list: Int32Array; count: number; moved: number }

function nearPairs(s: Setup, p: Float64Array, near: Near) {
  const { push } = s.springs;
  let n = 0;
  for (let k = 0; k < push.length; k += 4) {
    const i = 3 * push[k], j = 3 * push[k + 1], lim = push[k + 2] + SKIN;
    const dx = p[i] - p[j], dy = p[i + 1] - p[j + 1], dz = p[i + 2] - p[j + 2];
    if (dx * dx + dy * dy + dz * dz < lim * lim) near.list[n++] = k;
  }
  near.count = n; near.moved = 0;
}

/** Energy and its gradient. Every term is a simple harmonic or hinge, so the sum is smooth and the gradient exact. */
function energy(s: Setup, p: Float64Array, grad: Float64Array, near: Near): number {
  const { pair, vol, push } = s.springs;
  let e = 0;
  grad.fill(0);
  if (near.moved * 2 >= SKIN) nearPairs(s, p, near);
  for (let k = 0; k < pair.length; k += 4) {
    const i = 3 * pair[k], j = 3 * pair[k + 1], w = pair[k + 3];
    const dx = p[i] - p[j], dy = p[i + 1] - p[j + 1], dz = p[i + 2] - p[j + 2];
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-6) d = 1e-6;
    const diff = d - pair[k + 2], f = (2 * w * diff) / d;
    e += w * diff * diff;
    grad[i] += f * dx; grad[i + 1] += f * dy; grad[i + 2] += f * dz;
    grad[j] -= f * dx; grad[j + 1] -= f * dy; grad[j + 2] -= f * dz;
  }
  for (let q = 0; q < near.count; q++) {
    const k = near.list[q], i = 3 * push[k], j = 3 * push[k + 1], target = push[k + 2], w = push[k + 3];
    const dx = p[i] - p[j], dy = p[i + 1] - p[j + 1], dz = p[i + 2] - p[j + 2];
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= target * target) continue;
    let d = Math.sqrt(d2);
    if (d < 1e-6) d = 1e-6;
    const diff = d - target, f = (2 * w * diff) / d;
    e += w * diff * diff;
    grad[i] += f * dx; grad[i + 1] += f * dy; grad[i + 2] += f * dz;
    grad[j] -= f * dx; grad[j + 1] -= f * dy; grad[j + 2] -= f * dz;
  }
  // signed volume (a-b) · ((c-b) × (d-b)): 0 for a flat group, a given sign and size for a stereocentre
  for (let k = 0; k < vol.length; k += 7) {
    const a = vol[k], b = vol[k + 1], c = vol[k + 2], d = vol[k + 3], target = vol[k + 4], sign = vol[k + 5], w = vol[k + 6];
    const ux = p[3 * a] - p[3 * b], uy = p[3 * a + 1] - p[3 * b + 1], uz = p[3 * a + 2] - p[3 * b + 2];
    const vx = p[3 * c] - p[3 * b], vy = p[3 * c + 1] - p[3 * b + 1], vz = p[3 * c + 2] - p[3 * b + 2];
    const wx = p[3 * d] - p[3 * b], wy = p[3 * d + 1] - p[3 * b + 1], wz = p[3 * d + 2] - p[3 * b + 2];
    const cx = vy * wz - vz * wy, cy = vz * wx - vx * wz, cz = vx * wy - vy * wx;     // v × w   (gradient for a)
    const V = ux * cx + uy * cy + uz * cz;
    let diff: number;
    if (sign === 0) diff = V;                                   // flat
    else { const want = sign * target; diff = sign > 0 ? Math.min(0, V - want) : Math.max(0, V - want); } // hinge: only the wrong side costs
    if (diff === 0) continue;
    e += w * diff * diff;
    const f = 2 * w * diff;
    const ax = cx, ay = cy, az = cz;
    const gcx = wy * uz - wz * uy, gcy = wz * ux - wx * uz, gcz = wx * uy - wy * ux;  // w × u   (gradient for c)
    const gdx = uy * vz - uz * vy, gdy = uz * vx - ux * vz, gdz = ux * vy - uy * vx;  // u × v   (gradient for d)
    grad[3 * a] += f * ax; grad[3 * a + 1] += f * ay; grad[3 * a + 2] += f * az;
    grad[3 * c] += f * gcx; grad[3 * c + 1] += f * gcy; grad[3 * c + 2] += f * gcz;
    grad[3 * d] += f * gdx; grad[3 * d + 1] += f * gdy; grad[3 * d + 2] += f * gdz;
    grad[3 * b] -= f * (ax + gcx + gdx); grad[3 * b + 1] -= f * (ay + gcy + gdy); grad[3 * b + 2] -= f * (az + gcz + gdz);
  }
  return e;
}

/** Downhill with momentum and a step that grows while the energy falls. Deterministic, and it always stops. */
function relax(s: Setup, p: Float64Array, steps: number): number {
  const n3 = 3 * s.n;
  const grad = new Float64Array(n3), vel = new Float64Array(n3), best = new Float64Array(n3);
  const near: Near = { list: new Int32Array(s.springs.push.length / 4), count: 0, moved: SKIN };
  let e = energy(s, p, grad, near), low = e, step = 0.012;
  best.set(p);
  for (let k = 0; k < steps; k++) {
    let norm = 0;
    for (let i = 0; i < n3; i++) norm += grad[i] * grad[i];
    if (norm < 1e-12) break;
    const scale = Math.min(1, 1.6 / Math.sqrt(norm / s.n));
    for (let i = 0; i < n3; i++) { vel[i] = 0.82 * vel[i] - step * scale * grad[i]; p[i] += vel[i]; }
    let far = 0;
    for (let i = 0; i < n3; i += 3) far = Math.max(far, vel[i] * vel[i] + vel[i + 1] * vel[i + 1] + vel[i + 2] * vel[i + 2]);
    near.moved += Math.sqrt(far);
    const now = energy(s, p, grad, near);
    if (now < low) { low = now; best.set(p); step = Math.min(0.05, step * 1.07); }
    else if (now > e * 1.6) { p.set(best); vel.fill(0); step *= 0.5; e = low; near.moved = SKIN; energy(s, p, grad, near); continue; }
    else step *= 0.93;
    e = now;
    if (low < 1e-7) break;
  }
  p.set(best);
  return low;
}

// --------------------------------------------------------------------------------------------- checking the result

/** Turn the model so the molecule lies flat on the screen: widest across, next widest up, depth towards the viewer. */
function orient(p: Float64Array, n: number): number {
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < n; i++) { cx += p[3 * i]; cy += p[3 * i + 1]; cz += p[3 * i + 2]; }
  cx /= n || 1; cy /= n || 1; cz /= n || 1;
  for (let i = 0; i < n; i++) { p[3 * i] -= cx; p[3 * i + 1] -= cy; p[3 * i + 2] -= cz; }
  // covariance matrix → its axes by a few power iterations (no eigen library needed)
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    const v = [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) m[a * 3 + b] += v[a] * v[b];
  }
  const axis = (avoid: number[][]) => {
    let v = [0.577, 0.577, 0.577];
    for (let k = 0; k < 40; k++) {
      let w = [0, 1, 2].map((a) => m[a * 3] * v[0] + m[a * 3 + 1] * v[1] + m[a * 3 + 2] * v[2]);
      for (const u of avoid) { const d = w[0] * u[0] + w[1] * u[1] + w[2] * u[2]; w = w.map((x, i2) => x - d * u[i2]); }
      const L = Math.hypot(w[0], w[1], w[2]);
      if (L < 1e-9) return v;
      v = w.map((x) => x / L);
    }
    return v;
  };
  const e1 = axis([]), e2 = axis([e1]);
  const e3 = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  let radius = 0;
  for (let i = 0; i < n; i++) {
    const v = [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
    const x = v[0] * e1[0] + v[1] * e1[1] + v[2] * e1[2];
    const y = v[0] * e2[0] + v[1] * e2[1] + v[2] * e2[2];
    const z = v[0] * e3[0] + v[1] * e3[1] + v[2] * e3[2];
    p[3 * i] = x; p[3 * i + 1] = y; p[3 * i + 2] = z;
    radius = Math.max(radius, Math.hypot(x, y, z));
  }
  return radius;
}

/** The final numbers, checked on their own: lengths, overlaps, flat groups, stereocentres and double-bond sides. */
function check3D(s: Setup, p: Float64Array): string[] {
  const out: string[] = [];
  const { pair, vol, push } = s.springs;
  const dist = (i: number, j: number) => Math.hypot(p[3 * i] - p[3 * j], p[3 * i + 1] - p[3 * j + 1], p[3 * i + 2] - p[3 * j + 2]);
  for (const b of s.bonds) {
    const want = bondLength(s.el[b.a], s.el[b.b], b.order), got = dist(b.a, b.b);
    if (!Number.isFinite(got) || got < want * 0.8 || got > want * 1.2) { out.push(`bond ${s.el[b.a]}–${s.el[b.b]} is ${got.toFixed(2)} Å, not about ${want.toFixed(2)} Å`); break; }
  }
  for (let k = 0; k < push.length; k += 4) {
    if (dist(push[k], push[k + 1]) < push[k + 2] * 0.72) { out.push(`${s.el[push[k]]} and ${s.el[push[k + 1]]} are too close`); break; }
  }
  for (let k = 0; k < vol.length; k += 7) {
    const a = vol[k], b = vol[k + 1], c = vol[k + 2], d = vol[k + 3], target = vol[k + 4], sign = vol[k + 5];
    const u = [p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2]];
    const v = [p[3 * c] - p[3 * b], p[3 * c + 1] - p[3 * b + 1], p[3 * c + 2] - p[3 * b + 2]];
    const w = [p[3 * d] - p[3 * b], p[3 * d + 1] - p[3 * b + 1], p[3 * d + 2] - p[3 * b + 2]];
    const V = u[0] * (v[1] * w[2] - v[2] * w[1]) + u[1] * (v[2] * w[0] - v[0] * w[2]) + u[2] * (v[0] * w[1] - v[1] * w[0]);
    if (sign === 0) { if (Math.abs(V) > 0.55) { out.push("a flat group (double bond, aromatic ring) came out bent"); break; } }
    else if (V * sign < target * 0.45) { out.push("a stereocentre came out as its mirror image"); break; }
  }
  for (let k = 0; k < pair.length; k += 4) {
    if (pair[k + 3] !== 0.5) continue; // the cis/trans distances
    const got = dist(pair[k], pair[k + 1]);
    if (Math.abs(got - pair[k + 2]) > 0.7) { out.push("a cis or trans double bond came out on the wrong side"); break; }
  }
  return out;
}

// --------------------------------------------------------------------------------------------- the entry point

export interface Build3DOptions {
  /** only these drawing atoms (a selection); the whole drawing when left out */
  atoms?: Set<number> | null;
  /** how hard to try: more trials give a better shape and take longer */
  trials?: number;
  /** skip the first few start shapes: gives another shape of the same structure */
  first?: number;
}

/**
 * A 3D model of a drawing. Throws when the drawing has no atoms, too many, or when nothing passes the checks
 * (the message says what went wrong). Hydrogens are added here and are never written back into the drawing.
 */
export function build3D(doc: ChemDoc, o: Build3DOptions = {}): Model3D {
  const expanded = expandAbbreviations(doc);
  let only = o.atoms && o.atoms.size ? o.atoms : null;
  if (only) {
    // a selection takes the whole molecules it touches, so no bond is cut
    const g = buildGraph(expanded);
    const comps = components(expanded, g).filter((c) => c.some((id) => only!.has(id)));
    only = new Set(comps.flat());
  }
  const count = expanded.atoms.filter((a) => !only || only.has(a.id)).length;
  if (!count) throw new Error("Nothing to show in 3D — draw a structure first.");
  if (count > MAX_3D_ATOMS) throw new Error(`Too large for the 3D preview: ${count} atoms, the most is ${MAX_3D_ATOMS}.`);
  const s = setup(expanded, only);
  if (s.n > MAX_3D_ATOMS) throw new Error(`Too large for the 3D preview with its hydrogens: ${s.n} atoms.`);

  const trials = Math.max(1, Math.min(8, o.trials ?? (s.n > 120 ? 2 : s.n > 60 ? 4 : 6)));
  const steps = s.n > 150 ? 900 : s.n > 60 ? 1400 : 2000;
  let best: Float64Array | null = null, bestScore = Infinity, bestIssues: string[] = [];
  let fallback: Float64Array | null = null, fallbackScore = Infinity, fallbackIssues: string[] = [];
  for (let trial = o.first ?? 0; trial < trials + (o.first ?? 0); trial++) {
    const p = startPoints(s, trial);
    const score = relax(s, p, steps);
    const issues = check3D(s, p);
    if (!issues.length) { if (score < bestScore) { bestScore = score; best = p; bestIssues = issues; } }
    else if (score < fallbackScore) { fallbackScore = score; fallback = p; fallbackIssues = issues; }
    if (best && bestScore < 0.05) break;
  }
  const p = best ?? fallback;
  if (!p) throw new Error("Could not build a 3D shape for this structure.");
  const radius = orient(p, s.n);
  const atomIds = [...new Set(expanded.atoms.filter((a) => !only || only.has(a.id)).map((a) => a.id))];
  const atoms: Atom3[] = [];
  for (let i = 0; i < s.n; i++) {
    const drawn = i < atomIds.length ? expanded.atoms.find((a) => a.id === atomIds[i]) : undefined;
    atoms.push({
      el: s.el[i], x: p[3 * i], y: p[3 * i + 1], z: p[3 * i + 2],
      charge: drawn?.charge ?? 0, ...(drawn?.radical ? { radical: drawn.radical } : {}), from: drawn ? drawn.id : null,
      label: drawn?.label ?? (drawn?.el === "*" ? "R" : undefined), added: !drawn,
    });
  }
  return { atoms, bonds: s.bonds, quality: best ? "ok" : "rough", issues: best ? bestIssues : fallbackIssues, radius: radius || 1 };
}

// --------------------------------------------------------------------------------------------- handing it on

/** XYZ file of a model (Å), the format quantum-chemistry programs read. */
export function modelToXyz(m: Model3D, title = "ChemEdit 3D preview (estimated geometry)"): string {
  const lines = m.atoms.map((a) => `${a.el.padEnd(2)} ${a.x.toFixed(4).padStart(10)} ${a.y.toFixed(4).padStart(10)} ${a.z.toFixed(4).padStart(10)}`);
  return `${m.atoms.length}\n${title}\n${lines.join("\n")}\n`;
}

/** V2000 Molfile with the 3D coordinates and every hydrogen written out. */
export function modelToMolfile(m: Model3D, name = "ChemEdit 3D", remark = "ChemEdit 3D preview — estimated geometry"): string {
  const num = (v: number) => v.toFixed(4).padStart(10);
  const head = `${name}\n  ChemEdit          3D\n${remark}\n${String(m.atoms.length).padStart(3)}${String(m.bonds.length).padStart(3)}  0  0  0  0  0  0  0  0999 V2000\n`;
  const at = m.atoms.map((a) => `${num(a.x)}${num(a.y)}${num(a.z)} ${a.el.padEnd(3)} 0${String(a.charge ? chargeCode(a.charge) : 0).padStart(3)}`).join("\n");
  const bo = m.bonds.map((b) => `${String(b.a + 1).padStart(3)}${String(b.b + 1).padStart(3)}${String(b.gives ? 9 : b.order === 1.5 ? 4 : b.order).padStart(3)}  0`).join("\n");
  const charged = m.atoms.map((a, i) => [i + 1, a.charge] as const).filter(([, c]) => c);
  const chg = charged.length ? charged.map(([i, c]) => `M  CHG  1${String(i).padStart(4)}${String(c).padStart(4)}`).join("\n") + "\n" : "";
  return `${head}${at}\n${bo}${bo ? "\n" : ""}${chg}M  END\n`;
}
const chargeCode = (c: number) => (c === 1 ? 3 : c === 2 ? 2 : c === 3 ? 1 : c === -1 ? 5 : c === -2 ? 6 : c === -3 ? 7 : 0);

