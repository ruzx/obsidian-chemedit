// SMARTS: a small language for patterns in molecules ("any amide", "aryl halide, but not fluoride"), and similarity.
//
// The language is the one of the Daylight theory manual (chapter 4): atom and bond expressions with ! & , ;
// and $(...) for the surroundings of an atom. Chirality in a pattern is read, but not used.
// D counts the bonds that are drawn (hydrogens do not count), X all neighbours, H all hydrogens, R the number of
// smallest rings, r the size of the smallest ring, x the ring bonds, v the sum of the bond orders.

import { ChemDoc, hydrogenCount, valenceShare } from "./model";
import { atomicNumber, ELEMENTS } from "./elements";
import { prepareSearch, SearchMol } from "./props";
import { findRings, perceiveAromaticity } from "./rings";

// --------------------------------------------------------------------------------------------- the molecule

interface View {
  n: number;
  z: number[]; charge: number[]; arom: boolean[]; h: number[]; deg: number[]; val: number[]; mass: number[]; map: number[];
  rings: number[]; small: Array<Set<number>>; ringBonds: number[];
  nb: Array<Array<{ to: number; bond: number }>>;
  /** 1, 2, 3, or 4 for an aromatic bond */
  order: number[]; inRing: boolean[];
  ids: number[];
}
const views = new WeakMap<SearchMol, View>();

function view(m: SearchMol): View {
  const old = views.get(m);
  if (old) return old;
  const { doc, g } = m, ri = findRings(doc, g), ar = perceiveAromaticity(doc, g, ri), at = new Map<number, number>();
  // hydrogens that are drawn as atoms count as hydrogens of their neighbour
  const isH = (id: number) => { const a = g.atomById.get(id)!; return a.el === "H" && !a.isotope && !a.charge && g.adj.get(id)!.length === 1 && g.atomById.get(g.adj.get(id)![0].nb)!.el !== "H"; };
  const atoms = doc.atoms.filter((a) => !isH(a.id));
  atoms.forEach((a, i) => at.set(a.id, i));
  const v: View = {
    n: atoms.length, z: atoms.map((a) => (a.label || a.el === "*" ? 0 : atomicNumber(a.el))), charge: atoms.map((a) => a.charge), arom: atoms.map((a) => ar.aromAtoms.has(a.id)),
    h: atoms.map((a) => hydrogenCount(g, a) + g.adj.get(a.id)!.filter((x) => isH(x.nb)).length), deg: [], val: [], mass: atoms.map((a) => a.isotope ?? 0), map: atoms.map((a) => a.map ?? 0),
    rings: atoms.map((a) => ri.atomRings.get(a.id)?.length ?? 0), small: atoms.map((a) => new Set((ri.atomRings.get(a.id) ?? []).map((r) => ri.rings[r].length))), ringBonds: [],
    nb: atoms.map(() => []), order: [], inRing: [], ids: atoms.map((a) => a.id),
  };
  const sum = atoms.map(() => 0);
  for (const b of doc.bonds) {
    const i = at.get(b.a), j = at.get(b.b);
    if (b.disp === "hbond" || i === undefined || j === undefined) continue;
    const k = v.order.length;
    v.order.push(ar.aromBonds.has(b.id) ? 4 : b.order); v.inRing.push(ri.ringBonds.has(b.id));
    v.nb[i].push({ to: j, bond: k }); v.nb[j].push({ to: i, bond: k });
    sum[i] += valenceShare(g, b, b.a); sum[j] += valenceShare(g, b, b.b);
  }
  v.deg = v.nb.map((l) => l.length); v.val = sum.map((s, i) => s + v.h[i]); v.ringBonds = v.nb.map((l) => l.filter((x) => v.inRing[x.bond]).length);
  views.set(m, v);
  return v;
}

// --------------------------------------------------------------------------------------------- reading a pattern

