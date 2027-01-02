// Better 3D shapes with the MMFF94 force field: take a shape down to the nearest energy minimum, and look for the
// shape with the lowest energy among many.
//
// The search is the "Monte Carlo multiple minimum" method (Chang, Guida, Still, J. Am. Chem. Soc. 1989, 111, 4379):
// turn a few bonds of a shape found earlier, take the result downhill, keep it when it is new and low enough.
// Rings are changed by turning a piece of the ring about the line between two of its atoms; an amine can turn inside out.
// Every move turns whole pieces, so stereocentres stay as they are; that, and every double bond, is checked afterwards.
//
// Energies are for one molecule in vacuum, without a solvent and without entropy. Everything is deterministic: the same
// structure always gives the same answer. Both parts are generators, so a caller can work in short slices.

import { Bond3, build3D, Build3DOptions, Model3D } from "./geom3d";
import type { ChemDoc } from "./model";
import { atomicNumber } from "./elements";
import { EnergyParts, ForceField, MMFFMol, mmffSetup } from "./mmff";

const VALENCE: Record<string, number> = { H: 1, C: 4, N: 3, O: 2, F: 1, Si: 4, P: 3, S: 2, Cl: 1, Br: 1, I: 1 };

/** Single and double bonds for the bonds a model calls aromatic; null when it cannot be done. */
function plainOrders(m: Model3D): number[] | null {
  const order = m.bonds.map((b) => (b.order === 1.5 || b.order === 4 ? 1 : b.order)), sum = m.atoms.map(() => 0);
  const arom = m.bonds.map((b) => b.order === 1.5 || b.order === 4);
  m.bonds.forEach((b, i) => { sum[b.a] += order[i]; sum[b.b] += order[i]; });
  const at: number[][] = m.atoms.map(() => []);
  m.bonds.forEach((b, i) => { if (arom[i]) { at[b.a].push(i); at[b.b].push(i); } });
  const need = m.atoms.map((a, i) => {
    if (!at[i].length) return false;
    const c = a.charge, full = a.el === "C" || a.el === "Si" ? 4 - Math.abs(c) : (VALENCE[a.el] ?? 0) + c;
    return full - sum[i] >= 1;
  });
  // a partner for every atom that needs one: matching with paths that swap single and double
  const mate = m.atoms.map(() => -1);
  const other = (b: Bond3, i: number) => (b.a === i ? b.b : b.a);
  const grow = (i: number, seen: Set<number>): boolean => {
    for (const k of at[i]) {
      const j = other(m.bonds[k], i);
      if (!need[j] || seen.has(j)) continue;
      seen.add(j);
      if (mate[j] < 0 || (!seen.has(mate[j]) && (seen.add(mate[j]), grow(mate[j], seen)))) { mate[j] = i; mate[i] = j; return true; }
    }
    return false;
  };
  for (let i = 0; i < need.length; i++) if (need[i] && mate[i] < 0 && !grow(i, new Set([i]))) return null;
  m.bonds.forEach((b, k) => { if (arom[k] && mate[b.a] === b.b) order[k] = 2; });
  return order;
}

export const MAX_MMFF = 400;

/** The molecule of a model for the force field, or a sentence saying why it cannot be used. */
export function forceFieldInput(m: Model3D): MMFFMol | string {
  if (m.atoms.length > MAX_MMFF) return `Too large to optimize: ${m.atoms.length} atoms, the most is ${MAX_MMFF}.`;
  if (m.atoms.some((a) => a.label || !atomicNumber(a.el))) return "An optimized shape needs real atoms: R groups and query atoms have no energy.";
  if (m.bonds.some((b) => b.gives)) return "MMFF94 has no parameters for bonds to metals.";
  const order = plainOrders(m);
  if (!order) return "The double bonds of an aromatic ring could not be placed.";
  const charge = m.atoms.map((a) => a.charge), sum = m.atoms.map(() => 0);
  m.bonds.forEach((b, i) => { sum[b.a] += order[i]; sum[b.b] += order[i]; });
  // N(=O)=O is written N+(=O)O-
  m.bonds.forEach((b, i) => {
    for (const [n, o] of [[b.a, b.b], [b.b, b.a]]) if (m.atoms[n].el === "N" && m.atoms[o].el === "O" && order[i] === 2 && sum[n] === 5 && !charge[n]) { order[i] = 1; sum[n]--; sum[o]--; charge[n] = 1; charge[o] = -1; }
  });
  const open = m.atoms.findIndex((a, i) => (a.el === "C" ? sum[i] < 4 - Math.abs(charge[i]) : (a.el === "N" || a.el === "O") && sum[i] < VALENCE[a.el] + charge[i]));
  if (open >= 0) return m.atoms.some((a) => a.el === "H") ? `An atom (${m.atoms[open].el}) has too few bonds for the force field: hydrogens are missing, or it is a radical.` : "The file has no hydrogen atoms. The force field needs them all.";
  return { el: m.atoms.map((a) => a.el), charge, bonds: m.bonds.map((b, i) => [b.a, b.b, order[i]]) };
}

export const coordinates = (m: Model3D): Float64Array => { const x = new Float64Array(3 * m.atoms.length); m.atoms.forEach((a, i) => { x[3 * i] = a.x; x[3 * i + 1] = a.y; x[3 * i + 2] = a.z; }); return x; };

