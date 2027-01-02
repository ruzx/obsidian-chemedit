// MMFF94: the energy of a 3D shape, in kcal/mol, and the forces on its atoms.
//
// The Merck molecular force field, T. A. Halgren, J. Comput. Chem. 1996, 17, 490-641. Needs every hydrogen as an atom.
// Written here from the papers and from RDKit's reading of them (Code/GraphMol/ForceFieldHelpers/MMFF, BSD 3-Clause,
// Paolo Tosco); the parameters are in mmffdata.ts, where the source and its licence are named.
//
// What it covers: H, C, N, O, F, Si, P, S, Cl, Br, I and a few single ions (Li, Na, K, Mg, Ca, Zn, Fe, Cu, halides).
// Everything else (B, Se, a metal with bonds …) has no parameters, and mmffSetup() says so instead of guessing.

import * as D from "./mmffdata";
import { atomicNumber } from "./elements";

export interface MMFFMol {
  /** element symbols */
  el: string[];
  charge: number[];
  /** a, b, order 1/2/3: single and double bonds in rings, not "aromatic" */
  bonds: Array<[number, number, number]>;
}

// --------------------------------------------------------------------------------------------- parameters

type Row = number[];
function rows(text: string, nKey: number, scale = 1000): Row[] {
  const last: number[] = [];
  return text.split(",").map((line) => {
    const r = line.split(" ").map((x, i) => (x === "" ? last[i] : parseInt(x, 36)));
    r.forEach((x, i) => { last[i] = x; });
    return r.map((x, i) => (i < nKey ? x : x / scale));
  });
}
const kk = (...v: number[]) => v.reduce((s, x) => s * 128 + x, 0);
function byKey(text: string, nKey: number, scale = 1000): Map<number, Row> {
  const m = new Map<number, Row>();
  for (const r of rows(text, nKey, scale)) m.set(kk(...r.slice(0, nKey)), r.slice(nKey));
  return m;
}
interface Prop { crd: number; val: number; pilp: number; mltb: number; arom: number; linh: number; sbmb: number; level: Row }
interface Tables {
  prop: Map<number, Prop>;
  pbci: Map<number, Row>; chg: Map<number, Row>; bond: Map<number, Row>; bndk: Map<number, Row>; hl: Map<number, Row>; cov: Map<number, Row>;
  angle: Map<number, Row>; stbn: Map<number, Row>; dfsb: Map<number, Row>; oop: Map<number, Row>; tor: Map<number, Row>;
  /** donor/acceptor, polarisability, electrons, R*, G */
  vdw: Map<number, { da: number; alpha: number; n: number; r: number; g: number }>;
}
let tables: Tables | null = null;
/** Read on first use only: most notes never need them. */
function T(): Tables {
  if (tables) return tables;
  const prop = new Map<number, Prop>();
  for (const r of rows(D.PROP, 13)) prop.set(r[0], { crd: r[2], val: r[3], pilp: r[4], mltb: r[5], arom: r[6], linh: r[7], sbmb: r[8], level: r.slice(9) });
  const vdw = new Map<number, { da: number; alpha: number; n: number; r: number; g: number }>();
  for (const r of rows(D.VDW, 2)) vdw.set(r[0], { da: r[1], alpha: r[2], n: r[3], r: r[4] * Math.pow(r[2], 0.25), g: r[5] });
  return (tables = {
    prop, vdw, pbci: byKey(D.PBCI, 1), chg: byKey(D.CHG, 3, 10000), bond: byKey(D.BOND, 3), bndk: byKey(D.BNDK, 2), hl: byKey(D.HL, 2), cov: byKey(D.COV, 1),
    angle: byKey(D.ANGLE, 4), stbn: byKey(D.STBN, 4), dfsb: byKey(D.DFSB, 3), oop: byKey(D.OOP, 4), tor: byKey(D.TOR, 5),
  });
}

// --------------------------------------------------------------------------------------------- the molecule

interface Link { to: number; order: number; bond: number }
interface Mol {
  n: number; z: number[]; q: number[];
  nb: Link[][];
  /** sum of bond orders */
  val: number[];
  bonds: Array<[number, number, number]>;
  rings: number[][];
  ringsOf: number[][];
  aromAtom: boolean[]; aromBond: boolean[];
  ringArom: boolean[];
}

/** The smallest rings through each ring bond: every ring that matters for MMFF is among them. */
function smallRings(n: number, nb: Link[][], bonds: Array<[number, number, number]>): number[][] {
  const out: number[][] = [], seen = new Set<string>();
  const dist = new Int32Array(n), queue = new Int32Array(n);
  bonds.forEach(([a, b], bi) => {
    if (nb[a].length < 2 || nb[b].length < 2) return;
    dist.fill(-1); dist[b] = 0; queue[0] = b;
    for (let h = 0, t = 1; h < t; h++) {
      const u = queue[h];
      if (u === a) break;
      for (const l of nb[u]) if (l.bond !== bi && dist[l.to] < 0) { dist[l.to] = dist[u] + 1; queue[t++] = l.to; }
    }
    if (dist[a] < 0) return;
    const walk = (path: number[]) => {
      if (seen.size > 2000) return;
      const u = path[path.length - 1];
      if (u === b) { const k = [...path].sort((x, y) => x - y).join(); if (!seen.has(k)) { seen.add(k); out.push(path.slice()); } return; }
      let ways = 0;
      for (const l of nb[u]) if (l.bond !== bi && dist[l.to] === dist[u] - 1 && dist[l.to] >= 0 && ways++ < 3) { path.push(l.to); walk(path); path.pop(); }
    };
    walk([a]);
  });
  return out.sort((x, y) => x.length - y.length);
}

const linkOf = (m: Mol, a: number, b: number) => m.nb[a].find((l) => l.to === b);