type AtomTest = (v: View, i: number) => boolean;
type BondTest = (v: View, b: number) => boolean;
export interface Smarts { text: string; atoms: AtomTest[]; bonds: Array<{ a: number; b: number; test: BondTest }>; /** atom, and the bond back to an atom before it (-1: a new part) */ order: Array<{ atom: number; from: number; via: number }>; /** pieces that must be in one molecule, or in different ones */ group: number[] }

const DEFAULT: BondTest = (v, b) => v.order[b] === 1 || v.order[b] === 4;
const SINGLE: BondTest = (v, b) => v.order[b] === 1;

/** Reads a SMARTS pattern; throws with the place of the mistake. */
export function parseSmarts(text: string): Smarts {
  const s = text.trim();
  let p = 0;
  const fail = (what: string): never => { throw new Error(`SMARTS: ${what} at character ${p + 1} of "${s}"`); };
  const number = (): number | null => { const m = /^\d+/.exec(s.slice(p)); if (!m) return null; p += m[0].length; return parseInt(m[0], 10); };

  // ---- expressions: ! binds most, then "&" or nothing, then ",", then ";"
  function expression(one: () => ((v: View, i: number) => boolean) | null, end: () => boolean): (v: View, i: number) => boolean {
    type F = (v: View, i: number) => boolean;
    const unit = (): F => { let not = false; while (s[p] === "!") { not = !not; p++; } const f = one() ?? fail(p < s.length ? `"${s[p]}" is not understood` : "something is missing"); return not ? (v, i) => !f(v, i) : f; };
    const high = (): F => { const l = [unit()]; while (!end() && s[p] !== "," && s[p] !== ";") { if (s[p] === "&") p++; l.push(unit()); } return l.length > 1 ? (v, i) => l.every((f) => f(v, i)) : l[0]; };
    const or = (): F => { const l = [high()]; while (s[p] === ",") { p++; l.push(high()); } return l.length > 1 ? (v, i) => l.some((f) => f(v, i)) : l[0]; };
    const l = [or()];
    while (s[p] === ";") { p++; l.push(or()); }
    return l.length > 1 ? (v, i) => l.every((f) => f(v, i)) : l[0];
  }

  const element = (sym: string): AtomTest => {
    const low = sym[0] === sym[0].toLowerCase(), z = atomicNumber(sym[0].toUpperCase() + sym.slice(1));
    return (v, i) => v.z[i] === z && v.arom[i] === low;
  };
  const count = (get: (v: View, i: number) => number, none: number | null): AtomTest => {
    if (s[p] === "{") { // {2-4}
      const m = /^\{(\d*)-(\d*)\}/.exec(s.slice(p)) ?? fail("a range looks like {2-4}");
      p += m[0].length; const lo = m[1] ? +m[1] : 0, hi = m[2] ? +m[2] : Infinity;
      return (v, i) => get(v, i) >= lo && get(v, i) <= hi;
    }
    const k = number() ?? none;
    return k === null ? (v, i) => get(v, i) > 0 : (v, i) => get(v, i) === k;
  };
  let first = true;
  const atomTest = (): AtomTest | null => {
    const c = s[p], two = s.slice(p, p + 2), start = first;
    first = false;
    if (c === "$") {
      if (s[p + 1] !== "(") fail("$ needs (…)");
      let d = 0, q = p + 1;
      for (; q < s.length; q++) { if (s[q] === "(") d++; else if (s[q] === ")" && --d === 0) break; }
      if (q >= s.length) fail("a ) is missing");
      const inner = parseSmarts(s.slice(p + 2, q)), memo = new WeakMap<View, Int8Array>();
      p = q + 1;
      return (v, i) => { let m = memo.get(v); if (!m) { m = new Int8Array(v.n); memo.set(v, m); } if (!m[i]) m[i] = find(v, inner, 1, i).length ? 1 : 2; return m[i] === 1; };
    }
    if (c === "#") { p++; const k = number() ?? fail("# needs an atomic number"); return (v, i) => v.z[i] === k; }
    if (c === "*") { p++; return () => true; }
    if (c === "@") { p++; while (s[p] === "@" || s[p] === "?") p++; return () => true; }
    if (c === "+" || c === "-") {
      let k = 0;
      while (s[p] === c) { k++; p++; }
      const d = k === 1 ? number() : null;
      const q = (d ?? k) * (c === "+" ? 1 : -1);
      return (v, i) => v.charge[i] === q;
    }
    if (c === ":") { p++; number(); return () => true; } // a map number
    if (/\d/.test(c ?? "")) { const k = number()!; return (v, i) => v.mass[i] === k; }
    // a hydrogen atom itself: [H], [H+], [2H]
    if (c === "H" && start && /^H(?:[+-]\d*|:\d+)?\]/.test(s.slice(p))) { p++; return (v, i) => v.z[i] === 1; }
    if (/^[A-Z][a-z]$/.test(two) && ELEMENTS.includes(two) && !/^(?:Hx|Rx|Dx|Xx)$/.test(two)) { p += 2; return element(two); }
    if (/^(?:as|se|te)$/.test(two)) { p += 2; return element(two); }
    p++;
    switch (c) {
      case "a": return (v, i) => v.arom[i];
      case "A": return (v, i) => !v.arom[i];
      case "D": return count((v, i) => v.deg[i], 1);
      case "X": return count((v, i) => v.deg[i] + v.h[i], 1);
      case "H": return count((v, i) => v.h[i], 1);
      case "h": return count((v, i) => v.h[i], null);
      case "v": return count((v, i) => v.val[i], 1);
      case "R": return count((v, i) => v.rings[i], null);
      case "x": return count((v, i) => v.ringBonds[i], null);
      case "r": {
        if (s[p] === "{") return count((v, i) => (v.small[i].size ? Math.min(...v.small[i]) : 0), null);
        const k = number();
        return k === null ? (v, i) => v.rings[i] > 0 : k === 0 ? (v, i) => !v.rings[i] : (v, i) => v.rings[i] > 0 && Math.min(...v.small[i]) === k;
      }
    }
    if (c && /[BCNOFPSIKVYWUbcnops]/.test(c)) return element(c);
    p--;
    return null;
  };
  const bondTest = (): BondTest | null => {
    const c = s[p++];
    switch (c) {
      case "-": return SINGLE;
      case "/": case "\\": if (s[p] === "?") p++; return SINGLE;
      case "=": return (v, b) => v.order[b] === 2;
      case "#": return (v, b) => v.order[b] === 3;
      case ":": return (v, b) => v.order[b] === 4;
      case "~": return () => true;
      case "@": return (v, b) => v.inRing[b];
    }
    p--;
    return null;
  };

  const out: Smarts = { text: s, atoms: [], bonds: [], order: [], group: [] };
  const open = new Map<number, { atom: number; test: BondTest | null }>(), stack: number[] = [];
  let prev = -1, bond: BondTest | null = null, depth = 0, groupNo = 0, group = 0, fresh = true;
  const isBond = () => p < s.length && "-=#:~@/\\!".includes(s[p]);
  const join = (a: number, b: number, test: BondTest | null) => { out.bonds.push({ a, b, test: test ?? DEFAULT }); };
  const add = (test: AtomTest) => { const i = out.atoms.length; out.atoms.push(test); out.group.push(group); if (prev >= 0) join(prev, i, bond); else if (!fresh) fail("an atom without a partner"); prev = i; bond = null; fresh = false; };
  while (p < s.length) {
    const c = s[p];
    if (c === "(") {
      if (prev < 0) { if (depth || !fresh) fail("( in a strange place"); depth = 1; group = ++groupNo; } else stack.push(prev);
      p++;
    } else if (c === ")") {
      p++;
      if (stack.length) prev = stack.pop()!; else if (depth) { depth = 0; prev = -1; group = 0; } else fail("a ) too many");
    } else if (c === ".") { p++; if (stack.length) fail("a dot inside a branch"); prev = -1; bond = null; fresh = true; }
    else if (c === "[") {
      p++; first = true;
      const t = expression(atomTest, () => s[p] === "]" || p >= s.length);
      if (s[p] !== "]") fail("a ] is missing");
      p++; add(t);
    } else if (isBond()) bond = expression(bondTest, () => !isBond() && s[p] !== "&");
    else if (/[\d%]/.test(c)) {
      let k: number;
      if (c === "%") { const m = /^%(\d\d)/.exec(s.slice(p)) ?? fail("% needs two digits"); k = +m[1]; p += 3; } else { k = +c; p++; }
      if (prev < 0) fail("a ring number without an atom");
      const was = open.get(k);
      if (was) { open.delete(k); join(was.atom, prev, bond ?? was.test); bond = null; } else { open.set(k, { atom: prev, test: bond }); bond = null; }
    } else {
      const m = /^(?:Cl|Br|[BCNOFPSI*]|[bcnops]|a|A)/.exec(s.slice(p)) ?? fail(`"${c}" is not understood`);
      p += m[0].length;
      add(m[0] === "*" ? () => true : m[0] === "a" ? (v, i) => v.arom[i] : m[0] === "A" ? (v, i) => !v.arom[i] : element(m[0]));
    }
  }
  if (open.size) fail("a ring is not closed");
  if (stack.length || depth) fail("a ) is missing");
  if (bond) fail("a bond leads nowhere");
  if (!out.atoms.length) fail("nothing to look for");
  // the order in which atoms are placed: each next to one that has its place
  const seen = new Set<number>();
  for (let st = 0; st < out.atoms.length; st++) {
    if (seen.has(st)) continue;
    const q = [{ atom: st, from: -1, via: -1 }]; seen.add(st);
    for (const x of q) { out.order.push(x); out.bonds.forEach((b, k) => { const y = b.a === x.atom ? b.b : b.b === x.atom ? b.a : -1; if (y >= 0 && !seen.has(y)) { seen.add(y); q.push({ atom: y, from: x.atom, via: k }); } }); }
  }
  return out;
}