// --------------------------------------------------------------------------------------------- downhill

export interface Minimum { energy: number; steps: number; done: boolean }

/**
 * Downhill to the nearest minimum (limited-memory BFGS). Changes x. Stops when the forces are below `force`
 * (kcal/mol/Å, root mean square), or after `most` steps; yields every few steps.
 */
export function* descend(ff: Pick<ForceField, "energy"> & { stiffness?: ForceField["stiffness"] }, x: Float64Array, o: { force?: number; most?: number; giveUp?: number; /** the start is a good shape already */ gentle?: boolean } = {}): Generator<void, Minimum> {
  const n = x.length, most = o.most ?? 2000, limit = (o.force ?? 0.01) ** 2 * n, M = 12, gentle = o.gentle ?? false;
  let g = new Float64Array(n), gn = new Float64Array(n), xn = new Float64Array(n);
  const d = new Float64Array(n), S: Float64Array[] = [], Y: Float64Array[] = [], R: number[] = [], al: number[] = [];
  // where the bonds and angles are stiff is known beforehand; that saves most of the steps (too much work for a large molecule)
  const stiff = n <= 450 && ff.stiffness ? ff.stiffness : null;
  let C: Float64Array | null = null, away = 0;
  let e = ff.energy(x, g), steps = 0;
  const dot = (a: Float64Array, b: Float64Array) => { let s = 0; for (let i = 0; i < n; i++) s += a[i] * b[i]; return s; };
  for (; steps < most; steps++) {
    const gg = dot(g, g);
    if (gg < limit) return { energy: e, steps, done: true };
    if (steps % 8 === 7) yield;
    if (o.giveUp !== undefined && ((steps === 50 && e > o.giveUp + 30 + n / 3) || (steps === 120 && e > o.giveUp + 8))) return { energy: e, steps, done: false };
    for (let i = 0; i < n; i++) d[i] = -g[i];
    for (let k = S.length - 1; k >= 0; k--) { const a = (al[k] = R[k] * dot(S[k], d)); const y = Y[k]; for (let i = 0; i < n; i++) d[i] -= a * y[i]; }
    if (stiff) {
      if (!C || away > 4) { C = factor(stiff(x), n, SOFT); away = 0; }
      solve(C, n, d);
    } else if (S.length) { const k = S.length - 1, f = 1 / (R[k] * dot(Y[k], Y[k])); for (let i = 0; i < n; i++) d[i] *= f; }
    for (let k = 0; k < S.length; k++) { const b = R[k] * dot(Y[k], d), a = al[k] - b, s = S[k]; for (let i = 0; i < n; i++) d[i] += a * s[i]; }
    let slope = dot(d, g);
    if (!(slope < 0)) { S.length = Y.length = R.length = 0; for (let i = 0; i < n; i++) d[i] = -g[i]; if (stiff && C) solve(C, n, d); slope = dot(d, g); }
    // no atom moves more than 0.3 Å in one step, less at the start, so that no stereocentre can slip through
    let far = 0;
    for (let i = 0; i < n; i++) far = Math.max(far, Math.abs(d[i]));
    let t = S.length || stiff ? Math.min(1, (steps < 25 && !gentle ? 0.08 : 0.3) / far) : Math.min(0.1 / far, 1 / Math.sqrt(gg));
    let en = e, ok = false;
    for (let k = 0; k < 20; k++) {
      for (let i = 0; i < n; i++) xn[i] = x[i] + t * d[i];
      gn.fill(0);
      en = ff.energy(xn, gn);
      if (en <= e + 1e-4 * t * slope) { ok = true; break; }
      const back = (-slope * t) / (2 * (en - e - slope * t)); // the lowest point of a parabola
      t *= Number.isFinite(back) ? Math.max(0.1, Math.min(0.5, back)) : 0.1;
    }
    if (!ok) { if (!S.length) return { energy: e, steps, done: gg < 100 * limit }; S.length = Y.length = R.length = 0; continue; }
    const s = new Float64Array(n), y = new Float64Array(n);
    for (let i = 0; i < n; i++) { s[i] = xn[i] - x[i]; y[i] = gn[i] - g[i]; }
    const sy = dot(s, y);
    if (sy > 1e-10) { S.push(s); Y.push(y); R.push(1 / sy); if (S.length > M) { S.shift(); Y.shift(); R.shift(); } }
    away += far * t;
    x.set(xn); e = en; [g, gn] = [gn, g];
  }
  return { energy: e, steps, done: false };
}

/** The least stiffness of any direction, in kcal/mol/Å²: atoms that only touch are this soft. */
const SOFT = 8;

/** Cholesky: H + soft = L Lᵀ, row by row in place; the diagonal holds 1/L. */
function factor(H: Float64Array, n: number, soft: number): Float64Array {
  for (let i = 0; i < n; i++) {
    const ri = i * n;
    for (let j = 0; j <= i; j++) {
      const rj = j * n;
      let s = H[ri + j];
      for (let k = 0; k < j; k++) s -= H[ri + k] * H[rj + k];
      if (i === j) H[ri + i] = 1 / Math.sqrt(Math.max(s + soft, 1e-6)); else H[ri + j] = s * H[rj + j];
    }
  }
  return H;
}
function solve(L: Float64Array, n: number, d: Float64Array) {
  for (let i = 0; i < n; i++) { const r = i * n; let s = d[i]; for (let k = 0; k < i; k++) s -= L[r + k] * d[k]; d[i] = s * L[r + i]; }
  for (let i = n - 1; i >= 0; i--) { const r = i * n, v = (d[i] *= L[r + i]); for (let k = 0; k < i; k++) d[k] -= L[r + k] * v; }
}