/** MMFF's own rule for aromatic rings (4n+2 electrons, one ring at a time). */
function findAromatic(m: Mol) {
  const multi = (a: number) => m.nb[a].some((l) => l.order > 1);
  const flat = m.z.map((z, a) => {
    if (z !== 6 && z !== 7) return true;
    if (m.nb[a].length > 3) return false;
    if (multi(a)) return !m.nb[a].some((l) => l.order > 2) && m.nb[a].filter((l) => l.order === 2).length < 2;
    return m.nb[a].some((l) => multi(l.to) && m.z[l.to] !== 1);
  });
  const set = new Uint8Array(m.n), done = new Uint8Array(m.rings.length);
  let last = -1, count = 0;
  while (m.rings.length && count > last) {
    m.rings.forEach((ring, ri) => {
      let pi = 0, hetero = false, out = false, later = false;
      const inRing = new Set(ring);
      for (let j = 0; j < ring.length && !later; j++) {
        const a = ring[j];
        if (m.z[a] === 7 || m.z[a] === 8 || (m.z[a] === 16 && m.nb[a].length === 2)) hetero = true;
        if (linkOf(m, a, ring[(j + 1) % ring.length])!.order === 2) { pi += 2; continue; }
        if (m.z[a] !== 6 && !(m.z[a] === 7 && m.val[a] === 4)) continue;
        for (const l of m.nb[a]) {
          if (inRing.has(l.to) || l.order === 1) continue;
          if (m.ringsOf[l.to].length && !set[l.to]) { later = true; break; }
          if (l.order === 2) { if (m.aromAtom[l.to]) pi++; else out = true; }
        }
      }
      if (later) return;
      for (const a of ring) set[a] = 1;
      if (!ring.every((a) => flat[a])) return;
      if (hetero && !out && ring.length % 2) pi += 2;
      if (pi > 2 && (pi - 2) % 4 === 0) { done[ri] = 1; for (const a of ring) m.aromAtom[a] = true; }
    });
    last = count; count = 0;
    for (const ring of m.rings) for (const a of ring) count += set[a];
  }
  m.rings.forEach((ring, ri) => { if (done[ri]) ring.forEach((a, j) => { m.aromBond[linkOf(m, a, ring[(j + 1) % ring.length])!.bond] = true; }); });
  m.ringArom = m.rings.map((ring) => ring.every((a, j) => m.aromBond[linkOf(m, a, ring[(j + 1) % ring.length])!.bond]));
}

function readMol(src: MMFFMol): Mol {
  const n = src.el.length, nb: Link[][] = Array.from({ length: n }, () => []), val = new Array<number>(n).fill(0);
  src.bonds.forEach(([a, b, order], bond) => { nb[a].push({ to: b, order, bond }); nb[b].push({ to: a, order, bond }); val[a] += order; val[b] += order; });
  const m: Mol = { n, z: src.el.map(atomicNumber), q: src.charge, nb, val, bonds: src.bonds, rings: [], ringsOf: Array.from({ length: n }, () => []), aromAtom: new Array<boolean>(n).fill(false), aromBond: new Array<boolean>(src.bonds.length).fill(false), ringArom: [] };
  m.rings = smallRings(n, nb, src.bonds);
  m.rings.forEach((r, i) => r.forEach((a) => m.ringsOf[a].push(i)));
  findAromatic(m);
  return m;
}

// --------------------------------------------------------------------------------------------- atom types

const nOxide = (m: Mol, a: number) => m.z[a] === 7 && m.nb[a].length >= 3 && m.nb[a].some((l) => m.z[l.to] === 8 && m.nb[l.to].length === 1);
const inSize = (m: Mol, a: number, size: number) => m.ringsOf[a].some((r) => m.rings[r].length === size);
const inArom = (m: Mol, a: number, size: number) => m.ringsOf[a].some((r) => m.ringArom[r] && m.rings[r].length === size);
/** both atoms in one ring of this size */
const share = (m: Mol, size: number, ...atoms: number[]) => m.ringsOf[atoms[0]].some((r) => m.rings[r].length === size && atoms.every((a) => m.ringsOf[a].includes(r)));
const isDouble = (m: Mol, l: Link) => l.order === 2 && !m.aromBond[l.bond];
const isSingle = (m: Mol, l: Link) => l.order === 1 && !m.aromBond[l.bond];
const count = (m: Mol, a: number, test: (b: number, l: Link) => boolean) => m.nb[a].reduce((s, l) => s + (test(l.to, l) ? 1 : 0), 0);

/** The number of the MMFF94 atom type, 0 when there is none. */
function heavyType(m: Mol, a: number): number {
  const { z, nb } = m, L = nb[a], deg = L.length, el = z[a], hetero = (b: number) => z[b] === 8 || z[b] === 16;
  if (m.aromAtom[a] && inArom(m, a, 5)) {
    const alpha: number[] = [], beta: number[] = [];
    if (el === 6 || el === 7) {
      const gives = (b: number) => share(m, 5, a, b) && (hetero(b) || (z[b] === 7 && nb[b].length === 3 && !nOxide(m, b)));
      for (const l of L) {
        if (!inArom(m, l.to, 5)) continue;
        if (gives(l.to)) alpha.push(l.to);
        for (const l2 of nb[l.to]) if (l2.to !== a && inArom(m, l2.to, 5) && gives(l2.to)) beta.push(l2.to);
      }
    }
    const aOS = alpha.some(hetero), bOS = beta.some(hetero), same = alpha.some((x) => beta.some((y) => share(m, 5, x, y)));
    if (el === 6) {
      if (!beta.length) {
        const N = L.filter((l) => z[l.to] === 7 && nb[l.to].length === 3).map((l) => l.to);
        const five = N.filter((b) => inArom(m, b, 5)).length;
        if (((N.length === 2 && five) || (N.length === 3 && five === 2)) && N.some((b) => m.q[b] > 0 && !nOxide(m, b)) && !N.some((b) => inArom(m, b, 6))) return 80;
      }
      if (alpha.length === beta.length) {
        const benzene = L.every((l) => z[l.to] === 6 && inSize(m, l.to, 6));
        const arom = L.every((l) => !share(m, 5, a, l.to) || m.aromAtom[l.to]);
        if ((!alpha.length && !benzene && arom) || (alpha.length && beta.length && (!same || (!aOS && !bOS)))) return 78;
      }
      if (alpha.length && (!beta.length || aOS)) return 63;
      if (beta.length && (!alpha.length || bOS)) return 64;
      if (alpha.length || beta.length) return 78;
    } else if (el === 7) {
      if (nOxide(m, a)) return 82;
      if (!alpha.length && !beta.length) return deg === 3 ? 39 : 76;
      if (deg === 3 && alpha.length !== beta.length) return 81;
      if (alpha.length && (!beta.length || aOS)) return 65;
      if (beta.length && (!alpha.length || bOS)) return 66;
      return 79;
    } else if (el === 8) return 59;
    else if (el === 16) return 44;
  }
  if (m.aromAtom[a] && inArom(m, a, 6)) {
    if (el === 6) return 37;
    if (el === 7) return nOxide(m, a) ? 69 : deg === 3 ? 58 : 38;
  }
  switch (el) {
    case 3: return deg ? 0 : 92;
    case 6: {
      if (deg === 4) return inSize(m, a, 3) ? 22 : inSize(m, a, 4) ? 20 : 1;
      if (deg === 3) {
        const two = L.find((l) => isDouble(m, l)), to = two ? z[two.to] : 0;
        const n3 = count(m, a, (b) => z[b] === 7 && nb[b].length === 3), n2 = count(m, a, (b, l) => z[b] === 7 && nb[b].length === 2 && isDouble(m, l));
        if (n3 >= 2 && !n2 && to === 7) return 57;
        if (count(m, a, (b) => z[b] === 8 && nb[b].length === 1) === 2 || count(m, a, (b) => z[b] === 16 && nb[b].length === 1) === 2) return 41;
        if (inSize(m, a, 4) && to === 6) return 30;
        return to === 7 || to === 8 || to === 15 || to === 16 ? 3 : 2;
      }
      return deg === 2 ? 4 : deg === 1 ? 60 : 0;
    }
    case 7: return nitrogenType(m, a);
    case 8: {
      if (deg === 3) return 49;
      if (deg === 2) return m.val[a] === 3 ? 51 : count(m, a, (b) => z[b] === 1) === 2 ? 70 : 6;
      if (deg !== 1) return 0;
      const l = L[0], b = l.to;
      const N2 = count(m, b, (c) => z[c] === 7 && nb[c].length === 2), O1 = count(m, b, (c) => z[c] === 8 && nb[c].length === 1), S1 = count(m, b, (c) => z[c] === 16 && nb[c].length === 1);
      if (z[b] === 1) return 35;
      if (z[b] === 6) return O1 === 2 ? 32 : isSingle(m, l) && O1 === 1 ? 35 : isDouble(m, l) ? 7 : 0;
      if (z[b] === 7) {
        if (isSingle(m, l) && O1 === 1 && (nb[b].length === 2 || m.val[b] === 3)) return 35;
        if (O1 >= 2 || (isSingle(m, l) && m.val[b] === 4)) return 32;
        return isDouble(m, l) ? 7 : 0;
      }
      if (z[b] === 16) return S1 === 1 || isSingle(m, l) || O1 + N2 > 1 ? 32 : isDouble(m, l) ? 7 : 0;
      return z[b] === 15 || z[b] === 17 ? 32 : 0;
    }
    case 9: return deg === 1 ? 11 : deg ? 0 : 89;
    case 11: return deg ? 0 : 93;
    case 12: return deg ? 0 : 99;
    case 14: return 19;
    case 15: return deg === 4 ? 25 : deg === 3 ? 26 : deg === 2 ? 75 : 0;
    case 16: {
      const toC = L.some((l) => z[l.to] === 6 && isDouble(m, l));
      if (deg === 3 || deg === 4) {
        const ON = count(m, a, (b) => (z[b] === 8 && nb[b].length === 1) || (z[b] === 7 && nb[b].length === 2)), S = count(m, a, (b) => z[b] === 16 && nb[b].length === 1);
        if (deg === 4 || (ON === 2 && toC)) return 18;
        return (ON && S) || (ON === 2 && !toC) ? 73 : 17;
      }
      if (deg === 2) return L.some((l) => z[l.to] === 8 && isDouble(m, l)) ? 74 : 15;
      if (deg === 1) return toC && count(m, L[0].to, (c) => z[c] === 16 && nb[c].length === 1) !== 2 ? 16 : 72;
      return 0;
    }
    case 17: return deg === 4 ? (count(m, a, (b) => z[b] === 8) === 4 ? 77 : 0) : deg === 1 ? 12 : deg ? 0 : 90;
    case 19: return deg ? 0 : 94;
    case 20: return deg ? 0 : 96;
    case 26: return deg ? 0 : m.q[a] === 2 ? 87 : m.q[a] === 3 ? 88 : 0;
    case 29: return deg ? 0 : m.q[a] === 1 ? 97 : m.q[a] === 2 ? 98 : 0;
    case 30: return deg ? 0 : 95;
    case 35: return deg === 1 ? 13 : deg ? 0 : 91;
    case 53: return deg === 1 ? 14 : 0;
  }
  return 0;
}

