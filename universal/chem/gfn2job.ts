// What ChemEdit asks of its own GFN2-xTB (gfn2.ts): the best shape near a given one, and the free energy of that shape.
// Everything here also runs inside a worker (src/chem/gfn2worker.ts), so nothing in this file may touch the page.
import { BOHR, Gfn2, gfn2Elements, Gfn2Result, KCAL } from "./gfn2";
import { eigen } from "./eigen";
import { avgMass } from "./elements";

export interface QmInput { el: string[]; charge: number; unpaired: number; /** Å */ x: Float64Array }
export interface QmShape { x: Float64Array; /** kcal/mol */ energy: number; gap: number; dipole: number; q: Float64Array; steps: number; done: boolean }

const problem = (r: unknown): r is string => typeof r === "string";
class Broken extends Error {}
/** Energy (kcal/mol) and forces (kcal/mol/Å) at coordinates in Å, for descend(). */
function surface(m: QmInput, tell?: (step: number, energy: number) => void) {
  const z = gfn2Elements(m.el);
  if (problem(z)) return z;
  const g = new Gfn2(z, m.charge, m.unpaired), b = new Float64Array(m.x.length);
  g.accuracy = 4e-6;
  let calls = 0, last: Gfn2Result | null = null;
  return {
    z, calls: () => calls, last: () => last!,
    energy(x: ArrayLike<number>, grad?: Float64Array) {
      for (let i = 0; i < b.length; i++) b[i] = x[i] / BOHR;
      const r = g.run(b, !!grad);
      calls++;
      // two atoms on one place during a long step: a step that is too long, not the end
      if (problem(r)) { if (calls === 1) throw new Broken(r); g.restart(); return Infinity; }
      if (grad) for (let i = 0; i < b.length; i++) grad[i] += (r.gradient![i] * KCAL) / BOHR;
      last = r;
      tell?.(calls, r.energy * KCAL);
      return r.energy * KCAL;
    },
    stiffness: (x: ArrayLike<number>) => modelHessian(z, x),
  };
}