function finish<T>(g: Generator<unknown, T>): T { for (;;) { const r = g.next(); if (r.done) return r.value; } }

// --------------------------------------------------------------------------------------------- what must not change

interface Hand { c: number; a: number; b: number; d: number; sign: number }
interface Side { i: number; a: number; b: number; j: number; cis: boolean }

const volume = (x: Float64Array, c: number, a: number, b: number, d: number) => {
  const C = 3 * c, A = 3 * a, B = 3 * b, D = 3 * d;
  const ux = x[A] - x[C], uy = x[A + 1] - x[C + 1], uz = x[A + 2] - x[C + 2], vx = x[B] - x[C], vy = x[B + 1] - x[C + 1], vz = x[B + 2] - x[C + 2], wx = x[D] - x[C], wy = x[D + 1] - x[C + 1], wz = x[D + 2] - x[C + 2];
  return ux * (vy * wz - vz * wy) + uy * (vz * wx - vx * wz) + uz * (vx * wy - vy * wx);
};
const isCis = (x: Float64Array, i: number, a: number, b: number, j: number) => {
  const v = (p: number, q: number) => [x[3 * p] - x[3 * q], x[3 * p + 1] - x[3 * q + 1], x[3 * p + 2] - x[3 * q + 2]];
  const ax = v(b, a), u = v(i, a), w = v(j, b), L = ax[0] ** 2 + ax[1] ** 2 + ax[2] ** 2;
  const pu = (u[0] * ax[0] + u[1] * ax[1] + u[2] * ax[2]) / L, pw = (w[0] * ax[0] + w[1] * ax[1] + w[2] * ax[2]) / L;
  return [0, 1, 2].reduce((s, k) => s + (u[k] - pu * ax[k]) * (w[k] - pw * ax[k]), 0) > 0;
};

/** |k| - k cos(torsion i-a-b-j), and its gradient: k > 0 holds the torsion at 0, k < 0 at 180 degrees. */
function turnCost(x: ArrayLike<number>, i: number, a: number, b: number, j: number, k: number, g?: Float64Array): number {
  const I = 3 * i, A = 3 * a, B = 3 * b, J = 3 * j;
  const fx = x[I] - x[A], fy = x[I + 1] - x[A + 1], fz = x[I + 2] - x[A + 2], gx = x[A] - x[B], gy = x[A + 1] - x[B + 1], gz = x[A + 2] - x[B + 2], hx = x[J] - x[B], hy = x[J + 1] - x[B + 1], hz = x[J + 2] - x[B + 2];
  const ax = fy * gz - fz * gy, ay = fz * gx - fx * gz, az = fx * gy - fy * gx, bx = hy * gz - hz * gy, by = hz * gx - hx * gz, bz = hx * gy - hy * gx;
  const A2 = ax * ax + ay * ay + az * az, B2 = bx * bx + by * by + bz * bz, L = Math.sqrt(gx * gx + gy * gy + gz * gz);
  if (A2 < 1e-9 || B2 < 1e-9) return Math.abs(k);
  const ab = Math.sqrt(A2 * B2), cos = (ax * bx + ay * by + az * bz) / ab;
  if (g) {
    const de = (k * ((by * az - bz * ay) * gx + (bz * ax - bx * az) * gy + (bx * ay - by * ax) * gz)) / (ab * L);
    const p = (-de * L) / A2, q = (de * L) / B2, u = (de * (fx * gx + fy * gy + fz * gz)) / (A2 * L), w = (de * (hx * gx + hy * gy + hz * gz)) / (B2 * L);
    const m = [u * ax - w * bx, u * ay - w * by, u * az - w * bz], P = [p * ax, p * ay, p * az], Q = [q * bx, q * by, q * bz];
    for (let c = 0; c < 3; c++) { g[I + c] += P[c]; g[J + c] += Q[c]; g[A + c] += m[c] - P[c]; g[B + c] -= m[c] + Q[c]; }
  }
  return Math.abs(k) - k * cos;
}