function nitrogenType(m: Mol, a: number): number {
  const { z, nb } = m, L = nb[a], deg = L.length, val = m.val[a];
  const endO = count(m, a, (b) => z[b] === 8 && nb[b].length === 1);
  let sulfo = val >= 3 && L.some((l) => (z[l.to] === 15 || z[l.to] === 16) && count(m, l.to, (c) => z[c] === 8 && nb[c].length === 1) >= 2);
  if (deg === 4) return nOxide(m, a) ? 68 : 34;
  if (deg === 3) {
    if (val >= 4) {
      if (endO === 1) return 67;
      if (endO >= 2) return 45;
      if (L.some((l) => isDouble(m, l) && (z[l.to] === 7 || (z[l.to] === 6 && !nb[l.to].some((k) => k.to !== a && z[k.to] === 7 && nb[k.to].length === 3))))) return 54;
    }
    if (val >= 3) {
      let carbon = false, benzene = false, two = 0, three = 0, O = 0, S = 0, amide = false, amidinium = false, guanidinium = false, azo = false;
      for (const l of L) {
        const b = l.to;
        if (z[b] === 6) {
          carbon = true;
          if (m.aromAtom[b] && inSize(m, b, 6)) benzene = true;
          let n2 = 0, n3 = 0, plus = 0, six = 0;
          O = S = 0;
          for (const k of nb[b]) {
            const c = k.to, zc = z[c], ar = m.aromBond[k.bond], dbl = isDouble(m, k);
            if (dbl && (zc === 8 || zc === 16)) amide = true;
            if (dbl || (ar && (zc === 6 || (zc === 7 && m.ringsOf[c].length === 1)))) two = zc;
            if (k.order === 3) three = zc;
            if (zc === 7 && nb[c].length === 3) {
              if (m.q[c] === 1) plus++;
              if (inArom(m, b, 6)) six++;
              if (count(m, c, (d) => z[d] === 8) < 2) n3++;
            }
            if (zc === 7 && nb[c].length === 2 && (dbl || ar)) n2++;
            if (m.aromAtom[c]) { if (zc === 8) O++; if (zc === 16) S++; }
          }
          if (two === 7) {
            if (n3 === 2 && !n2 && plus && !six && nb[b].length < 4) amidinium = true;
            if (n3 === 3) guanidinium = true;
          }
        } else if (z[b] === 7) {
          let n = 0, o = 0, s = 0;
          for (const k of nb[b]) {
            if (!isDouble(m, k)) continue;
            if (z[k.to] === 6) {
              for (const p of nb[k.to]) if (p.to !== b) { if (z[p.to] === 7) n++; if (z[p.to] === 8) o++; if (z[p.to] === 16) s++; }
              if (!n && !o && !s && !benzene) azo = true;
            }
            if (z[k.to] === 7 && !benzene) azo = true;
          }
        }
      }
      if (carbon) {
        if (three === 7) sulfo = true;
        if (amidinium) return 55;
        if (guanidinium) return 56;
        if (!amide && !sulfo && ((!O && !S && benzene) || two === 6 || two === 7 || two === 15 || three === 6)) return 40;
      }
      if (!sulfo && (amide || azo)) return 10;
    }
  }
  if (deg === 2) {
    if (val === 4) return L.some((l) => l.order === 3) ? 61 : 53;
    if (val === 3) {
      const d = L.filter((l) => isDouble(m, l));
      if (d.some((l) => z[l.to] === 6 || z[l.to] === 7)) return 9;
      if (d.some((l) => z[l.to] === 8 && endO === 1)) return 46;
    }
    if (val >= 2) {
      if (L.some((l) => z[l.to] === 16 && count(m, l.to, (c) => z[c] === 8 && nb[c].length === 1) === 1)) return 48;
      if (!sulfo) return 62;
    }
  }
  if (sulfo) return 43;
  if (deg === 1) {
    if (L[0].order === 3) return 42;
    const b = L[0].to;
    if (z[b] === 7 && nb[b].length === 2 && nb[b].some((k) => (z[k.to] === 7 && nb[k.to].length === 2) || (z[k.to] === 6 && nb[k.to].length === 3))) return 47;
  }
  return 8;
}