// --------------------------------------------------------------------------------------------- finding it

/** Places of the pattern: for each, the atom of the molecule under every atom of the pattern. `anchor`: where its first atom must be. */
function find(v: View, q: Smarts, most: number, anchor = -1): number[][] {
  const out: number[][] = [], at = new Array<number>(q.atoms.length).fill(-1), used = new Uint8Array(v.n);
  const near: Array<Array<{ to: number; test: BondTest }>> = q.atoms.map(() => []);
  for (const b of q.bonds) { near[b.a].push({ to: b.b, test: b.test }); near[b.b].push({ to: b.a, test: b.test }); }
  let part: Int32Array | null = null;
  const parts = () => { if (!part) { part = new Int32Array(v.n).fill(-1); for (let i = 0, c = 0; i < v.n; i++) if (part[i] < 0) { const st = [i]; part[i] = c; while (st.length) for (const x of v.nb[st.pop()!]) if (part[x.to] < 0) { part[x.to] = c; st.push(x.to); } c++; } } return part; };
  const grouped = q.group.some((g) => g > 0);
  let steps = 0;
  const place = (k: number): boolean => {
    if (k === q.order.length) {
      if (grouped) { const P = parts(), of = new Map<number, number>(); for (let i = 0; i < at.length; i++) { const g = q.group[i]; if (!g) continue; const w = of.get(g); if (w === undefined) { if ([...of.values()].includes(P[at[i]])) return false; of.set(g, P[at[i]]); } else if (w !== P[at[i]]) return false; } }
      out.push(at.slice());
      return out.length >= most;
    }
    if (++steps > 2000000) return true;
    const { atom, from } = q.order[k];
    const test = (t: number): boolean => {
      if (used[t] || !q.atoms[atom](v, t)) return false;
      for (const n of near[atom]) { const w = at[n.to]; if (w < 0) continue; const b = v.nb[t].find((x) => x.to === w); if (!b || !n.test(v, b.bond)) return false; }
      at[atom] = t; used[t] = 1;
      const done = place(k + 1);
      at[atom] = -1; used[t] = 0;
      return done;
    };
    if (from >= 0) { for (const x of v.nb[at[from]]) if (test(x.to)) return true; } else if (k === 0 && anchor >= 0) return test(anchor);
    else for (let t = 0; t < v.n; t++) if (test(t)) return true;
    return false;
  };
  place(0);
  return out;
}