/** the nitrogen of C=N-H */
const loose = (mol: MMFFMol, nb: number[][], i: number) => mol.el[i] === "N" && nb[i].length === 2 && nb[i].some((j) => mol.el[j] === "H");
/** Stereocentres and double bonds of a molecule, with the hand and the side they have at x. */
function stereo(mol: MMFFMol, nb: number[][], x: Float64Array) {
  const hands: Hand[] = [], sides: Side[] = [];
  nb.forEach((L, c) => {
    const el = mol.el[c], hs = L.filter((j) => mol.el[j] === "H").length;
    const held = L.length === 4 ? hs < 2 : L.length === 3 && (el === "S" || el === "P" || el === "Se"); // an amine may turn inside out
    if (!held) return;
    const V = volume(x, c, L[0], L[1], L[2]);
    if (L.length === 4 || Math.abs(V) > 0.8) hands.push({ c, a: L[0], b: L[1], d: L[2], sign: Math.sign(V) });
  });
  const double = new Int8Array(nb.length);
  for (const [a, b, order] of mol.bonds) if (order === 2) { double[a]++; double[b]++; }
  const straight = (i: number) => nb[i].length === 2 && double[i] === 2;
  for (const [a, b, order] of mol.bonds) {
    if (order !== 2) continue;
    const i = nb[a].find((k) => k !== b), j = nb[b].find((k) => k !== a);
    if (i === undefined || j === undefined || nb[a].length > 3 || nb[b].length > 3) continue;
    // a straight atom (N=C=S) has no sides, and the hydrogen of C=N-H changes sides by itself
    if (straight(a) || straight(b) || loose(mol, nb, a) || loose(mol, nb, b)) continue;
    sides.push({ i, a, b, j, cis: isCis(x, i, a, b, j) });
  }
  // the shape of a real centre: three bonds and the volume between them, for each three of its neighbours
  const all: Array<[number, number, number, number, number]> = [];
  for (const h of hands) {
    const L = nb[h.c], d = (i: number) => Math.hypot(x[3 * i] - x[3 * h.c], x[3 * i + 1] - x[3 * h.c + 1], x[3 * i + 2] - x[3 * h.c + 2]);
    for (let leave = L.length - 1; leave >= (L.length === 4 ? 0 : L.length - 1); leave--) {
      const t = L.length === 4 ? L.filter((_, k) => k !== leave) : L;
      all.push([h.c, t[0], t[1], t[2], (L.length === 4 && leave % 2 === 0 ? -h.sign : h.sign) * 0.55 * d(t[0]) * d(t[1]) * d(t[2])]);
    }
  }
  /** an energy that pushes back whatever is about to turn over */
  const hold = (y: ArrayLike<number>, k: number, g?: Float64Array): number => {
    let e = 0;
    for (const [c, p, q, r, want] of all) {
      const C = 3 * c, P = 3 * p, Q = 3 * q, R = 3 * r;
      const ux = y[P] - y[C], uy = y[P + 1] - y[C + 1], uz = y[P + 2] - y[C + 2], vx = y[Q] - y[C], vy = y[Q + 1] - y[C + 1], vz = y[Q + 2] - y[C + 2], wx = y[R] - y[C], wy = y[R + 1] - y[C + 1], wz = y[R + 2] - y[C + 2];
      const ax = vy * wz - vz * wy, ay = vz * wx - vx * wz, az = vx * wy - vy * wx, d = ux * ax + uy * ay + uz * az - want;
      if (d * want >= 0) continue;
      e += k * d * d;
      if (!g) continue;
      const f = 2 * k * d, bx = wy * uz - wz * uy, by = wz * ux - wx * uz, bz = wx * uy - wy * ux, cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
      g[P] += f * ax; g[P + 1] += f * ay; g[P + 2] += f * az; g[Q] += f * bx; g[Q + 1] += f * by; g[Q + 2] += f * bz; g[R] += f * cx; g[R + 1] += f * cy; g[R + 2] += f * cz;
      g[C] -= f * (ax + bx + cx); g[C + 1] -= f * (ay + by + cy); g[C + 2] -= f * (az + bz + cz);
    }
    for (const t of sides) e += turnCost(y, t.i, t.a, t.b, t.j, t.cis ? k : -k, g);
    return e;
  };
  return Object.assign((y: Float64Array) => hands.every((h) => Math.sign(volume(y, h.c, h.a, h.b, h.d)) === h.sign) && sides.every((s) => isCis(y, s.i, s.a, s.b, s.j) === s.cis), { hold });
}

// --------------------------------------------------------------------------------------------- moves

/** Turn the atoms of `set` about the line from atom a to atom b. */
function turn(x: Float64Array, a: number, b: number, set: Int32Array, angle: number) {
  const ox = x[3 * a], oy = x[3 * a + 1], oz = x[3 * a + 2];
  turnAxis(x, ox, oy, oz, x[3 * b] - ox, x[3 * b + 1] - oy, x[3 * b + 2] - oz, set, angle);
}
function turnAxis(x: Float64Array, ox: number, oy: number, oz: number, ux: number, uy: number, uz: number, set: Int32Array, angle: number) {
  const L = Math.hypot(ux, uy, uz) || 1; ux /= L; uy /= L; uz /= L;
  const c = Math.cos(angle), s = Math.sin(angle);
  for (const i of set) {
    const k = 3 * i, px = x[k] - ox, py = x[k + 1] - oy, pz = x[k + 2] - oz, d = (px * ux + py * uy + pz * uz) * (1 - c);
    x[k] = ox + px * c + (uy * pz - uz * py) * s + ux * d;
    x[k + 1] = oy + py * c + (uz * px - ux * pz) * s + uy * d;
    x[k + 2] = oz + pz * c + (ux * py - uy * px) * s + uz * d;
  }
}

interface Move { kind: "bond" | "amide" | "ring" | "amine"; a: number; b: number; set: Int32Array; rest?: number[] }

/** The atoms reached from `from` without passing `stop`. */
function reach(nb: number[][], from: number, stop: number[]): Int32Array {
  const seen = new Set([...stop, from]), list = [from];
  for (const i of list) for (const j of nb[i]) if (!seen.has(j)) { seen.add(j); list.push(j); }
  return Int32Array.from(list);
}