function hydrogenType(m: Mol, a: number, type: number[]): number {
  if (m.nb[a].length !== 1) return 0;
  const b = m.nb[a][0].to, t = type[b], z = m.z;
  switch (z[b]) {
    case 6: case 14: return 5;
    case 7:
      if ([8, 39, 62, 67, 68].includes(t)) return 23;
      if ([34, 54, 55, 56, 58, 81].includes(t)) return 36;
      return t === 9 ? 27 : 28;
    case 8: {
      if (t === 49) return 50;
      if (t === 51) return 52;
      if (t === 70) return 31;
      if (t !== 6) return 21;
      let enol = false;
      for (const l of m.nb[b]) {
        const c = l.to;
        if (z[c] === 15) return 24;
        if (z[c] === 6) for (const k of m.nb[c]) {
          if (k.to === b) continue;
          if (z[k.to] === 8 && isDouble(m, k)) return 24;
          if ((z[k.to] === 6 || z[k.to] === 7) && (k.order === 2 || m.aromBond[k.bond])) enol = true;
        }
      }
      if (enol) return 29;
      return m.nb[b].some((l) => z[l.to] === 16) ? 33 : 21;
    }
    case 15: case 16: return 71;
  }
  return 0;
}

// --------------------------------------------------------------------------------------------- charges

function formalCharges(m: Mol, type: number[]): number[] {
  const { z, nb } = m, q = new Array<number>(m.n).fill(0);
  for (let a = 0; a < m.n; a++) {
    const t = type[a];
    if (t === 32 || t === 72) {
      for (const l of nb[a]) {
        const b = l.to, tb = type[b];
        let N = count(m, b, (c) => z[c] === 7 && nb[c].length === 2 && !m.aromAtom[c]);
        const O = count(m, b, (c) => (z[c] === 8 || z[c] === 16) && nb[c].length === 1);
        if (z[b] === 16 && O === 2 && N === 1) N = 0;
        if (z[b] === 6 && O) q[a] = O === 1 ? -1 : -(O - 1) / O;
        else if (tb === 45 && O === 3) q[a] = -1 / 3;
        else if (tb === 25 && O) q[a] = O === 1 ? 0 : -(O - 1) / O;
        else if (tb === 18 && O) q[a] = N + O === 2 ? 0 : -(N + O - 2) / O;
        else if (tb === 73 && O) q[a] = O === 1 ? 0 : -(O - 1) / O;
        else if (tb === 77 && O) q[a] = -1 / O;
      }
    } else if (t === 76) {
      const r = m.ringsOf[a][0];
      if (r !== undefined) q[a] = -1 / m.rings[r].filter((b) => type[b] === 76).length;
    } else if (t === 55 || t === 56 || t === 81) {
      // the charge is shared by all such nitrogens that are joined through the carbon between them
      const group = new Set([a]);
      for (const b of group) for (const l of nb[b]) if (type[l.to] === 57 || type[l.to] === 80) for (const k of nb[l.to]) if ([55, 56, 81].includes(type[k.to])) group.add(k.to);
      let sum = 0;
      for (const b of group) sum += m.q[b];
      q[a] = sum / group.size;
    } else if (t === 61) q[a] = nb[a].some((l) => type[l.to] === 42) ? 1 : 0;
    else if ([34, 49, 51, 54, 58, 92, 93, 94, 97].includes(t)) q[a] = 1;
    else if ([87, 95, 96, 98, 99].includes(t)) q[a] = 2;
    else if (t === 88) q[a] = 3;
    else if ([35, 62, 89, 90, 91].includes(t)) q[a] = -1;
  }
  return q;
}

const bondType = (m: Mol, type: number[], l: Link, a: number): number => {
  const p = T().prop.get(type[a])!, r = T().prop.get(type[l.to])!;
  return isSingle(m, l) && ((p.sbmb && r.sbmb) || (p.arom && r.arom)) ? 1 : 0;
};

function partialCharges(m: Mol, type: number[], formal: number[]): number[] {
  const t = T();
  return type.map((ta, a) => {
    let q0 = formal[a], sum = 0, inc = 0;
    const M = t.prop.get(ta)!.crd, [pa, v] = t.pbci.get(ta)!;
    if (v === 0) for (const l of m.nb[a]) if (formal[l.to] < 0) q0 += formal[l.to] / (2 * m.nb[l.to].length);
    if (ta === 62) for (const l of m.nb[a]) if (formal[l.to] > 0) q0 -= formal[l.to] / 2;
    for (const l of m.nb[a]) {
      const tb = type[l.to], bt = bondType(m, type, l, a);
      const row = ta < tb ? t.chg.get(kk(bt, ta, tb)) : t.chg.get(kk(bt, tb, ta));
      inc += row ? (ta < tb ? -row[0] : ta > tb ? row[0] : 0) : pa - t.pbci.get(tb)![0];
      sum += formal[l.to];
    }
    return (1 - M * v) * q0 + v * sum + inc;
  });
}

// --------------------------------------------------------------------------------------------- energy terms

const MDYNE = 143.9325, DEG = 180 / Math.PI, RAD = Math.PI / 180;
const rowOf = (z: number) => (z <= 2 ? 0 : z <= 10 ? 1 : z <= 18 ? 2 : z <= 36 ? 3 : z <= 54 ? 4 : 0);
const ANGLE_Z: Record<number, number> = { 1: 1.395, 6: 2.494, 7: 2.711, 8: 3.045, 9: 2.847, 14: 2.35, 15: 2.35, 16: 2.98, 17: 2.909, 35: 3.017, 53: 3.086 };
const ANGLE_C: Record<number, number> = { 6: 1.016, 7: 1.113, 8: 1.337, 14: 0.811, 15: 1.068, 16: 1.249, 17: 1.078 };
const TOR_U: Record<number, number> = { 6: 2, 7: 2, 8: 2, 14: 1.25, 15: 1.25, 16: 1.25 };
const TOR_V: Record<number, number> = { 6: 2.12, 7: 1.5, 8: 0.2, 14: 1.22, 15: 2.4, 16: 0.49 };
const TOR_W: Record<number, number> = { 8: 2, 16: 8 };