/** R. Lindh et al., Chem. Phys. Lett. 1995, 241, 423: how stiff bonds, angles and torsions are, from the distances alone. Lower triangle, kcal/mol/Å². */
function modelHessian(z: number[], x: ArrayLike<number>): Float64Array {
  const n = z.length, N = 3 * n, H = new Float64Array(N * N), row = z.map((k) => (k <= 2 ? 0 : k <= 10 ? 1 : 2)), AL = [[1, 0.3949, 0.3949], [0.3949, 0.28, 0.28], [0.3949, 0.28, 0.28]], RR = [[1.35, 2.1, 2.53], [2.1, 2.87, 3.4], [2.53, 3.4, 3.4]];
  const at = (i: number, k: number) => x[3 * i + k] / BOHR, unit = KCAL / BOHR / BOHR, rho = new Float64Array(n * n), near: number[][] = z.map(() => []);
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { let d = 0; for (let k = 0; k < 3; k++) d += (at(i, k) - at(j, k)) ** 2; const a = row[i], b = row[j], heavy = Math.max(0, z[i] > 18 ? 0.35 * (z[i] > 36 ? 1.5 : 1) : 0) + Math.max(0, z[j] > 18 ? 0.35 * (z[j] > 36 ? 1.5 : 1) : 0); rho[i * n + j] = rho[j * n + i] = Math.exp(AL[a][b] * ((RR[a][b] + heavy) ** 2 - d)); if (rho[i * n + j] > 0.05) { near[i].push(j); near[j].push(i); } }
  const add = (atoms: number[], B: number[][], f: number) => { for (let a = 0; a < atoms.length; a++) for (let b = 0; b < atoms.length; b++) { if (atoms[b] > atoms[a]) continue; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) { const r = 3 * atoms[a] + k, c = 3 * atoms[b] + l; if (c <= r) H[r * N + c] += f * unit * B[a][k] * B[b][l]; } } };
  const diff = (i: number, j: number) => [at(i, 0) - at(j, 0), at(i, 1) - at(j, 1), at(i, 2) - at(j, 2)], len = (v: number[]) => Math.hypot(v[0], v[1], v[2]), scale = (v: number[], f: number) => v.map((t) => t * f), dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const f = 0.45 * rho[i * n + j]; if (f < 1e-4) continue; const v = diff(i, j), u = scale(v, 1 / len(v)); add([i, j], [u, scale(u, -1)], f); }
  for (let j = 0; j < n; j++) for (const i of near[j]) for (const k of near[j]) {
    if (k >= i) continue;
    const f = 0.15 * rho[i * n + j] * rho[j * n + k], a = diff(i, j), b = diff(k, j), la = len(a), lb = len(b), ua = scale(a, 1 / la), ub = scale(b, 1 / lb), c = dot(ua, ub), s = Math.sqrt(Math.max(0, 1 - c * c));
    if (f < 1e-4) continue;
    if (s > 0.05) { const di = [0, 1, 2].map((m) => (c * ua[m] - ub[m]) / (la * s)), dk = [0, 1, 2].map((m) => (c * ub[m] - ua[m]) / (lb * s)); add([i, j, k], [di, [0, 1, 2].map((m) => -di[m] - dk[m]), dk], f); }
    else { // a straight angle bends in two directions
      const p = Math.abs(ua[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0], e1 = cross(ua, p), w1 = scale(e1, 1 / len(e1)), w2 = cross(ua, w1);
      for (const w of [w1, w2]) { const di = scale(w, 1 / la), dk = scale(w, 1 / lb); add([i, j, k], [di, [0, 1, 2].map((m) => -di[m] - dk[m]), dk], f); }
    }
  }
  for (let j = 0; j < n; j++) for (const k of near[j]) {
    if (k > j) continue;
    for (const i of near[j]) for (const l of near[k]) {
      if (i === k || l === j || i === l) continue;
      const f = 0.005 * rho[i * n + j] * rho[j * n + k] * rho[k * n + l];
      if (f < 1e-5) continue;
      const b1 = diff(i, j), b2 = diff(k, j), b3 = diff(l, k), m = cross(b1, b2), q = cross(b3, b2), mm = dot(m, m), qq = dot(q, q), L = len(b2);
      if (mm < 0.05 * dot(b1, b1) * L * L || qq < 0.05 * dot(b3, b3) * L * L) continue;
      const di = scale(m, -L / mm), dl = scale(q, L / qq), a = dot(b1, b2) / (L * L), b = dot(b3, b2) / (L * L);
      add([i, j, k, l], [di, [0, 1, 2].map((t) => (a - 1) * di[t] + b * dl[t]), [0, 1, 2].map((t) => -a * di[t] - (b + 1) * dl[t]), dl], f);
    }
  }
  return H;
}

/** Cholesky of H + f (lower triangle by rows), and the step d = -(H + f)^-1 g. false when H + f is not positive. */
function newton(H: Float64Array, n: number, f: number, L: Float64Array, g: Float64Array, d: Float64Array): boolean {
  for (let i = 0; i < n; i++) {
    const a = i * n;
    for (let j = 0; j < i; j++) { const b = j * n; let s = H[a + j]; for (let k = 0; k < j; k++) s -= L[a + k] * L[b + k]; L[a + j] = s * L[b + j]; }
    let s = H[a + i] + f;
    for (let k = 0; k < i; k++) s -= L[a + k] * L[a + k];
    if (!(s > 1e-9)) return false;
    L[a + i] = 1 / Math.sqrt(s);
  }
  for (let i = 0; i < n; i++) { let s = -g[i]; const a = i * n; for (let k = 0; k < i; k++) s -= L[a + k] * d[k]; d[i] = s * L[a + i]; }
  for (let i = n - 1; i >= 0; i--) { d[i] *= L[i * n + i]; const a = i * n, t = d[i]; for (let k = 0; k < i; k++) d[k] -= L[a + k] * t; }
  return true;
}