/** Every way to change the shape of this molecule without breaking a bond. */
function movesOf(mol: MMFFMol, nb: number[][], type: number[], x: Float64Array): Move[] {
  const out: Move[] = [], n = nb.length;
  const order = new Map<number, number>();
  for (const [a, b, o] of mol.bonds) { order.set(a * n + b, o); order.set(b * n + a, o); }
  const ordersAt = (i: number) => nb[i].map((j) => order.get(i * n + j)!);
  const linear = (i: number) => nb[i].length === 2 && (ordersAt(i).includes(3) || ordersAt(i).filter((v) => v === 2).length === 2);
  const same = (i: number, from: number) => { const r = nb[i].filter((j) => j !== from); return r.length === 3 && r.every((j) => nb[j].length === 1 && mol.el[j] === mol.el[r[0]]); }; // CH3, CF3, NH3+
  const ring: Array<[number, number]> = [];
  for (const [a, b, o] of mol.bonds) {
    if (nb[a].length < 2 || nb[b].length < 2) continue;
    const A = reach(nb, a, [b]), inRing = A.some((i) => i !== a && nb[b].includes(i));
    if (inRing) { ring.push([a, b]); continue; }
    if (o === 2 && !linear(a) && !linear(b) && (loose(mol, nb, a) || loose(mol, nb, b))) { const [c, d] = loose(mol, nb, a) ? [b, a] : [a, b]; out.push({ kind: "amide", a: c, b: d, set: Int32Array.from(nb[d].filter((i) => i !== c)) }); continue; }
    if (o !== 1 || linear(a) || linear(b) || same(a, b) || same(b, a)) continue;
    const B = reach(nb, b, [a]), flip = A.length < B.length, amide = (type[a] === 3 && type[b] === 10) || (type[a] === 10 && type[b] === 3);
    out.push({ kind: amide ? "amide" : "bond", a, b, set: (flip ? A : B).filter((i) => i !== a && i !== b) });
  }
  // rings: a piece between two ring atoms that holds on to the rest at those two atoms only
  const inRing = new Set(ring.flat()), flat = new Set<number>();
  for (let i = 0; i < n; i++) if ([37, 38, 39, 44, 58, 59, 63, 64, 65, 66, 69, 76, 78, 79, 80, 81, 82].includes(type[i])) flat.add(i);
  const list = [...inRing];
  for (const a of list) for (const b of list) {
    if (b <= a || nb[a].includes(b) || (flat.has(a) && flat.has(b))) continue;
    const pieces: Int32Array[] = [], seen = new Set<number>();
    for (const s of nb[a]) {
      if (seen.has(s) || !inRing.has(s)) continue;
      const p = reach(nb, s, [a, b]);
      p.forEach((i) => seen.add(i));
      if (p.some((i) => nb[b].includes(i))) pieces.push(p);
    }
    if (pieces.length < 2) continue;
    pieces.sort((p, q) => p.length - q.length).slice(0, -1).forEach((set) => out.push({ kind: "ring", a, b, set }));
    if (out.length > 1500) break;
  }
  // amines that are not flat
  for (let i = 0; i < n; i++) {
    if (![8, 10, 40, 43].includes(type[i]) || nb[i].length !== 3 || Math.abs(volume(x, i, nb[i][0], nb[i][1], nb[i][2])) < 0.15) continue;
    const arm = nb[i].map((j) => ({ j, set: reach(nb, j, [i]) })).filter(({ j, set }) => !nb[i].some((k) => k !== j && set.includes(k))).sort((p, q) => p.set.length - q.set.length)[0];
    if (arm) out.push({ kind: "amine", a: i, b: arm.j, set: arm.set, rest: nb[i].filter((k) => k !== arm.j) });
  }
  return out;
}

function apply(x: Float64Array, m: Move, rnd: () => number) {
  if (m.kind === "amine") {
    // the arm goes to the other side of the plane through the nitrogen and its two other neighbours
    const [p, q] = m.rest!, N = 3 * m.a, v = (i: number) => [x[3 * i] - x[N], x[3 * i + 1] - x[N + 1], x[3 * i + 2] - x[N + 2]];
    const P = v(p), Q = v(q), d = v(m.b), nx = P[1] * Q[2] - P[2] * Q[1], ny = P[2] * Q[0] - P[0] * Q[2], nz = P[0] * Q[1] - P[1] * Q[0];
    const L = Math.hypot(nx, ny, nz) || 1, D = Math.hypot(d[0], d[1], d[2]) || 1, s = (d[0] * nx + d[1] * ny + d[2] * nz) / (L * D);
    turnAxis(x, x[N], x[N + 1], x[N + 2], d[1] * nz - d[2] * ny, d[2] * nx - d[0] * nz, d[0] * ny - d[1] * nx, m.set, -2 * Math.asin(Math.max(-1, Math.min(1, s))));
    return;
  }
  const angle = m.kind === "amide" ? Math.PI + (rnd() - 0.5) * 0.5 : m.kind === "ring" ? (rnd() < 0.5 ? -1 : 1) * (1.2 + rnd() * 1.4) : Math.PI / 4 + rnd() * 1.5 * Math.PI;
  turn(x, m.a, m.b, m.set, angle);
}