export interface EnergyParts { bond: number; angle: number; stretchBend: number; outOfPlane: number; torsion: number; vdw: number; electrostatic: number }

export interface ForceField {
  n: number;
  type: number[];
  charge: number[];
  /** rules of thumb were used for this many bonds, angles and torsions that are not in the tables */
  guessed: number;
  /** kcal/mol at the coordinates x (x, y, z of atom 0, then of atom 1 …); adds the gradient to `grad` when given */
  energy(x: ArrayLike<number>, grad?: Float64Array): number;
  parts(x: ArrayLike<number>): EnergyParts;
  /** a rough table of second derivatives (bonds, angles, torsions; lower triangle, n3 x n3): where the molecule is stiff */
  stiffness(x: ArrayLike<number>): Float64Array;
}

/** Everything needed to work out energies of this molecule, or a sentence saying why it cannot be done. */
export function mmffSetup(src: MMFFMol, o: { apart?: boolean } = {}): ForceField | string {
  const m = readMol(src), t = T(), { z, nb, n } = m;
  const type = new Array<number>(n).fill(0);
  for (let a = 0; a < n; a++) if (z[a] !== 1) type[a] = heavyType(m, a);
  for (let a = 0; a < n; a++) if (z[a] === 1) type[a] = hydrogenType(m, a, type);
  const none = type.findIndex((x) => !x || !t.vdw.get(x));
  if (none >= 0) return `MMFF94 has no parameters for ${src.el[none]} in this structure.`;
  const formal = formalCharges(m, type), charge = partialCharges(m, type, formal);
  let guessed = 0;

  // ---- bonds
  const bt: number[] = [], r0: number[] = [], kb: number[] = [];
  m.bonds.forEach(([a, b, order], i) => {
    const ty = bondType(m, type, { to: b, order, bond: i }, a), lo = Math.min(type[a], type[b]), hi = Math.max(type[a], type[b]);
    bt.push(ty);
    const p = t.bond.get(kk(ty, lo, hi));
    if (p) { kb.push(p[0]); r0.push(p[1]); return; }
    guessed++;
    const za = Math.min(z[a], z[b]), zb = Math.max(z[a], z[b]), A = t.cov.get(za), B = t.cov.get(zb);
    if (!A || !B) { kb.push(5); r0.push(1.5); return; }
    const r = A[0] + B[0] - (za === 1 ? 0.05 : 0.085) * Math.pow(Math.abs(A[1] - B[1]), 1.4);
    const ref = t.bndk.get(kk(za, zb));
    if (ref) kb.push(ref[1] * Math.pow(ref[0] / r, 6));
    else {
      const h = (x: number) => (x === 1 ? 0 : x === 2 ? 1 : rowOf(x) + 1), k = [h(za), h(zb)].sort((x, y) => x - y), hl = t.hl.get(kk(k[0], k[1]));
      kb.push(hl ? Math.pow(10, -(r - hl[0]) / hl[1]) : 5);
    }
    r0.push(r);
  });
  const nB = m.bonds.length, bA = Int32Array.from(m.bonds, (b) => b[0]), bB = Int32Array.from(m.bonds, (b) => b[1]), bR = Float64Array.from(r0), bK = Float64Array.from(kb);

  // ---- angles and stretch-bend
  const ang: number[] = [], angP: number[] = [];
  const bonded = (a: number, b: number) => nb[a].some((l) => l.to === b);
  for (let j = 0; j < n; j++) {
    const P = t.prop.get(type[j])!;
    for (let x = 0; x < nb[j].length; x++) for (let y = x + 1; y < nb[j].length; y++) {
      const li = nb[j][x], lk = nb[j][y], i = li.to, k = lk.to;
      const sum = bt[li.bond] + bt[lk.bond], size = bonded(i, k) ? 3 : nb[i].some((l) => l.to !== j && bonded(l.to, k)) ? 4 : 0;
      const at = size ? (sum ? size + sum + size - 2 : size) : sum;
      let p: Row | undefined;
      for (let s = 0; s < 4 && !p; s++) {
        const ci = t.prop.get(type[i])!.level[s], ck = t.prop.get(type[k])!.level[s];
        p = t.angle.get(kk(at, Math.min(ci, ck), type[j], Math.max(ci, ck)));
      }
      let ka = p?.[0] ?? 0, th = p?.[1] ?? 0;
      if (!p || ka === 0) {
        guessed++;
        if (!p) {
          th = 120;
          if (P.crd === 4) th = 109.45;
          else if (P.crd === 2) th = z[j] === 8 ? 105 : P.linh ? 180 : 120;
          else if (P.crd === 3 && P.val === 3 && P.mltb === 0) th = z[j] === 7 ? 107 : 92;
          if (size === 3) th = 60; else if (size === 4) th = 90;
        }
        const a = r0[li.bond], b = r0[lk.bond], d = ((a - b) / (a + b)) ** 2, beta = 1.75 * (size === 4 ? 0.85 : size === 3 ? 0.05 : 1);
        ka = (beta * (ANGLE_Z[z[i]] ?? 0) * (ANGLE_C[z[j]] ?? 0) * (ANGLE_Z[z[k]] ?? 0)) / ((a + b) * (th * RAD) ** 2 * Math.exp(2 * d));
      }
      // stretch-bend, not for a linear centre
      let f1 = 0, f2 = 0;
      if (!P.linh) {
        const ti = type[i], tk = type[k], b1 = bt[li.bond], b2 = bt[lk.bond];
        const u = ti <= tk ? b1 : b2, w = ti < tk ? b2 : b1;
        const two = (one: number, other: number) => (u || u === w ? one : other);
        const st = at === 1 ? two(1, 2) : at === 2 ? 3 : at === 4 ? 4 : at === 3 ? 5 : at === 5 ? two(6, 7) : at === 6 ? 8 : at === 7 ? two(9, 10) : at === 8 ? 11 : 0;
        let swap = ti > tk || (ti === tk && b1 < b2);
        let q = t.stbn.get(kk(st, Math.min(ti, tk), type[j], Math.max(ti, tk)));
        if (!q) { const ri = rowOf(z[i]), rk = rowOf(z[k]); swap = ri > rk; q = t.dfsb.get(kk(Math.min(ri, rk), rowOf(z[j]), Math.max(ri, rk))); }
        if (q) { f1 = swap ? q[1] : q[0]; f2 = swap ? q[0] : q[1]; }
      }
      ang.push(i, j, k, P.linh ? 1 : 0);
      angP.push(ka, th, r0[li.bond], r0[lk.bond], f1, f2);
    }
  }
  const nA = ang.length / 4, aI = Int32Array.from(ang), aP = Float64Array.from(angP);

  // ---- out of plane, at every atom with three neighbours
  const oop: number[] = [], oopK: number[] = [];
  for (let j = 0; j < n; j++) {
    if (nb[j].length !== 3) continue;
    const [a, b, c] = nb[j].map((l) => l.to);
    let p: Row | undefined;
    for (let s = 0; s < 4 && !p; s++) {
      const v = [a, b, c].map((x) => t.prop.get(type[x])!.level[s]).sort((x, y) => x - y);
      p = t.oop.get(kk(v[0], type[j], v[1], v[2]));
    }
    if (!p || p[0] === 0) continue;
    for (const [i, k, l] of [[a, b, c], [a, c, b], [b, c, a]]) { oop.push(i, j, k, l); oopK.push(p[0]); }
  }
  const nO = oopK.length, oI = Int32Array.from(oop), oK = Float64Array.from(oopK);

  // ---- torsions
  const tor: number[] = [], torV: number[] = [];
  const triple = (a: number) => nb[a].some((l) => l.order === 3) || nb[a].filter((l) => l.order === 2).length > 1 && nb[a].length === 2 && (z[a] === 6 || z[a] === 7); // linear
  m.bonds.forEach(([j, k, order], bi) => {
    if (nb[j].length < 2 || nb[k].length < 2 || triple(j) || triple(k)) return;
    for (const li of nb[j]) for (const ll of nb[k]) {
      const i = li.to, l = ll.to;
      if (i === k || l === j || i === l) continue;
      const tj = type[j], tk = type[k], bj = bt[bi];
      let first = bj, second = 0;
      if (bj === 0 && order === 1 && !m.aromBond[bi] && (bt[li.bond] === 1 || bt[ll.bond] === 1)) first = 2;
      if (bonded(i, l)) { if (!bonded(i, k) && !bonded(j, l)) { second = first; first = 4; } }
      else if (nb[i].some((x) => bonded(x.to, l)) && (type[i] === 1 || tj === 1 || tk === 1 || type[l] === 1)) { second = first; first = 5; }
      const look = (ty: number, s: number): Row | undefined => {
        const si = s === 1 ? 1 : s === 2 ? 3 : s, sl = s === 1 ? 3 : s === 2 ? 1 : s;
        let ci = t.prop.get(type[i])!.level[si], cj = tj, ck = tk, cl = t.prop.get(type[l])!.level[sl];
        if (cj > ck || (cj === ck && ci > cl)) { [cj, ck] = [ck, cj]; [ci, cl] = [cl, ci]; }
        return t.tor.get(kk(ty, ci, cj, ck, cl));
      };
      let v: Row | undefined, full = false;
      for (let s = 0; s < 4 && !v; s++) { v = look(first, s); full = s === 3; }
      if (!v || (full && first === 5 && second)) for (let s = 0; s < 4; s++) { const w = look(second, s); if (w) { v = w; break; } }
      if (!v) { guessed++; v = torsionRule(m, type, j, k, order, m.aromBond[bi]); }
      if (v[0] || v[1] || v[2]) { tor.push(i, j, k, l); torV.push(v[0], v[1], v[2]); }
    }
  });
  const nT = tor.length / 4, tI = Int32Array.from(tor), tV = Float64Array.from(torV);

  // ---- atoms that are not bonded: three bonds apart or more
  const part = new Int32Array(n).fill(-1);
  for (let a = 0, c = 0; a < n; a++) if (part[a] < 0) { const st = [a]; part[a] = c; while (st.length) for (const l of nb[st.pop()!]) if (part[l.to] < 0) { part[l.to] = c; st.push(l.to); } c++; }
  const pi: number[] = [], pp: number[] = [];
  const V = type.map((x) => t.vdw.get(x)!), near = new Int8Array(n);
  for (let a = 0; a < n; a++) {
    near.fill(0); near[a] = 1;
    for (const l of nb[a]) near[l.to] = 1;
    for (const l of nb[a]) for (const k of nb[l.to]) near[k.to] = 1;
    for (const l of nb[a]) for (const k of nb[l.to]) for (const h of nb[k.to]) if (!near[h.to]) near[h.to] = 2;
    for (let b = a + 1; b < n; b++) {
      if (near[b] === 1 || (o.apart && part[a] !== part[b])) continue;
      const A = V[a], B = V[b], g = (A.r - B.r) / (A.r + B.r);
      let R = 0.5 * (A.r + B.r) * (1 + (A.da === 1 || B.da === 1 ? 0 : 0.2 * (1 - Math.exp(-12 * g * g))));
      let e = (181.16 * A.g * B.g * A.alpha * B.alpha) / ((Math.sqrt(A.alpha / A.n) + Math.sqrt(B.alpha / B.n)) * R ** 6);
      if (A.da + B.da === 3) { R *= 0.8; e *= 0.5; }
      pi.push(a, b);
      pp.push(R, e, 332.0716 * charge[a] * charge[b] * (near[b] === 2 ? 0.75 : 1));
    }
  }
  const nP = pi.length / 2, pI = Int32Array.from(pi), pP = Float64Array.from(pp);

  const parts: EnergyParts = { bond: 0, angle: 0, stretchBend: 0, outOfPlane: 0, torsion: 0, vdw: 0, electrostatic: 0 };
  function energy(x: ArrayLike<number>, G?: Float64Array): number {
    let eB = 0, eA = 0, eS = 0, eO = 0, eT = 0, eV = 0, eE = 0;
    for (let i = 0; i < nB; i++) {
      const a = bA[i] * 3, b = bB[i] * 3, dx = x[a] - x[b], dy = x[a + 1] - x[b + 1], dz = x[a + 2] - x[b + 2];
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9, d = r - bR[i], k = MDYNE * bK[i];
      eB += 0.5 * k * d * d * (1 - 2 * d + (7 / 3) * d * d);
      if (G) { const f = (k * d * (1 - 3 * d + (14 / 3) * d * d)) / r; G[a] += f * dx; G[a + 1] += f * dy; G[a + 2] += f * dz; G[b] -= f * dx; G[b + 1] -= f * dy; G[b + 2] -= f * dz; }
    }
    for (let i = 0; i < nA; i++) {
      const a = aI[i * 4] * 3, b = aI[i * 4 + 1] * 3, c = aI[i * 4 + 2] * 3, p = i * 6;
      let ax = x[a] - x[b], ay = x[a + 1] - x[b + 1], az = x[a + 2] - x[b + 2], cx = x[c] - x[b], cy = x[c + 1] - x[b + 1], cz = x[c + 2] - x[b + 2];
      const ra = Math.sqrt(ax * ax + ay * ay + az * az) || 1e-9, rc = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1e-9;
      ax /= ra; ay /= ra; az /= ra; cx /= rc; cy /= rc; cz /= rc;
      const cos = Math.max(-1, Math.min(1, ax * cx + ay * cy + az * cz)), sin = Math.max(Math.sqrt(1 - cos * cos), 1e-8);
      const th = Math.acos(cos) * DEG - aP[p + 1], k = aP[p];
      const s1 = aP[p + 4], s2 = aP[p + 5], stretch = s1 * (ra - aP[p + 2]) + s2 * (rc - aP[p + 3]);
      let de: number; // by the angle in radians
      if (aI[i * 4 + 3]) { eA += MDYNE * k * (1 + cos); de = -MDYNE * k * sin; }
      else { eA += 0.5 * MDYNE * RAD * RAD * k * th * th * (1 - 0.006981317 * th); de = MDYNE * RAD * k * th * (1 - 1.5 * 0.006981317 * th); }
      eS += MDYNE * RAD * stretch * th;
      if (G) {
        const f = -(de + MDYNE * stretch) / sin, u = MDYNE * RAD * th * s1, w = MDYNE * RAD * th * s2;
        const gx = (f * (cx - cos * ax)) / ra + u * ax, gy = (f * (cy - cos * ay)) / ra + u * ay, gz = (f * (cz - cos * az)) / ra + u * az;
        const hx = (f * (ax - cos * cx)) / rc + w * cx, hy = (f * (ay - cos * cy)) / rc + w * cy, hz = (f * (az - cos * cz)) / rc + w * cz;
        G[a] += gx; G[a + 1] += gy; G[a + 2] += gz; G[c] += hx; G[c + 1] += hy; G[c + 2] += hz; G[b] -= gx + hx; G[b + 1] -= gy + hy; G[b + 2] -= gz + hz;
      }
    }
    for (let i = 0; i < nO; i++) {
      const a = oI[i * 4] * 3, j = oI[i * 4 + 1] * 3, k = oI[i * 4 + 2] * 3, l = oI[i * 4 + 3] * 3;
      // the angle between the bond j-l and the plane of i, j, k: sin = l . (i x k) / |i x k|
      const ax = x[a] - x[j], ay = x[a + 1] - x[j + 1], az = x[a + 2] - x[j + 2], bx = x[k] - x[j], by = x[k + 1] - x[j + 1], bz = x[k + 2] - x[j + 2];
      const cx = x[l] - x[j], cy = x[l + 1] - x[j + 1], cz = x[l + 2] - x[j + 2];
      const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const N = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1e-9, C = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1e-9;
      const s = Math.max(-1, Math.min(1, (nx * cx + ny * cy + nz * cz) / (N * C))), chi = Math.asin(s);
      eO += 0.5 * MDYNE * oK[i] * chi * chi;
      if (G) {
        const f = (MDYNE * oK[i] * chi) / Math.max(Math.sqrt(1 - s * s), 1e-8);
        // ds/dn = (c/C - s n/N)/N; n = a x b, so ds/da = b x g, ds/db = g x a
        const gx = (cx / C - (s * nx) / N) / N, gy = (cy / C - (s * ny) / N) / N, gz = (cz / C - (s * nz) / N) / N;
        const px = f * (by * gz - bz * gy), py = f * (bz * gx - bx * gz), pz = f * (bx * gy - by * gx);
        const qx = f * (gy * az - gz * ay), qy = f * (gz * ax - gx * az), qz = f * (gx * ay - gy * ax);
        const rx = (f * (nx / N - (s * cx) / C)) / C, ry = (f * (ny / N - (s * cy) / C)) / C, rz = (f * (nz / N - (s * cz) / C)) / C;
        G[a] += px; G[a + 1] += py; G[a + 2] += pz; G[k] += qx; G[k + 1] += qy; G[k + 2] += qz; G[l] += rx; G[l + 1] += ry; G[l + 2] += rz;
        G[j] -= px + qx + rx; G[j + 1] -= py + qy + ry; G[j + 2] -= pz + qz + rz;
      }
    }
    for (let i = 0; i < nT; i++) {
      const a = tI[i * 4] * 3, b = tI[i * 4 + 1] * 3, c = tI[i * 4 + 2] * 3, d = tI[i * 4 + 3] * 3;
      const fx = x[a] - x[b], fy = x[a + 1] - x[b + 1], fz = x[a + 2] - x[b + 2], gx = x[b] - x[c], gy = x[b + 1] - x[c + 1], gz = x[b + 2] - x[c + 2];
      const hx = x[d] - x[c], hy = x[d + 1] - x[c + 1], hz = x[d + 2] - x[c + 2];
      const ax = fy * gz - fz * gy, ay = fz * gx - fx * gz, az = fx * gy - fy * gx, bx = hy * gz - hz * gy, by = hz * gx - hx * gz, bz = hx * gy - hy * gx;
      const A2 = ax * ax + ay * ay + az * az, B2 = bx * bx + by * by + bz * bz, g2 = Math.sqrt(gx * gx + gy * gy + gz * gz);
      if (A2 < 1e-10 || B2 < 1e-10 || g2 < 1e-9) { eT += 0.5 * (tV[i * 3] + 2 * tV[i * 3 + 1] + tV[i * 3 + 2]); continue; }
      const ab = Math.sqrt(A2 * B2), cos = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / ab));
      const V1 = tV[i * 3], V2 = tV[i * 3 + 1], V3 = tV[i * 3 + 2], c2 = 2 * cos * cos - 1, c3 = cos * (2 * c2 - 1);
      eT += 0.5 * (V1 * (1 + cos) + V2 * (1 - c2) + V3 * (1 + c3));
      if (G) {
        const sin = ((by * az - bz * ay) * gx + (bz * ax - bx * az) * gy + (bx * ay - by * ax) * gz) / (ab * g2);
        // sin 2p = 2 sin cos, sin 3p = sin (4 cos² - 1)
        const de = 0.5 * sin * (-V1 + 4 * V2 * cos - 3 * V3 * (4 * cos * cos - 1));
        const fa = (-de * g2) / A2, fd = (de * g2) / B2, fg = (de * (fx * gx + fy * gy + fz * gz)) / (A2 * g2), hg = (de * (hx * gx + hy * gy + hz * gz)) / (B2 * g2);
        const mx = fg * ax - hg * bx, my = fg * ay - hg * by, mz = fg * az - hg * bz;
        G[a] += fa * ax; G[a + 1] += fa * ay; G[a + 2] += fa * az; G[d] += fd * bx; G[d + 1] += fd * by; G[d + 2] += fd * bz;
        G[b] += mx - fa * ax; G[b + 1] += my - fa * ay; G[b + 2] += mz - fa * az; G[c] -= mx + fd * bx; G[c + 1] -= my + fd * by; G[c + 2] -= mz + fd * bz;
      }
    }
    for (let i = 0; i < nP; i++) {
      const a = pI[i * 2] * 3, b = pI[i * 2 + 1] * 3, p = i * 3, dx = x[a] - x[b], dy = x[a + 1] - x[b + 1], dz = x[a + 2] - x[b + 2];
      const r = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6, R = pP[p], e = pP[p + 1], q = r / R, q2 = q * q, q6 = q2 * q2 * q2, q7 = q6 * q + 0.12;
      const u = 1.07 / (q + 0.07), u2 = u * u, u7 = u2 * u2 * u2 * u, k = 1.12 / q7, qq = pP[p + 2] / (r + 0.05);
      eV += e * u7 * (k - 2); eE += qq;
      if (G) {
        const f = ((e / R) * u7 * ((-7 * k * q6) / q7 + (14 - 7 * k) / (q + 0.07)) - qq / (r + 0.05)) / r;
        G[a] += f * dx; G[a + 1] += f * dy; G[a + 2] += f * dz; G[b] -= f * dx; G[b + 1] -= f * dy; G[b + 2] -= f * dz;
      }
    }
    parts.bond = eB; parts.angle = eA; parts.stretchBend = eS; parts.outOfPlane = eO; parts.torsion = eT; parts.vdw = eV; parts.electrostatic = eE;
    return eB + eA + eS + eO + eT + eV + eE;
  }
  function stiffness(x: ArrayLike<number>): Float64Array {
    const n3 = 3 * n, H = new Float64Array(n3 * n3), at = new Int32Array(12), b = new Float64Array(12);
    const put = (k: number, w: number) => { for (let p = 0; p < k; p++) for (let q = 0; q < k; q++) if (at[q] <= at[p]) H[at[p] * n3 + at[q]] += w * b[p] * b[q]; };
    const v = (p: number, q: number) => [x[3 * p] - x[3 * q], x[3 * p + 1] - x[3 * q + 1], x[3 * p + 2] - x[3 * q + 2]];
    const set = (slot: number, atom: number, g: number[]) => { for (let c = 0; c < 3; c++) { at[3 * slot + c] = 3 * atom + c; b[3 * slot + c] = g[c]; } };
    for (let i = 0; i < nB; i++) { const d = v(bA[i], bB[i]), L = Math.hypot(d[0], d[1], d[2]) || 1, u = d.map((c) => c / L); set(0, bA[i], u); set(1, bB[i], u.map((c) => -c)); put(6, MDYNE * bK[i]); }
    for (let i = 0; i < nA; i++) {
      const [p, q, s] = [aI[4 * i], aI[4 * i + 1], aI[4 * i + 2]], A = v(p, q), C = v(s, q), ra = Math.hypot(A[0], A[1], A[2]) || 1, rc = Math.hypot(C[0], C[1], C[2]) || 1;
      const cos = (A[0] * C[0] + A[1] * C[1] + A[2] * C[2]) / (ra * rc), sin = Math.max(0.2, Math.sqrt(Math.max(0, 1 - cos * cos)));
      const g = A.map((c, k) => (cos * c / ra - C[k] / rc) / (ra * sin)), h = C.map((c, k) => (cos * c / rc - A[k] / ra) / (rc * sin));
      set(0, p, g); set(1, s, h); set(2, q, g.map((c, k) => -c - h[k])); put(9, MDYNE * aP[6 * i]);
    }
    for (let i = 0; i < nT; i++) {
      const [p, q, s, t] = [tI[4 * i], tI[4 * i + 1], tI[4 * i + 2], tI[4 * i + 3]], F = v(p, q), G = v(q, s), K = v(t, s);
      const A = [F[1] * G[2] - F[2] * G[1], F[2] * G[0] - F[0] * G[2], F[0] * G[1] - F[1] * G[0]], B = [K[1] * G[2] - K[2] * G[1], K[2] * G[0] - K[0] * G[2], K[0] * G[1] - K[1] * G[0]];
      const A2 = A[0] ** 2 + A[1] ** 2 + A[2] ** 2, B2 = B[0] ** 2 + B[1] ** 2 + B[2] ** 2, L = Math.hypot(G[0], G[1], G[2]);
      if (A2 < 0.05 || B2 < 0.05) continue;
      const fg = (F[0] * G[0] + F[1] * G[1] + F[2] * G[2]) / (A2 * L), hg = (K[0] * G[0] + K[1] * G[1] + K[2] * G[2]) / (B2 * L);
      const a = A.map((c) => (-L * c) / A2), d = B.map((c) => (L * c) / B2), mid = A.map((c, k) => fg * c - hg * B[k]);
      set(0, p, a); set(1, t, d); set(2, q, mid.map((c, k) => c - a[k])); set(3, s, mid.map((c, k) => -c - d[k]));
      put(12, 0.5 * (Math.abs(tV[3 * i]) + 4 * Math.abs(tV[3 * i + 1]) + 9 * Math.abs(tV[3 * i + 2])));
    }
    return H;
  }
  return { n, type, charge, guessed, stiffness, energy, parts: (x) => { energy(x); return { ...parts }; } };
}