export const hasSmarts = (m: SearchMol, q: Smarts): boolean => find(view(m), q, 1).length > 0;

/** All places of the pattern as atom ids of the drawing; places that cover the same atoms count once. */
export function findSmarts(m: SearchMol | ChemDoc, q: Smarts | string, most = 1000): number[][] {
  const mol = "doc" in m ? m : prepareSearch(m), v = view(mol), seen = new Set<string>();
  return find(v, typeof q === "string" ? parseSmarts(q) : q, 100000)
    .filter((l) => { const k = [...l].sort((a, b) => a - b).join(); return seen.has(k) ? false : (seen.add(k), true); })
    .slice(0, most).map((l) => l.map((i) => v.ids[i]));
}

// --------------------------------------------------------------------------------------------- similarity

const mix = (h: number, x: number) => { h = Math.imul(h ^ x, 0x9e3779b1); return (h ^ (h >>> 15)) >>> 0; };
const prints = new WeakMap<SearchMol, Set<number>>();

/**
 * The surroundings of every atom up to two bonds away, each as a number ("ECFP4": Rogers & Hahn, J. Chem. Inf. Model.
 * 2010, 50, 742). Not folded into a fixed number of bits, so different surroundings do not fall together.
 */
export function fingerprint(m: SearchMol, radius = 2): Set<number> {
  const old = radius === 2 ? prints.get(m) : undefined;
  if (old) return old;
  const v = view(m), out = new Set<number>();
  let inv = v.z.map((z, i) => [z, v.deg[i] + v.h[i], v.h[i], v.charge[i] + 16, v.mass[i], v.rings[i] ? 1 : 0].reduce(mix, 17));
  let area = v.z.map(() => new Set<number>());
  const known = new Set<string>(), dead = new Uint8Array(v.n);
  inv.forEach((x) => out.add(x));
  for (let layer = 0; layer < radius; layer++) {
    const next = inv.slice(), wide = area.map((s) => s), list: Array<{ key: string; x: number; i: number }> = [];
    for (let i = 0; i < v.n; i++) {
      if (dead[i] || !v.nb[i].length) { dead[i] = 1; continue; }
      const around = new Set(area[i]), l = v.nb[i].map(({ to, bond }) => { around.add(bond); area[to].forEach((b) => around.add(b)); return [v.order[bond], inv[to]] as const; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      next[i] = l.reduce((h, [o, x]) => mix(mix(h, o), x), mix(layer + 1, inv[i])); wide[i] = around;
      list.push({ key: [...around].sort((a, b) => a - b).join(), x: next[i], i });
    }
    // the same piece seen from two atoms, or seen before, counts once
    list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.x - b.x));
    for (const { key, x, i } of list) if (known.has(key)) dead[i] = 1; else { known.add(key); out.add(x); }
    inv = next; area = wide;
  }
  if (radius === 2) prints.set(m, out);
  return out;
}

/** Tanimoto: what two fingerprints share, 0 to 1. */
export function similarity(a: Set<number>, b: Set<number>): number {
  let both = 0;
  const [s, l] = a.size < b.size ? [a, b] : [b, a];
  for (const x of s) if (l.has(x)) both++;
  return both / (a.size + b.size - both || 1);
}