/** A start shape where atoms sit inside each other only costs time. */
function tooClose(x: Float64Array, nb: number[][], heavy: number[]): boolean {
  for (let p = 0; p < heavy.length; p++) for (let q = p + 1; q < heavy.length; q++) {
    const i = heavy[p], j = heavy[q], d = (x[3 * i] - x[3 * j]) ** 2 + (x[3 * i + 1] - x[3 * j + 1]) ** 2 + (x[3 * i + 2] - x[3 * j + 2]) ** 2;
    if (d < 1.2 && !nb[i].includes(j)) return true;
  }
  return false;
}

// --------------------------------------------------------------------------------------------- the search

export interface Conformer {
  /** kcal/mol above the lowest one */
  rel: number;
  energy: number;
  /** how much of the molecules would have this shape at 25 °C, from the energies alone (0 to 1) */
  share: number;
  x: Float64Array;
  /** how often the search came to this shape */
  found: number;
}
export interface SearchResult {
  list: Conformer[];
  tried: number;
  /** false when it was stopped, or ran out of tries before the lowest shape came back a few times */
  settled: boolean;
  /** bonds and rings that can change shape; 0: there is only one shape */
  moves: number;
  /** the minimum nearest to the start shape, kcal/mol above the lowest */
  start: number;
}
export interface SearchOptions { tries?: number; /** keep shapes up to this many kcal/mol above the lowest */ window?: number; keep?: number; /** asked before every try: true ends the search */ stop?: () => boolean }

function random(seed: number) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** All distances between the heavy atoms (and hydrogens on N, O, S), sorted: the same for a shape and its mirror image. */
function signature(x: Float64Array, pick: number[]): Float64Array {
  const d = new Float64Array((pick.length * (pick.length - 1)) / 2);
  let k = 0;
  for (let p = 0; p < pick.length; p++) for (let q = p + 1; q < pick.length; q++) { const i = 3 * pick[p], j = 3 * pick[q]; d[k++] = Math.sqrt((x[i] - x[j]) ** 2 + (x[i + 1] - x[j + 1]) ** 2 + (x[i + 2] - x[j + 2]) ** 2); }
  return d.sort();
}

const distance2 = (a: Float64Array, b: Float64Array) => { let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return s; };

/** Yields the number of tries so far and the shapes kept, so that a caller can show progress and stop at any time. */
export function* searchConformers(mol: MMFFMol, ff: ForceField, start: Float64Array, o: SearchOptions = {}): Generator<{ tried: number; of: number; kept: number } | undefined, SearchResult> {
  const n = mol.el.length, nb: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b] of mol.bonds) { nb[a].push(b); nb[b].push(a); }
  // shapes a little too high are kept as stepping stones: a ring turns over by way of a boat
  const window = o.window ?? 6, wide = Math.max(window, 10), keep = o.keep ?? 50, right = stereo(mol, nb, start);
  const heavy = mol.el.map((e, i) => (e === "H" ? -1 : i)).filter((i) => i >= 0);
  const pick = mol.el.map((e, i) => (e !== "H" || (nb[i].length && mol.el[nb[i][0]] !== "C") ? i : -1)).filter((i) => i >= 0);
  const pool: Array<{ e: number; x: Float64Array; sig: Float64Array; found: number; used: number }> = [];
  let low = Infinity;
  const add = (e: number, x: Float64Array) => {
    const sig = signature(x, pick);
    for (const c of pool) {
      if (Math.abs(c.e - e) > 0.05) continue;
      if (distance2(c.sig, sig) <= 0.0064 * sig.length) { c.found++; if (e < c.e) { c.e = e; c.x = x; c.sig = sig; } low = Math.min(low, e); return; }
    }
    pool.push({ e, x, sig, found: 1, used: 0 });
    low = Math.min(low, e);
    pool.sort((p, q) => p.e - q.e);
    while (pool.length > 400 || (pool.length > 1 && pool[pool.length - 1].e > low + wide)) pool.pop();
  };
  // a crowded shape can throw a centre or a double bond over: then once more, held in its place for the first part of the way
  const held = { energy: (y: ArrayLike<number>, g?: Float64Array) => ff.energy(y, g) + right.hold(y, 60, g) };
  const x0 = Float64Array.from(start);
  yield* slices(descend(ff, x0));
  if (!right(x0)) {
    x0.set(start); yield* slices(descend(held, x0, { most: 400, force: 0.5 }));
    yield* slices(descend(ff, x0));
  }
  if (!right(x0)) { x0.set(start); yield* slices(descend(held, x0, { most: 400, force: 0.5 })); if (!right(x0)) x0.set(start); } // no minimum from here: only a place to start from
  const began = ff.energy(x0);
  add(began, x0);
  const moves = movesOf(mol, nb, ff.type, x0), bonds = moves.filter((m) => m.kind !== "ring"), rings = moves.filter((m) => m.kind === "ring");
  // ring moves are many for one ring: count them by the ring atoms they turn about
  const freedom = bonds.length + Math.min(rings.length, new Set(rings.flatMap((m) => [m.a, m.b])).size);
  const tries = moves.length ? o.tries ?? Math.min(2000, 30 + 25 * freedom + 2 * freedom * freedom) : 0;
  const rnd = random(20240101);
  let tried = 0, flips = 0, settled = !moves.length;
  for (; tried < tries; tried++) {
    yield { tried, of: tries, kept: pool.length };
    if (o.stop?.()) break;
    if (pool[0].found >= 12 + freedom && tried > tries / 3) { settled = true; break; }
    // from the shapes that were used least, the lower ones first
    const near = pool.filter((c) => c.e < low + wide);
    const from = near.reduce((p, c) => (c.used < p.used ? c : p));
    from.used++;
    const x = Float64Array.from(from.x);
    const some = (list: Move[]) => { const k = Math.min(list.length, 1 + Math.floor(rnd() * rnd() * Math.min(5, list.length))); for (let i = 0; i < k; i++) apply(x, list[Math.floor(rnd() * list.length)], rnd); };
    const onRings = rings.length > 0 && (!bonds.length || rnd() < 0.4);
    if (onRings) some(rings);
    if (!onRings || (bonds.length && rnd() < 0.3)) some(bonds);
    if (tooClose(x, nb, heavy)) continue;
    const from0 = flips > 3 ? Float64Array.from(x) : null;
    let r = yield* slices(descend(ff, x, { giveUp: low + wide, force: 0.15 }));
    if (Number.isFinite(r.energy) && !right(x)) {
      flips++;
      if (from0) { x.set(from0); yield* slices(descend(held, x, { most: 300, force: 0.5 })); r = yield* slices(descend(ff, x, { giveUp: low + wide, force: 0.15 })); }
    }
    if (!Number.isFinite(r.energy) || r.energy > low + wide + 0.5 || !right(x)) continue;
    // on the way to a shape that is known already: no need to go all the way
    const sig = signature(x, pick), known = pool.find((c) => r.energy - c.e > -0.02 && r.energy - c.e < 0.25 && distance2(c.sig, sig) <= 0.0016 * sig.length);
    if (known) { known.found++; continue; }
    const end = yield* slices(descend(ff, x, { force: 0.02 }));
    if (right(x)) add(end.energy, x);
  }
  if (pool[0].found >= 3) settled = true;
  // the last digits of the ones that are kept
  const ends = pool.filter((c) => c.e <= low + window).slice(0, keep), list: typeof ends = [];
  for (const c of ends) { const r = yield* slices(descend(ff, c.x, { force: 0.002, most: 500, gentle: true })); c.e = right(c.x) ? r.energy : Infinity; c.sig = signature(c.x, pick); }
  ends.sort((p, q) => p.e - q.e);
  // two that were still on their way to the same minimum
  for (const c of ends) { if (c.e === Infinity && list.length) continue; const twin = list.find((k) => c.e - k.e < 0.02 && distance2(k.sig, c.sig) <= 0.01 * c.sig.length); if (twin) twin.found += c.found; else list.push(c); }
  if (list[0].e === Infinity) { list[0].x = Float64Array.from(start); list[0].e = ff.energy(start); settled = false; } // nothing but shapes that turn over
  const base = list[0].e, weight = list.map((c) => Math.exp(-(c.e - base) / 0.5925)), all = weight.reduce((s, w) => s + w, 0);
  return { list: list.map((c, i) => ({ rel: c.e - base, energy: c.e, share: weight[i] / all, x: c.x, found: c.found })), tried, settled, moves: freedom, start: began - base };
}
function* slices<T>(g: Generator<void, T>): Generator<undefined, T> { for (;;) { const r = g.next(); if (r.done) return r.value; yield undefined; } }