/** Downhill to the nearest shape without forces: Newton steps of limited length, with second derivatives that learn from every step (BFGS). `tell` hears of every energy. */
export function qmOptimize(m: QmInput, o: { tight?: boolean; most?: number; tell?: (step: number, energy: number) => void } = {}): QmShape | string {
  const s = surface(m, o.tell);
  if (problem(s)) return s;
  const n = m.x.length, x = m.x.slice(), lim = (o.tight ? 0.02 : 0.06) ** 2 * n, most = o.most ?? 500;
  try {
    let g = new Float64Array(n), e = s.energy(x, g), steps = 0, best = s.last(), done = n === 3, reach = 0.25 * Math.sqrt(Math.max(1, n / 30));
    const far = 0.6 * Math.sqrt(Math.max(1, n / 30)), H = done ? g : s.stiffness(x), L = new Float64Array(n * n), d = new Float64Array(n), Hd = new Float64Array(n), norm = (v: Float64Array) => { let t = 0; for (const w of v) t += w * w; return t; };
    for (let i = 0; i < n && !done; i++) H[i * n + i] += 1;
    for (; !done && steps < most; steps++) {
      if (norm(g) < lim) { done = true; break; }
      // the step to the bottom of the bowl, or the best one of length `reach`
      let f = 0, size = 0;
      for (let k = 0; k < 12; k++) {
        if (!newton(H, n, f, L, g, d)) { f = Math.max(2 * f, 2); continue; }
        size = Math.sqrt(norm(d));
        if (size <= reach * 1.05) break;
        const w = Hd; // L^-1 d
        for (let i = 0; i < n; i++) { let t = d[i]; const a = i * n; for (let j = 0; j < i; j++) t -= L[a + j] * w[j]; w[i] = t * L[a + i]; }
        f += ((size * size) / norm(w)) * ((size - reach) / reach);
      }
      if (size > reach * 1.05) for (let i = 0; i < n; i++) d[i] *= reach / size;
      let slope = 0, bend = 0;
      for (let i = 0; i < n; i++) { let t = 0; const a = i * n; for (let j = 0; j <= i; j++) t += H[a + j] * d[j]; for (let j = i + 1; j < n; j++) t += H[j * n + i] * d[j]; Hd[i] = t; slope += g[i] * d[i]; bend += t * d[i]; }
      const xn = new Float64Array(n), gn = new Float64Array(n);
      for (let i = 0; i < n; i++) xn[i] = x[i] + d[i];
      const en = s.energy(xn, gn), want = slope + 0.5 * bend, got = en - e, took = Math.min(size, reach);
      if (!Number.isFinite(en)) { reach = 0.3 * took; if (reach < 1e-5) break; continue; }
      let dy = 0;
      for (let i = 0; i < n; i++) dy += d[i] * (gn[i] - g[i]);
      // BFGS; Powell's damping keeps the bowl a bowl
      const th = dy < 0.2 * bend ? (0.8 * bend) / (bend - dy) : 1, y = new Float64Array(n);
      let sy = 0;
      for (let i = 0; i < n; i++) { y[i] = th * (gn[i] - g[i]) + (1 - th) * Hd[i]; sy += y[i] * d[i]; }
      if (sy > 1e-12 && bend > 1e-12) for (let i = 0; i < n; i++) { const a = i * n, u = y[i] / sy, w = Hd[i] / bend; for (let j = 0; j <= i; j++) H[a + j] += u * y[j] - w * Hd[j]; }
      const fit = want < -1e-5 ? got / want : 1;
      if (fit < 0.25) reach = 0.4 * took; else if (fit > 0.7 && took > 0.8 * reach) reach = Math.min(far, 1.8 * reach);
      if (got > 1e-4 && fit < 0) { if (reach < 1e-5) break; continue; }
      x.set(xn); g = gn; e = en; best = s.last();
    }
    return { x, energy: e, gap: best.lumo - best.homo, dipole: Math.hypot(...best.dipole), q: best.q, steps, done };
  } catch (e) { if (e instanceof Broken) return e.message; throw e; }
}