/** V1, V2, V3 for a bond that is not in the torsion table (MMFF.V, page 631). */
function torsionRule(m: Mol, type: number[], j: number, k: number, order: number, arom: boolean): Row {
  const t = T(), J = t.prop.get(type[j])!, K = t.prop.get(type[k])!, a = m.z[j], b = m.z[k];
  const v2 = (beta: number, pi: number): Row => [0, beta * pi * Math.sqrt((TOR_U[a] ?? 0) * (TOR_U[b] ?? 0)), 0];
  const v3 = (): Row => [0, 0, Math.sqrt((TOR_V[a] ?? 0) * (TOR_V[b] ?? 0)) / ((J.crd - 1) * (K.crd - 1))];
  if (J.linh || K.linh) return [0, 0, 0];
  if (J.arom && K.arom && arom) return v2((J.val === 3 && K.val === 4) || (J.val === 4 && K.val === 3) ? 3 : 6, !J.pilp && !K.pilp ? 0.5 : 0.3);
  if (order === 2 && !arom) return v2(6, J.mltb === 2 && K.mltb === 2 ? 1 : 0.4);
  if (J.crd === 4 && K.crd === 4) return v3();
  if (J.crd === 4 || K.crd === 4) {
    const X = J.crd === 4 ? K : J;
    return (X.crd === 3 && (X.val === 4 || X.val === 34 || X.mltb)) || (X.crd === 2 && (X.val === 3 || X.mltb)) ? [0, 0, 0] : v3();
  }
  if ((order === 1 && !arom && J.mltb && K.mltb) || (J.mltb && K.pilp) || (J.pilp && K.mltb)) {
    const pair = (X: Prop) => (X.mltb === 1 ? 0.5 : rowOf(a) === 1 && rowOf(b) === 1 ? 0.3 : 0.15);
    if (J.pilp && K.pilp) return [0, 0, 0];
    if (J.pilp && K.mltb) return v2(6, pair(J));
    if (K.pilp && J.mltb) return v2(6, pair(K));
    if ((J.mltb === 1 || K.mltb === 1) && (a !== 6 || b !== 6)) return v2(6, 0.4);
    return v2(6, 0.15);
  }
  if ((a === 8 || a === 16) && (b === 8 || b === 16)) return [0, -Math.sqrt(TOR_W[a] * TOR_W[b]), 0];
  return v3();
}