// --------------------------------------------------------------------------------------------- for the 3D view

export interface Energy3D { total: number; parts: EnergyParts; guessed: number; charge: number[] }

/** A copy of the model at other coordinates. */
export function modelAt(m: Model3D, x: Float64Array): Model3D {
  const n = m.atoms.length || 1, c = [0, 0, 0];
  for (let i = 0; i < x.length; i++) c[i % 3] += x[i] / n;
  let radius = 0;
  const atoms = m.atoms.map((a, i) => { const p = { ...a, x: x[3 * i] - c[0], y: x[3 * i + 1] - c[1], z: x[3 * i + 2] - c[2] }; radius = Math.max(radius, Math.hypot(p.x, p.y, p.z)); return p; });
  return { ...m, atoms, radius: radius || 1 };
}

/** Turn and move x so that it lies on `onto` as well as possible (Kabsch by Horn's quaternions). */
export function align(x: Float64Array, onto: Float64Array): Float64Array {
  const n = x.length / 3, a = [0, 0, 0], b = [0, 0, 0];
  for (let i = 0; i < x.length; i++) { a[i % 3] += x[i] / n; b[i % 3] += onto[i] / n; }
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) for (let p = 0; p < 3; p++) for (let q = 0; q < 3; q++) S[3 * p + q] += (x[3 * i + p] - a[p]) * (onto[3 * i + q] - b[q]);
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = S;
  const K = [[xx + yy + zz, yz - zy, zx - xz, xy - yx], [yz - zy, xx - yy - zz, xy + yx, zx + xz], [zx - xz, xy + yx, yy - xx - zz, yz + zy], [xy - yx, zx + xz, yz + zy, zz - xx - yy]];
  const shift = K.reduce((m, r) => Math.max(m, r.reduce((s, v) => s + Math.abs(v), 0)), 1e-9);
  let v = [1, 0.1, 0.07, 0.03];
  for (let k = 0; k < 400; k++) { const w = K.map((r, i) => r.reduce((s, e, j) => s + e * v[j], 0) + shift * v[i]), L = Math.hypot(...w); v = w.map((e) => e / L); }
  const [w, i, j, k] = v;
  const R = [1 - 2 * (j * j + k * k), 2 * (i * j - w * k), 2 * (i * k + w * j), 2 * (i * j + w * k), 1 - 2 * (i * i + k * k), 2 * (j * k - w * i), 2 * (i * k - w * j), 2 * (j * k + w * i), 1 - 2 * (i * i + j * j)];
  const out = new Float64Array(x.length);
  for (let p = 0; p < n; p++) { const u = [x[3 * p] - a[0], x[3 * p + 1] - a[1], x[3 * p + 2] - a[2]]; for (let r = 0; r < 3; r++) out[3 * p + r] = R[3 * r] * u[0] + R[3 * r + 1] * u[1] + R[3 * r + 2] * u[2] + b[r]; }
  return out;
}