const STEP = 0.005; // bohr
/** Rows `from` to `to` (coordinates, not atoms) of the second derivatives, Hartree/bohr². */
export function qmHessianRows(m: QmInput, from: number, to: number, tell?: (done: number) => void): Float64Array | string {
  const z = gfn2Elements(m.el);
  if (problem(z)) return z;
  const g = new Gfn2(z, m.charge, m.unpaired), b = Float64Array.from(m.x, (v) => v / BOHR), N = b.length, H = new Float64Array((to - from) * N);
  g.accuracy = 1e-7;
  for (let c = from; c < to; c++) {
    const had = b[c];
    for (const s of [1, -1]) { b[c] = had + s * STEP; const r = g.run(b, true); if (problem(r)) return r; for (let k = 0; k < N; k++) H[(c - from) * N + k] += (s * r.gradient![k]) / (2 * STEP); }
    b[c] = had;
    tell?.(c - from + 1);
  }
  return H;
}

export interface Thermo { /** cm-1, rising; below 0: imaginary */ freq: number[]; imaginary: number; /** kcal/mol, without the electronic energy */ zero: number; enthalpy: number; free: number; /** cal/mol/K */ entropy: number; /** turns that give the same molecule */ sigma: number; /** the way down when this is not a minimum: a step of 0.25 Å for the atom that moves most */ down?: Float64Array }
/** Free energy at T from the second derivatives: particle in a box at 1 atm, rigid rotor, vibrations with S. Grimme's treatment of the slow ones (Chem. Eur. J. 2012, 18, 9955). */
export function thermo(el: string[], x: Float64Array, H: Float64Array, T = 298.15): Thermo {
  const n = el.length, N = 3 * n, ME = 1822.888486, mass = el.map((e) => avgMass(e) * ME), M = mass.reduce((s, m) => s + m, 0), c = [0, 1, 2].map((k) => mass.reduce((s, m, i) => s + m * x[3 * i + k], 0) / M);
  const p = new Float64Array(N);
  for (let i = 0; i < N; i++) p[i] = (x[i] - c[i % 3]) / BOHR;
  // moments of inertia
  const I = new Float64Array(9), mom = new Float64Array(3);
  for (let i = 0; i < n; i++) { const [a, b, d] = [p[3 * i], p[3 * i + 1], p[3 * i + 2]], r2 = a * a + b * b + d * d, v = [a, b, d]; for (let k = 0; k < 3; k++) for (let l = 0; l < 3; l++) I[3 * k + l] += mass[i] * ((k === l ? r2 : 0) - v[k] * v[l]); }
  eigen(I, 3, mom);
  // moving and turning the whole molecule are not vibrations
  const gone: Float64Array[] = [], add = (v: Float64Array) => { for (const g of gone) { let s = 0; for (let i = 0; i < N; i++) s += g[i] * v[i]; for (let i = 0; i < N; i++) v[i] -= s * g[i]; } const l = Math.sqrt(v.reduce((s, t) => s + t * t, 0)); if (l > 1e-2 * Math.sqrt(M)) gone.push(v.map((t) => t / l)); };
  for (let k = 0; k < 3; k++) { const v = new Float64Array(N); for (let i = 0; i < n; i++) v[3 * i + k] = Math.sqrt(mass[i]); add(v); }
  for (let k = 0; k < 3; k++) { const v = new Float64Array(N), a = (k + 1) % 3, b = (k + 2) % 3; for (let i = 0; i < n; i++) { v[3 * i + b] = Math.sqrt(mass[i]) * p[3 * i + a]; v[3 * i + a] = -Math.sqrt(mass[i]) * p[3 * i + b]; } add(v); }
  const A = new Float64Array(N * N), PUT = 1e3;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) A[i * N + j] = (0.5 * (H[i * N + j] + H[j * N + i])) / Math.sqrt(mass[Math.floor(i / 3)] * mass[Math.floor(j / 3)]);
  for (const g of gone) { const w = new Float64Array(N); for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) w[i] += A[i * N + j] * g[j]; let s = 0; for (let i = 0; i < N; i++) s += w[i] * g[i]; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) A[i * N + j] += s * g[i] * g[j] - w[i] * g[j] - g[i] * w[j]; }
  for (const g of gone) for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) A[i * N + j] += PUT * g[i] * g[j];
  const e = new Float64Array(N);
  const { V } = eigen(A, N, e);
  const CM = 219474.63136, kt = 3.166811563e-6 * T;
  const freq = Array.from(e.subarray(0, N - gone.length), (v) => Math.sign(v) * Math.sqrt(Math.abs(v)) * CM);
  let zero = 0, h = 0, s = 0, imaginary = 0; // s in units of k
  const avg = (mom[0] + mom[1] + mom[2]) / 3;
  for (let f of freq) {
    if (f < -20) { imaginary++; continue; }
    f = Math.max(Math.abs(f), 1e-3);
    const w = f / CM, u = w / kt, ex = Math.exp(-u), part = 1 / (1 + (50 / f) ** 4);
    zero += 0.5 * w; h += (w * ex) / (1 - ex);
    const mu = 1 / (2 * w), eff = (mu * avg) / (mu + avg);
    s += part * ((u * ex) / (1 - ex) - Math.log(1 - ex)) + (1 - part) * (0.5 + Math.log(Math.sqrt(2 * Math.PI * eff * kt)));
  }
  let down: Float64Array | undefined;
  if (imaginary) { const v = new Float64Array(N); let big = 0; for (let i = 0; i < N; i++) { v[i] = V[i] / Math.sqrt(mass[Math.floor(i / 3)]); big = Math.max(big, Math.abs(v[i])); } down = v.map((t) => (0.25 * t) / big); }
  const sigma = turns(el, p), line = n > 1 && mom[0] < 1e-3 * mom[2];
  const P = 101325 / 2.9421015697e13; // 1 atm in atomic units
  s += 2.5 + Math.log(Math.pow((M * kt) / (2 * Math.PI), 1.5) * (kt / P)); h += 2.5 * kt;
  if (line) { s += 1 + Math.log((2 * mom[2] * kt) / sigma); h += kt; } else if (n > 1) { s += 1.5 + Math.log((Math.sqrt(Math.PI) * Math.pow(2 * kt, 1.5) * Math.sqrt(mom[0] * mom[1] * mom[2])) / sigma); h += 1.5 * kt; }
  return { freq, imaginary, zero: zero * KCAL, enthalpy: (zero + h) * KCAL, free: (zero + h - s * kt) * KCAL, entropy: s * 1.987204, sigma, down };
}