/** The force field for a model, or why there is none. */
export function forceFieldOf(m: Model3D): { mol: MMFFMol; ff: ForceField } | string {
  const mol = forceFieldInput(m);
  if (typeof mol === "string") return mol;
  const ff = mmffSetup(mol);
  return typeof ff === "string" ? ff : { mol, ff };
}

const isMetal = (el: string) => { const z = atomicNumber(el); return !(z <= 2 || (z >= 5 && z <= 10) || (z >= 14 && z <= 18) || (z >= 32 && z <= 36) || (z >= 51 && z <= 54)); };
/** Are all stereocentres and double bonds at x as they are in the model? */
export function keepsStereo(m: Model3D, x: Float64Array): boolean {
  const nb: number[][] = m.atoms.map(() => []);
  // a metal changes its shape (tetrahedral to square) without a stereocentre turning over
  const bonds = m.bonds.filter((b) => !isMetal(m.atoms[b.a].el) && !isMetal(m.atoms[b.b].el));
  for (const b of bonds) { nb[b.a].push(b.b); nb[b.b].push(b.a); }
  return stereo({ el: m.atoms.map((a) => a.el), charge: m.atoms.map((a) => a.charge), bonds: bonds.filter((b) => !b.gives).map((b) => [b.a, b.b, b.order] as [number, number, number]) }, nb, coordinates(m))(x);
}

/** Shapes that are the same: sorted distances between the heavy atoms. */
export const sameShape = (m: Model3D, x: Float64Array, y: Float64Array) => { const pick = m.atoms.map((a, i) => (a.el === "H" ? -1 : i)).filter((i) => i >= 0), a = signature(x, pick); return distance2(a, signature(y, pick)) <= 0.01 * Math.max(1, a.length); };

/** The nearest energy minimum of a model. Returns null when the force field does not know the structure, or a stereocentre would change. */
export function optimize(m: Model3D, most = 2000): { model: Model3D; energy: Energy3D; steps: number } | null {
  const f = forceFieldOf(m);
  if (typeof f === "string") return null;
  const nb: number[][] = m.atoms.map(() => []);
  for (const b of m.bonds) { nb[b.a].push(b.b); nb[b.b].push(b.a); }
  const start = coordinates(m), x = Float64Array.from(start), right = stereo(f.mol, nb, start);
  // a shape that is exactly flat sits on a ridge: no force pushes it off. A nudge of a few hundredths of an Å does
  const rnd = random(7);
  for (let i = 0; i < x.length; i++) x[i] += (rnd() - 0.5) * 0.06;
  let r = finish(descend(f.ff, x, { most }));
  if (!Number.isFinite(r.energy) || !right(x)) {
    // a crowded start threw an atom to the wrong side: once more, with every centre and double bond held in its place first
    for (const k of [60, 8]) {
      for (let i = 0; i < x.length; i++) x[i] = start[i] + (rnd() - 0.5) * 0.06;
      finish(descend({ energy: (y, g) => f.ff.energy(y, g) + right.hold(y, k, g) }, x, { most: 400, force: 0.5 }));
      if (right(x)) break;
    }
    r = finish(descend(f.ff, x, { most }));
    if (!Number.isFinite(r.energy) || !right(x)) return null;
  }
  return { model: { ...modelAt(m, align(x, start)), given: false, energy: r.energy }, energy: { total: r.energy, parts: f.ff.parts(x), guessed: f.ff.guessed, charge: f.ff.charge }, steps: r.steps };
}

/**
 * The 3D shape of a drawing, optimized with MMFF94 where the force field knows the structure. When a strained start
 * would turn a stereocentre over, other start shapes are tried. Without a force field: the estimated shape, as before.
 */
export function shape3D(doc: ChemDoc, o: Build3DOptions = {}): { model: Model3D; energy: Energy3D | null } {
  const m = build3D(doc, o);
  if (typeof forceFieldOf(m) === "string") return { model: m, energy: null };
  for (let first = 0; first < 8; first++) {
    let start = m;
    if (first) { start = build3D(doc, { ...o, first, trials: 1 }); if (start.quality === "rough" && m.quality === "ok") continue; }
    const r = optimize(start);
    if (r) return { model: { ...r.model, quality: "ok", issues: [] }, energy: r.energy };
  }
  return { model: m, energy: null };
}

/** The search in one go, for scripts and tests. */
export function conformersOf(m: Model3D, o: SearchOptions = {}): SearchResult | string {
  const f = forceFieldOf(m);
  return typeof f === "string" ? f : finish(searchConformers(f.mol, f.ff, coordinates(m), o));
}