/** How many turns put the molecule on itself (x around the centre of mass, bohr; 2 for water, 12 for methane and benzene). */
function turns(el: string[], x: Float64Array): number {
  const n = el.length, TOL = 0.1, at = (i: number) => [x[3 * i], x[3 * i + 1], x[3 * i + 2]], len = (v: number[]) => Math.hypot(v[0], v[1], v[2]), dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const r = Array.from({ length: n }, (_, i) => len(at(i)));
  if (n === 1) return 1;
  // two atoms that fix the orientation, from the smallest groups of atoms that could change places
  const group = (i: number) => r.map((_, k) => k).filter((k) => el[k] === el[i] && Math.abs(r[k] - r[i]) < TOL), off = r.map((_, i) => i).filter((i) => r[i] > 0.5).sort((a, b) => group(a).length - group(b).length);
  const a = off[0], b = off.find((k) => len(cross(at(a), at(k))) > 0.3 * r[a] * r[k]);
  const frame = (u: number[], v: number[]) => { const e1 = u.map((t) => t / len(u)), w = cross(u, v), e3 = w.map((t) => t / len(w)); return [e1, cross(e3, e1), e3]; };
  const same = (move: (v: number[]) => number[]) => r.every((_, i) => { const t = move(at(i)); return r.some((_, k) => el[k] === el[i] && Math.hypot(t[0] - x[3 * k], t[1] - x[3 * k + 1], t[2] - x[3 * k + 2]) < TOL); });
  if (b === undefined) return same((v) => v.map((t) => -t)) ? 2 : 1;
  const F = frame(at(a), at(b)), ab = dot(at(a), at(b));
  let count = 0;
  for (const i of group(a)) for (const k of group(b)) { if (i === k || Math.abs(dot(at(i), at(k)) - ab) > TOL * (r[a] + r[b])) continue; const G = frame(at(i), at(k)); if (same((v) => { const c = F.map((f) => dot(f, v)); return [0, 1, 2].map((m) => c[0] * G[0][m] + c[1] * G[1][m] + c[2] * G[2][m]); })) count++; }
  return Math.max(1, count);
}
