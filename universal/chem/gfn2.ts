// GFN2-xTB: a fast quantum-chemical calculation (extended tight binding) that runs inside ChemEdit, without any other program.
//
// The method: C. Bannwarth, S. Ehlert, S. Grimme, J. Chem. Theory Comput. 2019, 15, 1652-1671; its dispersion energy, D4:
// E. Caldeweyher et al., J. Chem. Phys. 2019, 150, 154122. Written for ChemEdit from these papers and from tblite and dftd4
// (Sebastian Ehlert and others, LGPL-3.0-or-later), which also give the parameters (gfn2data.ts).
//
// Energy = repulsion of the cores + H0 (bonds) + charges of shells (2nd and 3rd order) + atomic dipoles and quadrupoles + D4.
// H to Rn. In here everything is in atomic units (bohr, Hartree); the functions for the rest of ChemEdit take Å and give kcal/mol.

import * as D from "./gfn2data";
import { atomicNumber } from "./elements";
import { eigenSym, choleskyInverse } from "./eigen";

export const BOHR = 0.529177210903, KCAL = 627.509474, EV = 27.21138505;
const KB = 3.166808578545117e-6; // Hartree per kelvin

// --------------------------------------------------------------------------------------------- parameters

const ints = (s: string) => s.split(" ").map((x) => (x ? parseInt(x, 36) : 0));
const num = (s: string, scale: number) => Float64Array.from(ints(s), (x) => x / scale);
interface Shell { l: number; n: number; ng: number; zeta: number; level: number; kcn: number; poly: number; occ: number; hard: number; gam3: number; al: Float64Array; co: Float64Array }
interface Ref { cn: number; gauss: number; q: number; a: Float64Array }
interface Element { shells: Shell[]; repA: number; repZ: number; dk: number; qk: number; vcn: number; mrad: number; rad: number; rcov: number; en: number; r4r2: number; eta: number; zeff: number; refs: Ref[] }

let T: ReturnType<typeof tables> | null = null;
function tables() {
  return {
    repA: num(D.REP_ALPHA, 1e6), repZ: num(D.REP_ZEFF, 1e6), hard: num(D.HARDNESS, 1e6), shHard: num(D.SHELL_HARDNESS, 1e7), g3: num(D.GAMMA3, 1e6), nsh: ints(D.NSHELL), sh: ints(D.SHELLS),
    poly: num(D.SHPOLY, 1e6), kcn: num(D.KCN, 1e7), occ: num(D.REFOCC, 1e3), zeta: num(D.ZETA, 1e6), level: num(D.LEVEL, 1e6), dk: num(D.DKERNEL, 1e6), qk: num(D.QKERNEL, 1e6), vcn: ints(D.VCN), mrad: num(D.MRAD, 10),
    rad: num(D.ATOMRAD, 100), rcov: num(D.COVRAD, 100), en: num(D.PAULING, 100), r4r2: num(D.R4R2, 1e4), hardD4: num(D.D4HARD, 1e8), zeff: ints(D.D4ZEFF), ref: D.D4REF.split("|"),
  };
}
const DFACT = [1, 1, 3];
function gaussians(l: number, n: number, ng: number, zeta: number): [Float64Array, Float64Array] {
  const row = n === 6 ? (l ? D.STO6P : D.STO6S) : D.STO[ng][l === 0 ? n - 1 : l === 1 ? 3 + n : 6 + n];
  const al = Float64Array.from(row.slice(0, ng), (a) => a * zeta * zeta);
  const co = Float64Array.from(row.slice(ng), (c, i) => (c * Math.pow((2 / Math.PI) * al[i], 0.75) * Math.pow(4 * al[i], l / 2)) / Math.sqrt(DFACT[l]));
  return [al, co];
}
const known = new Map<number, Element>();
function element(z: number): Element {
  const had = known.get(z);
  if (had) return had;
  const t = (T ??= tables()), i = z - 1, shells: Shell[] = [];
  for (let s = 0; s < t.nsh[i]; s++) {
    const code = t.sh[3 * i + s], l = Math.floor(code / 100), n = Math.floor(code / 10) % 10, ng = code % 10, zeta = t.zeta[3 * i + s], [al, co] = gaussians(l, n, ng, zeta);
    shells.push({ l, n, ng, zeta, al, co, level: t.level[3 * i + s] / EV, kcn: t.kcn[3 * i + l] / EV, poly: t.poly[3 * i + l] * 0.01, occ: t.occ[3 * i + l], hard: t.hard[i] * (1 + t.shHard[3 * i + l]), gam3: 0.1 * t.g3[i] * [1, 0.5, 0.25][l] });
  }
  const refs = t.ref[i].split(";").map((r): Ref => {
    const [cn, gauss, q, a] = r.split(",");
    return { cn: parseInt(cn, 36) / 1e7, gauss: parseInt(gauss, 36), q: parseInt(q, 36) / 1e7, a: Float64Array.from(a.split(" "), (x) => (x ? parseInt(x.slice(1), 36) / 10 ** parseInt(x[0], 36) : 0)) };
  });
  const e: Element = { shells, repA: t.repA[i], repZ: t.repZ[i], dk: 0.01 * t.dk[i], qk: 0.01 * t.qk[i], vcn: t.vcn[i], mrad: t.mrad[i], rad: t.rad[i] / BOHR, rcov: ((4 / 3) * t.rcov[i]) / BOHR, en: t.en[i], r4r2: Math.sqrt(0.5 * t.r4r2[i] * Math.sqrt(z)), eta: t.hardD4[i], zeff: t.zeff[i], refs };
  known.set(z, e);
  return e;
}
const FREQ = [1e-6, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.5, 3, 4, 5, 7.5, 10];
const WEIGHT = FREQ.map((_, i) => 0.5 * ((i ? FREQ[i] - FREQ[i - 1] : 0) + (i < 22 ? FREQ[i + 1] - FREQ[i] : 0)));

// --------------------------------------------------------------------------------------------- integrals

// Cartesian functions of s, p, d (powers of x, y, z), and the real s, p, d functions made from them, in the order -l … l
const CART = [[[0, 0, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[2, 0, 0], [1, 1, 0], [1, 0, 1], [0, 2, 0], [0, 1, 1], [0, 0, 2]]];
const S3 = Math.sqrt(3);
const SPH: Array<Array<Array<[number, number]>>> = [
  [[[0, 1]]],
  [[[1, 1]], [[2, 1]], [[0, 1]]],
  [[[1, S3]], [[4, S3]], [[0, -0.5], [3, -0.5], [5, 1]], [[2, S3]], [[0, S3 / 2], [3, -S3 / 2]]],
];
// the ten operators 1, x, y, z, xx, xy, yy, xz, yz, zz (the order of GFN2's quadrupoles), seen from atom i
const OPS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [2, 0, 0], [1, 1, 0], [0, 2, 0], [1, 0, 1], [0, 1, 1], [0, 0, 2]];
const CUT = 25;
const NA = 5, NB = 4; // powers in the one-dimensional table: 0…4 on i (d + 2), 0…3 on j (d + 1)
const TAB = new Float64Array(3 * NA * NB);
/** One-dimensional overlaps of (x-Xi)^a (x-Xj)^b, over the overlap of the plain Gaussians. */
function table(pi: number, pj: number, h: number, at: number, la: number, lb: number) {
  const t = TAB;
  t[at] = 1;
  for (let a = 1; a <= la; a++) t[at + a * NB] = pi * t[at + (a - 1) * NB] + (a > 1 ? (a - 1) * h * t[at + (a - 2) * NB] : 0);
  for (let b = 1; b <= lb; b++) for (let a = 0; a <= la; a++) t[at + a * NB + b] = pj * t[at + a * NB + b - 1] + h * ((a ? a * t[at + (a - 1) * NB + b - 1] : 0) + (b > 1 ? (b - 1) * t[at + a * NB + b - 2] : 0));
}
const CINT = new Float64Array(10 * 36), CCOEF = new Float64Array(10 * 36);
/** All ten integrals of the shells a (on atom i) and b (on atom j), v = Ri - Rj; out[op][i function][j function]. */
function integrals(a: Shell, b: Shell, vx: number, vy: number, vz: number, r2: number, out: Float64Array) {
  const ca = CART[a.l], cb = CART[b.l], na = ca.length, nb = cb.length, c = CINT, t = TAB;
  c.fill(0, 0, 10 * na * nb);
  for (let ip = 0; ip < a.ng; ip++) for (let jp = 0; jp < b.ng; jp++) {
    const ai = a.al[ip], aj = b.al[jp], o = 1 / (ai + aj), est = ai * aj * r2 * o;
    if (est > CUT) continue;
    const w = a.co[ip] * b.co[jp] * Math.exp(-est) * Math.pow(Math.PI * o, 1.5), fi = -aj * o, fj = ai * o, h = 0.5 * o;
    table(fi * vx, fj * vx, h, 0, a.l + 2, b.l); table(fi * vy, fj * vy, h, NA * NB, a.l + 2, b.l); table(fi * vz, fj * vz, h, 2 * NA * NB, a.l + 2, b.l);
    for (let m = 0, k = 0; m < na; m++) for (let n = 0; n < nb; n++, k += 10) {
      const A = ca[m], B = cb[n], x = A[0] * NB + B[0], y = NA * NB + A[1] * NB + B[1], z = 2 * NA * NB + A[2] * NB + B[2];
      const x0 = w * t[x], x1 = w * t[x + NB], y0 = t[y], y1 = t[y + NB], z0 = t[z], z1 = t[z + NB], yz = y0 * z0;
      c[k] += x0 * yz; c[k + 1] += x1 * yz; c[k + 2] += x0 * y1 * z0; c[k + 3] += x0 * y0 * z1;
      c[k + 4] += w * t[x + 2 * NB] * yz; c[k + 5] += x1 * y1 * z0; c[k + 6] += x0 * t[y + 2 * NB] * z0; c[k + 7] += x1 * y0 * z1; c[k + 8] += x0 * y1 * z1; c[k + 9] += x0 * y0 * t[z + 2 * NB];
    }
  }
  const sa = SPH[a.l], sb = SPH[b.l];
  for (let m = 0, k = 0; m < sa.length; m++) for (let n = 0; n < sb.length; n++, k += 10) {
    for (let p = 0; p < 10; p++) out[k + p] = 0;
    for (const [u, fu] of sa[m]) for (const [v, fv] of sb[n]) { const f = fu * fv, at = 10 * (u * nb + v); for (let p = 0; p < 10; p++) out[k + p] += f * c[at + p]; }
  }
}
const GRAD = new Float64Array(3);
/** Gradient, with respect to v = Ri - Rj, of the sum of coefficient times integral (layout as above). Left in GRAD. */
function contractGradient(a: Shell, b: Shell, vx: number, vy: number, vz: number, r2: number, coef: Float64Array) {
  const ca = CART[a.l], cb = CART[b.l], na = ca.length, nb = cb.length, c = CCOEF, t = TAB, sa = SPH[a.l], sb = SPH[b.l];
  c.fill(0, 0, 10 * na * nb);
  for (let m = 0, k = 0; m < sa.length; m++) for (let n = 0; n < sb.length; n++, k += 10) for (const [u, fu] of sa[m]) for (const [v, fv] of sb[n]) { const f = fu * fv, at = 10 * (u * nb + v); for (let p = 0; p < 10; p++) c[at + p] += f * coef[k + p]; }
  let gx = 0, gy = 0, gz = 0;
  for (let ip = 0; ip < a.ng; ip++) for (let jp = 0; jp < b.ng; jp++) {
    const ai = a.al[ip], aj = b.al[jp], o = 1 / (ai + aj), est = ai * aj * r2 * o;
    if (est > CUT) continue;
    const w = a.co[ip] * b.co[jp] * Math.exp(-est) * Math.pow(Math.PI * o, 1.5), fi = -aj * o, fj = ai * o, h = 0.5 * o, two = 2 * aj;
    table(fi * vx, fj * vx, h, 0, a.l + 2, b.l + 1); table(fi * vy, fj * vy, h, NA * NB, a.l + 2, b.l + 1); table(fi * vz, fj * vz, h, 2 * NA * NB, a.l + 2, b.l + 1);
    let sx = 0, sy = 0, sz = 0;
    for (let m = 0, k = 0; m < na; m++) for (let n = 0; n < nb; n++, k += 10) {
      const A = ca[m], B = cb[n], bx = B[0], by = B[1], bz = B[2], x = A[0] * NB + bx, y = NA * NB + A[1] * NB + by, z = 2 * NA * NB + A[2] * NB + bz;
      for (let p = 0; p < 10; p++) {
        const f = c[k + p];
        if (f === 0) continue;
        const O = OPS[p], xx = x + O[0] * NB, yy = y + O[1] * NB, zz = z + O[2] * NB, X = t[xx], Y = t[yy], Z = t[zz];
        // moving j by -v: the derivative of (x-Xj)^b exp(-aj (x-Xj)^2)
        sx -= f * (two * t[xx + 1] - (bx ? bx * t[xx - 1] : 0)) * Y * Z;
        sy -= f * (two * t[yy + 1] - (by ? by * t[yy - 1] : 0)) * X * Z;
        sz -= f * (two * t[zz + 1] - (bz ? bz * t[zz - 1] : 0)) * X * Y;
      }
    }
    gx += w * sx; gy += w * sy; gz += w * sz;
  }
  GRAD[0] = gx; GRAD[1] = gy; GRAD[2] = gz;
}

// --------------------------------------------------------------------------------------------- the calculation

export interface Gfn2Result {
  /** Hartree */
  energy: number;
  /** Hartree per bohr */
  gradient?: Float64Array;
  /** charge of each atom */
  q: Float64Array;
  /** Debye: x, y, z */
  dipole: [number, number, number];
  homo: number; lumo: number; // eV
  rounds: number;
  parts: { repulsion: number; electronic: number; dispersion: number };
}

const KS = [[1.85, 2.04, 2], [2.04, 2.23, 2], [2, 2, 2.23]];
const S8 = 2.7, A1 = 0.52, A2 = 5, S9 = 5, GA = 3, GC = 2, WF = 6;
/** electrons per orbital (0…1), for one spin */
function fill(e: Float64Array, nel: number, kt: number, f: Float64Array): number {
  const n = e.length, homo = Math.floor(nel);
  f.fill(0);
  if (nel <= 0) return 0;
  if (nel >= n) { f.fill(1); return 0; }
  let mu = 0.5 * (e[Math.max(homo, 1) - 1] + e[Math.min(homo + 1, n) - 1]), lo = e[0] - 1, hi = e[n - 1] + 1;
  for (let k = 0; k < 200; k++) {
    let s = 0, d = 0;
    for (let i = 0; i < n; i++) { const a = (e[i] - mu) / kt, o = a > 50 ? 0 : a < -50 ? 1 : 1 / (Math.exp(a) + 1); f[i] = o; s += o; d += (o * (1 - o)) / kt; }
    if (Math.abs(nel - s) < 1e-11) break;
    if (s > nel) hi = mu; else lo = mu;
    mu = d > 1e-12 ? mu + (nel - s) / d : 0.5 * (lo + hi);
    if (!(mu > lo && mu < hi)) mu = 0.5 * (lo + hi);
  }
  let ts = 0;
  for (let i = 0; i < n; i++) if (f[i] > 1e-14 && f[i] < 1 - 1e-14) ts += f[i] * Math.log(f[i]) + (1 - f[i]) * Math.log(1 - f[i]);
  return kt * ts;
}

export class Gfn2 {
  readonly n: number;
  private el: Element[];
  private ns = 0; private na = 0;
  private shells: Shell[] = []; private sAt: number[] = []; private s0: number[] = []; private aoS: number[] = []; private aoA: Int32Array; private ao0: number[] = [];
  private nel = 0;
  /** reference C6 for each pair of elements */
  private c6 = new Map<number, Float64Array>();
  /** the charges of the last calculation: the start of the next one */
  private last: Float64Array | null = null;
  /** Accuracy of the charges */
  accuracy = 1e-6;

  /** `unpaired`: unpaired electrons; the f electrons of the lanthanides belong to the core of this method and do not count */
  constructor(readonly z: number[], readonly charge: number, readonly unpaired: number, readonly temperature = 300) {
    this.n = z.length;
    this.el = z.map(element);
    const aoA: number[] = [];
    let val = -charge;
    this.el.forEach((e, a) => {
      this.s0.push(this.shells.length);
      for (const s of e.shells) { this.ao0.push(this.aoS.length); for (let m = 0; m < 2 * s.l + 1; m++) { this.aoS.push(this.shells.length); aoA.push(a); } this.shells.push(s); this.sAt.push(a); val += s.occ; }
    });
    this.ns = this.shells.length; this.na = this.aoS.length; this.aoA = Int32Array.from(aoA); this.nel = Math.round(val);
    if ((this.nel - unpaired) % 2) this.unpaired = z.some((k) => k >= 57 && k <= 71) ? Math.max(0, unpaired - 1) || (this.nel % 2 ? 1 : 0) : unpaired;
    for (const a of new Set(z)) for (const b of new Set(z)) {
      const A = element(a).refs, B = element(b).refs, c = new Float64Array(A.length * B.length);
      A.forEach((x, i) => B.forEach((y, j) => { let s = 0; for (let k = 0; k < 23; k++) s += WEIGHT[k] * x.a[k] * y.a[k]; c[i * B.length + j] = (3 / Math.PI) * s; }));
      this.c6.set(a * 128 + b, c);
    }
  }
  /** Forget the charges of the last shape. */
  restart() { this.last = null; }

  /** The energy at x (bohr). A sentence when no stable distribution of the electrons is found. */
  run(x: ArrayLike<number>, wantGradient: boolean): Gfn2Result | string {
    const { n, el, ns, na, shells, sAt, s0, aoS, aoA, ao0 } = this;
    const dx = (i: number, j: number) => x[3 * i] - x[3 * j], dy = (i: number, j: number) => x[3 * i + 1] - x[3 * j + 1], dz = (i: number, j: number) => x[3 * i + 2] - x[3 * j + 2];
    const R = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const r = Math.hypot(dx(i, j), dy(i, j), dz(i, j)); if (!(r > 0.2)) return "Two atoms are at the same place."; R[i * n + j] = R[j * n + i] = r; }

    // ---- coordination numbers: one for the levels and radii, one for D4
    const cn = new Float64Array(n), cn4 = new Float64Array(n), dcn = new Float64Array(n * n), dcn4 = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
      const r = R[i * n + j], rc = el[i].rcov + el[j].rcov, rs = rc + 2;
      const e1 = Math.exp(-10 * (rc / r - 1)), e2 = Math.exp(-20 * (rs / r - 1)), c1 = 1 / (1 + e1), c2 = 1 / (1 + e2), c = c1 * c2;
      cn[i] += c; cn[j] += c;
      dcn[i * n + j] = dcn[j * n + i] = (-c1 * c1 * e1 * 10 * rc * c2 - c1 * c2 * c2 * e2 * 20 * rs) / (r * r);
      const f = 4.10451 * Math.exp(-((Math.abs(el[i].en - el[j].en) + 19.08857) ** 2) / (2 * 11.28174 ** 2)), u = (7.5 * (r - rc)) / rc, g = 0.5 * f * (1 + erf(-u));
      cn4[i] += g; cn4[j] += g;
      dcn4[i * n + j] = dcn4[j * n + i] = (-f * 7.5 * Math.exp(-u * u)) / (Math.sqrt(Math.PI) * rc);
    }

    // ---- repulsion
    let eRep = 0;
    const grad = new Float64Array(3 * n), pull = (i: number, j: number, f: number) => { const a = f * dx(i, j), b = f * dy(i, j), c = f * dz(i, j); grad[3 * i] += a; grad[3 * i + 1] += b; grad[3 * i + 2] += c; grad[3 * j] -= a; grad[3 * j + 1] -= b; grad[3 * j + 2] -= c; };
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
      const r = R[i * n + j], a = Math.sqrt(el[i].repA * el[j].repA), k = this.z[i] > 2 || this.z[j] > 2 ? 1.5 : 1, rk = k === 1 ? r : r * Math.sqrt(r), e = (el[i].repZ * el[j].repZ * Math.exp(-a * rk)) / r;
      eRep += e; pull(i, j, (-(a * rk * k + 1) * e) / (r * r));
    }

    // ---- integrals and H0
    const S = new Float64Array(na * na), H0 = new Float64Array(na * na), M: Float64Array[] = []; // M[op][row * na + col]: seen from the atom of the row
    for (let p = 0; p < 9; p++) M.push(new Float64Array(na * na));
    const level = Float64Array.from(shells, (s, k) => s.level - s.kcn * cn[sAt[k]]), I = new Float64Array(250);
    const hscale = (a: Shell, b: Shell, i: number, j: number, rr: number) => Math.sqrt((2 * Math.sqrt(a.zeta * b.zeta)) / (a.zeta + b.zeta)) * KS[a.l][b.l] * (1 + 0.02 * (el[i].en - el[j].en) ** 2) * (1 + a.poly * rr) * (1 + b.poly * rr);
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      const same = i === j, vx = same ? 0 : dx(i, j), vy = same ? 0 : dy(i, j), vz = same ? 0 : dz(i, j), r2 = vx * vx + vy * vy + vz * vz, rr = same ? 0 : Math.sqrt(Math.sqrt(r2) / (el[i].rad + el[j].rad));
      for (let p = s0[i]; p < s0[i] + el[i].shells.length; p++) for (let q = s0[j]; q < s0[j] + el[j].shells.length; q++) {
        const a = shells[p], b = shells[q], h = 0.5 * (level[p] + level[q]) * (same ? 1 : hscale(a, b, i, j, rr));
        if (!same && a.al[a.ng - 1] * b.al[b.ng - 1] * r2 > CUT * (a.al[a.ng - 1] + b.al[b.ng - 1]) && Math.min(...a.al) * Math.min(...b.al) * r2 > CUT * (Math.min(...a.al) + Math.min(...b.al))) continue;
        integrals(a, b, vx, vy, vz, r2, I);
        for (let m = 0, k = 0; m < 2 * a.l + 1; m++) for (let o = 0; o < 2 * b.l + 1; o++, k += 10) {
          const row = ao0[p] + m, col = ao0[q] + o, s = I[k], at = row * na + col, ta = col * na + row;
          S[at] = S[ta] = s; H0[at] = H0[ta] = s * h;
          const X = I[k + 1], Y = I[k + 2], Z = I[k + 3], xx = I[k + 4], xy = I[k + 5], yy = I[k + 6], xz = I[k + 7], yz = I[k + 8], zz = I[k + 9];
          M[0][at] = X; M[1][at] = Y; M[2][at] = Z;
          let tr = 0.5 * (xx + yy + zz);
          M[3][at] = 1.5 * xx - tr; M[4][at] = 1.5 * xy; M[5][at] = 1.5 * yy - tr; M[6][at] = 1.5 * xz; M[7][at] = 1.5 * yz; M[8][at] = 1.5 * zz - tr;
          if (same) continue;
          // the same integrals seen from atom j: r - Rj = (r - Ri) + v
          const XX = xx + 2 * vx * X + vx * vx * s, YY = yy + 2 * vy * Y + vy * vy * s, ZZ = zz + 2 * vz * Z + vz * vz * s;
          M[0][ta] = X + vx * s; M[1][ta] = Y + vy * s; M[2][ta] = Z + vz * s;
          tr = 0.5 * (XX + YY + ZZ);
          M[3][ta] = 1.5 * XX - tr; M[5][ta] = 1.5 * YY - tr; M[8][ta] = 1.5 * ZZ - tr;
          M[4][ta] = 1.5 * (xy + vx * Y + vy * X + vx * vy * s); M[6][ta] = 1.5 * (xz + vx * Z + vz * X + vx * vz * s); M[7][ta] = 1.5 * (yz + vy * Z + vz * Y + vy * vz * s);
        }
      }
    }

    // ---- electrostatics: shell charges, and multipoles of the atoms
    const G = new Float64Array(ns * ns);
    for (let p = 0; p < ns; p++) for (let q = 0; q <= p; q++) { const g = 0.5 * (shells[p].hard + shells[q].hard), i = sAt[p], j = sAt[q], r = R[i * n + j]; G[p * ns + q] = G[q * ns + p] = i === j ? g : 1 / Math.sqrt(r * r + 1 / (g * g)); }
    const mrad = new Float64Array(n), dmrad = new Float64Array(n);
    for (let i = 0; i < n; i++) { const e = Math.exp(-4 * (cn[i] - el[i].vcn - 1.2)), t = (5 - el[i].mrad) / (1 + e); mrad[i] = el[i].mrad + t; dmrad[i] = (t * 4 * e) / (1 + e); }
    const f3 = new Float64Array(n * n), f5 = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { const r = R[i * n + j], u = (0.5 * (mrad[i] + mrad[j])) / r; f3[i * n + j] = f3[j * n + i] = 1 / (1 + 6 * u ** 3) / r ** 3; f5[i * n + j] = f5[j * n + i] = 1 / (1 + 6 * u ** 4) / r ** 5; }

    // ---- D4: weights of the reference molecules, and the damping of each pair
    const d4 = this.dispersionSetup(R, cn4);

    // ---- electrons arrange themselves: charges -> potential -> orbitals -> charges
    const nv = ns + 9 * n, L = choleskyInverse(S, na);
    if (!L) return "The atoms are too close to each other.";
    let v: Float64Array = this.last?.length === nv ? this.last.slice() : this.guess(R);
    let mix = new Mixer(nv);
    const kt = KB * this.temperature, H = new Float64Array(na * na), P = new Float64Array(na * na), vS = new Float64Array(ns), vM = new Float64Array(9 * n), vAt = new Float64Array(n), e = new Float64Array(na), fa = new Float64Array(na), fb = new Float64Array(na);
    const nb = (this.nel - this.unpaired) / 2, nA = nb + this.unpaired;
    if (nb < 0 || nA > na || !Number.isInteger(nb)) return "The charge and the number of unpaired electrons do not fit together.";
    let energy = 0, before = Infinity, C: Float64Array = H, rounds = 0, eDisp = 0, ready = false, q = new Float64Array(n);
    const potential = (u: Float64Array) => {
      // u: shell charges, then for each atom the dipole (3) and the quadrupole (6)
      vS.fill(0); vAt.fill(0); vM.fill(0);
      q = new Float64Array(n);
      for (let p = 0; p < ns; p++) q[sAt[p]] += u[p];
      for (let p = 0; p < ns; p++) { let s = 0; const at = p * ns; for (let k = 0; k < ns; k++) s += G[at + k] * u[k]; vS[p] = s + shells[p].gam3 * u[p] * u[p]; }
      for (let i = 0; i < n; i++) {
        const a = ns + 9 * i;
        for (let j = 0; j < i; j++) {
          const b = ns + 9 * j, X = -dx(i, j), Y = -dy(i, j), Z = -dz(i, j), g3 = f3[i * n + j], g5 = f5[i * n + j], r2 = R[i * n + j] ** 2;
          const mi = u[a] * X + u[a + 1] * Y + u[a + 2] * Z, mj = u[b] * X + u[b + 1] * Y + u[b + 2] * Z;
          const quad = (c: number) => u[c + 3] * X * X + u[c + 5] * Y * Y + u[c + 8] * Z * Z + 2 * (u[c + 4] * X * Y + u[c + 6] * X * Z + u[c + 7] * Y * Z);
          vAt[i] += -g3 * mj + g5 * quad(b); vAt[j] += g3 * mi + g5 * quad(a);
          for (let k = 0; k < 3; k++) { const w = k === 0 ? X : k === 1 ? Y : Z; vM[9 * i + k] += g3 * q[j] * w + g5 * (r2 * u[b + k] - 3 * mj * w); vM[9 * j + k] += -g3 * q[i] * w + g5 * (r2 * u[a + k] - 3 * mi * w); }
          const qi = q[i] * g5, qj = q[j] * g5;
          vM[9 * i + 3] += qj * X * X; vM[9 * i + 4] += 2 * qj * X * Y; vM[9 * i + 5] += qj * Y * Y; vM[9 * i + 6] += 2 * qj * X * Z; vM[9 * i + 7] += 2 * qj * Y * Z; vM[9 * i + 8] += qj * Z * Z;
          vM[9 * j + 3] += qi * X * X; vM[9 * j + 4] += 2 * qi * X * Y; vM[9 * j + 5] += qi * Y * Y; vM[9 * j + 6] += 2 * qi * X * Z; vM[9 * j + 7] += 2 * qi * Y * Z; vM[9 * j + 8] += qi * Z * Z;
        }
        for (let k = 0; k < 9; k++) vM[9 * i + k] += 2 * (k < 3 ? el[i].dk : el[i].qk) * u[a + k] * (k === 4 || k === 6 || k === 7 ? 2 : 1);
      }
    };
    const W = new Float64Array(na);
    // orbitals that hold electrons: up to 50 kT above the highest one
    const occupied = (u: Float64Array) => { const top = u[Math.min(na, Math.max(1, nA)) - 1] + 50 * kt + 1e-3; let k = nA; while (k < na && u[k] <= top) k++; return k; };
    const LIMIT = 250;
    for (rounds = 1; rounds <= LIMIT; rounds++) {
      potential(v);
      const vd = d4.potential(q);
      for (let i = 0; i < n; i++) vAt[i] += vd[i];
      for (let m = 0; m < na; m++) W[m] = vS[aoS[m]] + vAt[aoA[m]];
      for (let r = 0; r < na; r++) { const a = 9 * aoA[r], at = r * na; for (let c = 0; c < na; c++) { const k = at + c; H[k] = -(vM[a] * M[0][k] + vM[a + 1] * M[1][k] + vM[a + 2] * M[2][k] + vM[a + 3] * M[3][k] + vM[a + 4] * M[4][k] + vM[a + 5] * M[5][k] + vM[a + 6] * M[6][k] + vM[a + 7] * M[7][k] + vM[a + 8] * M[8][k]); } }
      for (let r = 0; r < na; r++) for (let c = 0; c <= r; c++) { const k = r * na + c, l = c * na + r; H[k] = H[l] = H0[k] - 0.5 * S[k] * (W[r] + W[c]) + 0.5 * (H[k] + H[l]); }
      C = eigenSym(H, L, na, e, occupied); // C[k * na + m]: orbital k
      const ts = fill(e, nA, kt, fa) + (nb === nA ? 0 : fill(e, nb, kt, fb));
      if (nb === nA) fb.set(fa);
      density(C, na, fa, fb, null, P);
      // the charges that belong to these orbitals
      const w = new Float64Array(nv);
      let band = 0;
      for (let r = 0; r < na; r++) {
        const at = r * na, b = ns + 9 * aoA[r];
        let s = 0, d0 = 0, d1 = 0, d2 = 0, d3 = 0, d5 = 0, d6 = 0, d7 = 0, d8 = 0, d9 = 0;
        for (let c = 0; c < na; c++) { const k = at + c, p = P[k]; s += p * S[k]; band += p * H0[k]; d0 += p * M[0][k]; d1 += p * M[1][k]; d2 += p * M[2][k]; d3 += p * M[3][k]; d5 += p * M[4][k]; d6 += p * M[5][k]; d7 += p * M[6][k]; d8 += p * M[7][k]; d9 += p * M[8][k]; }
        w[aoS[r]] -= s; w[b] -= d0; w[b + 1] -= d1; w[b + 2] -= d2; w[b + 3] -= d3; w[b + 4] -= d5; w[b + 5] -= d6; w[b + 6] -= d7; w[b + 7] -= d8; w[b + 8] -= d9;
      }
      for (let p = 0; p < ns; p++) w[p] += shells[p].occ;
      // the energy of these charges
      potential(w);
      let es = 0;
      for (let p = 0; p < ns; p++) es += 0.5 * w[p] * vS[p] - (shells[p].gam3 * w[p] ** 3) / 6;
      for (let i = 0; i < n; i++) { es += 0.5 * q[i] * vAt[i]; for (let k = 0; k < 9; k++) es += 0.5 * w[ns + 9 * i + k] * vM[9 * i + k]; }
      eDisp = d4.energy(q);
      energy = band + es + eDisp + (nb === nA ? 2 * ts : ts);
      let err = 0;
      for (let k = 0; k < nv; k++) err += (w[k] - v[k]) ** 2;
      err = Math.sqrt(err / nv);
      if (!Number.isFinite(err)) break;
      if (err < this.accuracy && Math.abs(energy - before) < 1e-7) { v = w; ready = true; break; }
      before = energy;
      // no end in sight: once more from the start, in small steps
      if (rounds === 90) { v = this.guess(R); mix = new Mixer(nv, 0.15, 25); before = Infinity; } else v = mix.next(v, w);
    }
    if (!ready) { this.last = null; return "No stable distribution of the electrons was found. Check the charge."; }
    this.last = v.slice();
    potential(v);
    const vd = d4.potential(q);
    for (let i = 0; i < n; i++) vAt[i] += vd[i];

    const three = d4.threeBody(wantGradient ? grad : null, x);
    const total = eRep + energy + three.energy;
    const out: Gfn2Result = {
      energy: total, q, dipole: [0, 0, 0], homo: nA ? e[Math.max(1, nA) - 1] * EV : -Infinity, lumo: nb < na ? e[nA < na ? nA : na - 1] * EV : Infinity, rounds,
      parts: { repulsion: eRep, electronic: energy - eDisp, dispersion: eDisp + three.energy },
    };
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) out.dipole[k] += 2.541746473 * (q[i] * x[3 * i + k] + v[ns + 9 * i + k]);
    if (!wantGradient) return out;

    // --------------------------------------------------------------- forces
    const X = new Float64Array(na * na); // energy-weighted density
    density(C, na, fa, fb, e, X);
    const dEdcn = new Float64Array(n), coef = new Float64Array(250), c = new Float64Array(10);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
      const vx = dx(i, j), vy = dy(i, j), vz = dz(i, j), r = R[i * n + j], r2 = r * r, rr = Math.sqrt(r / (el[i].rad + el[j].rad)), a = 9 * i, b = 9 * j;
      let gx = 0, gy = 0, gz = 0;
      // potential of the multipole operators of both atoms, written with r - Ri: constant, linear, quadratic
      const qi = traceless(vM, a), qj = traceless(vM, b);
      const lx = vM[b] + 2 * qj[0] * vx + qj[1] * vy + qj[3] * vz, ly = vM[b + 1] + qj[1] * vx + 2 * qj[2] * vy + qj[4] * vz, lz = vM[b + 2] + qj[3] * vx + qj[4] * vy + 2 * qj[5] * vz;
      c[0] = 0.5 * ((vM[b] + lx) * vx + (vM[b + 1] + ly) * vy + (vM[b + 2] + lz) * vz);
      c[1] = vM[a] + lx; c[2] = vM[a + 1] + ly; c[3] = vM[a + 2] + lz;
      for (let k = 0; k < 6; k++) c[4 + k] = qi[k] + qj[k];
      for (let p = s0[i]; p < s0[i] + el[i].shells.length; p++) for (let w = s0[j]; w < s0[j] + el[j].shells.length; w++) {
        const A = shells[p], B = shells[w], hs = hscale(A, B, i, j, rr), h = 0.5 * (level[p] + level[w]) * hs, na1 = 2 * A.l + 1, nb1 = 2 * B.l + 1;
        let ps = 0, big = 0, s0sum = 0, sx = 0, sy = 0, sz = 0;
        for (let m = 0, k = 0; m < na1; m++) for (let o = 0; o < nb1; o++, k += 10) {
          const at = (ao0[p] + m) * na + ao0[w] + o, d = P[at], f = 2 * d * h - 2 * X[at] - d * (W[ao0[p] + m] + W[ao0[w] + o]);
          coef[k] = f - d * c[0];
          for (let u = 1; u < 10; u++) coef[k + u] = -d * c[u];
          ps += d * S[at]; big = Math.max(big, Math.abs(d), Math.abs(X[at]));
          // the part of the operators that moves with atom j
          s0sum += d * S[at]; sx += d * M[0][at]; sy += d * M[1][at]; sz += d * M[2][at];
        }
        if (big < 1e-12) continue;
        contractGradient(A, B, vx, vy, vz, r2, coef);
        const dp = ((A.poly / (1 + A.poly * rr) + B.poly / (1 + B.poly * rr)) * 0.5 * rr) / r2, t = 2 * h * ps * dp;
        gx += GRAD[0] + t * vx - (lx * s0sum + 2 * qj[0] * sx + qj[1] * sy + qj[3] * sz);
        gy += GRAD[1] + t * vy - (ly * s0sum + qj[1] * sx + 2 * qj[2] * sy + qj[4] * sz);
        gz += GRAD[2] + t * vz - (lz * s0sum + qj[3] * sx + qj[4] * sy + 2 * qj[5] * sz);
        dEdcn[i] -= A.kcn * hs * ps; dEdcn[j] -= B.kcn * hs * ps;
      }
      grad[3 * i] += gx; grad[3 * i + 1] += gy; grad[3 * i + 2] += gz; grad[3 * j] -= gx; grad[3 * j + 1] -= gy; grad[3 * j + 2] -= gz;
      // shell charges
      let g = 0;
      for (let p = s0[i]; p < s0[i] + el[i].shells.length; p++) for (let w = s0[j]; w < s0[j] + el[j].shells.length; w++) g -= v[p] * v[w] * G[p * ns + w] ** 3;
      pull(i, j, g);
      this.multipoleGradient(i, j, -vx, -vy, -vz, r, 0.5 * (mrad[i] + mrad[j]), q, v, grad, dEdcn, dmrad);
    }
    for (let m = 0; m < na; m++) dEdcn[aoA[m]] -= shells[aoS[m]].kcn * P[m * na + m];
    const dEdcn4 = three.dcn;
    d4.gradient(q, pull, dEdcn4);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) pull(i, j, ((dEdcn[i] + dEdcn[j]) * dcn[i * n + j] + (dEdcn4[i] + dEdcn4[j]) * dcn4[i * n + j]) / R[i * n + j]);
    out.gradient = grad;
    return out;
  }

  private multipoleGradient(i: number, j: number, X: number, Y: number, Z: number, r: number, rr: number, q: Float64Array, v: Float64Array, grad: Float64Array, dEdcn: Float64Array, dmrad: Float64Array) {
    const a = this.ns + 9 * i, b = this.ns + 9 * j, r2 = r * r, u3 = 6 * (rr / r) ** 3, u5 = 6 * (rr / r) ** 4, d3 = 1 / (1 + u3), d5 = 1 / (1 + u5), g3 = d3 / (r2 * r), g5 = d5 / (r2 * r2 * r);
    const mi = v[a] * X + v[a + 1] * Y + v[a + 2] * Z, mj = v[b] * X + v[b + 1] * Y + v[b + 2] * Z, mm = v[a] * v[b] + v[a + 1] * v[b + 1] + v[a + 2] * v[b + 2];
    const t = [0, 0, 0, 0, 0, 0].map((_, k) => q[i] * v[b + 3 + k] + q[j] * v[a + 3 + k]);
    const tx = t[0] * X + t[1] * Y + t[3] * Z, ty = t[1] * X + t[2] * Y + t[4] * Z, tz = t[3] * X + t[4] * Y + t[5] * Z;
    const sd = q[j] * mi - q[i] * mj, rest = mm * r2 - 3 * mi * mj + tx * X + ty * Y + tz * Z;
    // along the line between the atoms: d(f/r^k)/dr / r
    const along = (sd * g3 * (-3 + 3 * u3 * d3) + rest * g5 * (-5 + 4 * u5 * d5)) / r2;
    const f = [X, Y, Z], tt = [tx, ty, tz];
    for (let k = 0; k < 3; k++) { const d = along * f[k] + g3 * (q[j] * v[a + k] - q[i] * v[b + k]) + g5 * (2 * mm * f[k] - 3 * (mi * v[b + k] + mj * v[a + k]) + 2 * tt[k]); grad[3 * j + k] += d; grad[3 * i + k] -= d; }
    const dr = (-3 * u3 * d3 * g3 * sd - 4 * u5 * d5 * g5 * rest) / rr;
    dEdcn[i] += 0.5 * dr * dmrad[i]; dEdcn[j] += 0.5 * dr * dmrad[j];
  }

  /** Charges to start from: the total charge spread, moved a little towards the more electronegative neighbours. */
  private guess(R: Float64Array): Float64Array {
    const { n, el, ns, sAt, shells } = this, v = new Float64Array(ns + 9 * n), q = new Float64Array(n).fill(this.charge / n);
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j && R[i * n + j] < 0.95 * (el[i].rcov + el[j].rcov)) q[i] += 0.12 * (el[j].en - el[i].en);
    for (let p = 0; p < ns; p++) { const e = el[sAt[p]], occ = e.shells.reduce((s, x) => s + x.occ, 0); v[p] = (q[sAt[p]] * shells[p].occ) / occ; }
    return v;
  }

  private dispersionSetup(R: Float64Array, cn: Float64Array) {
    const { n, el, z, c6 } = this, off = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) off[i + 1] = off[i] + el[i].refs.length;
    const m = off[n], w0 = new Float64Array(m), dw0 = new Float64Array(m);
    for (let i = 0; i < n; i++) {
      const r = el[i].refs;
      let most = -Infinity;
      for (const f of r) most = Math.max(most, -WF * (f.cn - cn[i]) ** 2);
      let norm = 0, dnorm = 0;
      r.forEach((f, k) => { const d = f.cn - cn[i]; for (let g = 1; g <= f.gauss; g++) { const e = Math.exp(-g * WF * d * d - most); w0[off[i] + k] += e; dw0[off[i] + k] += 2 * g * WF * d * e; } norm += w0[off[i] + k]; dnorm += dw0[off[i] + k]; });
      for (let k = off[i]; k < off[i + 1]; k++) { w0[k] /= norm; dw0[k] = (dw0[k] - w0[k] * dnorm) / norm; }
    }
    // zeta: how the charge of an atom changes its polarizability
    const scaled = (q: ArrayLike<number> | null) => {
      const w = new Float64Array(m), dq = new Float64Array(m), dc = new Float64Array(m);
      for (let i = 0; i < n; i++) { const Z = el[i].zeff, c = el[i].eta * GC, qm = Z + (q ? q[i] : 0); el[i].refs.forEach((f, k) => { const at = off[i] + k, qr = f.q + Z, ex = qm > 0 ? Math.exp(c * (1 - qr / qm)) : 0, s = Math.exp(GA * (1 - ex)); w[at] = w0[at] * s; dc[at] = dw0[at] * s; dq[at] = qm > 0 ? (-GA * c * ex * s * qr * w0[at]) / (qm * qm) : 0; }); }
      return { w, dq, dc };
    };
    const damp = new Float64Array(n * n), ddamp = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
      const r2 = R[i * n + j] ** 2, rq = 3 * el[i].r4r2 * el[j].r4r2, r0 = A1 * Math.sqrt(rq) + A2;
      if (r2 > 2500) continue;
      const t6 = 1 / (r2 ** 3 + r0 ** 6), t8 = 1 / (r2 ** 4 + r0 ** 8);
      damp[i * n + j] = damp[j * n + i] = -(t6 + S8 * rq * t8);
      ddamp[i * n + j] = ddamp[j * n + i] = 6 * r2 * r2 * t6 * t6 + 8 * S8 * rq * r2 ** 3 * t8 * t8;
    }
    /** sum over the other atoms: what each reference of each atom feels */
    const field = (w: Float64Array) => {
      const f = new Float64Array(m);
      for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
        const d = damp[i * n + j];
        if (!d) continue;
        const C = c6.get(z[i] * 128 + z[j])!, a = off[i], b = off[j], nb = off[j + 1] - b;
        for (let k = a; k < off[i + 1]; k++) { const wk = d * w[k]; let s = 0; for (let l = 0, at = (k - a) * nb; l < nb; l++, at++) { s += C[at] * w[b + l]; f[b + l] += C[at] * wk; } f[k] += d * s; }
      }
      return f;
    };
    const c6pair = (i: number, j: number, a: Float64Array, b: Float64Array) => { const C = c6.get(z[i] * 128 + z[j])!, nb = off[j + 1] - off[j]; let s = 0; for (let k = off[i], at = 0; k < off[i + 1]; k++) for (let l = 0; l < nb; l++, at++) s += a[k] * b[off[j] + l] * C[at]; return s; };
    return {
      energy: (q: Float64Array) => { const { w } = scaled(q), f = field(w); let e = 0; for (let k = 0; k < m; k++) e += 0.5 * w[k] * f[k]; return e; },
      potential: (q: Float64Array) => { const { w, dq } = scaled(q), f = field(w), v = new Float64Array(n); for (let i = 0; i < n; i++) for (let k = off[i]; k < off[i + 1]; k++) v[i] += dq[k] * f[k]; return v; },
      gradient: (q: Float64Array, pull: (i: number, j: number, f: number) => void, dcn: Float64Array) => {
        const { w, dc } = scaled(q), f = field(w);
        for (let i = 0; i < n; i++) { for (let k = off[i]; k < off[i + 1]; k++) dcn[i] += dc[k] * f[k]; for (let j = 0; j < i; j++) pull(i, j, c6pair(i, j, w, w) * ddamp[i * n + j]); }
      },
      threeBody: (grad: Float64Array | null, x: ArrayLike<number>) => {
        const { w, dc } = scaled(null), C = new Float64Array(n * n), dC = new Float64Array(n * n), r0 = new Float64Array(n * n), dcn = new Float64Array(n); // dC[i][j]: C6(i,j) by the coordination number of i
        let energy = 0;
        for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) { C[i * n + j] = C[j * n + i] = c6pair(i, j, w, w); if (grad) { dC[i * n + j] = c6pair(i, j, dc, w); dC[j * n + i] = c6pair(i, j, w, dc); } r0[i * n + j] = r0[j * n + i] = A1 * Math.sqrt(3 * el[i].r4r2 * el[j].r4r2) + A2; }
        for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) {
          const ij = i * n + j;
          if (R[ij] > 25) continue;
          for (let k = 0; k < j; k++) {
            const ik = i * n + k, jk = j * n + k;
            if (R[ik] > 25 || R[jk] > 25) continue;
            const a = R[ij] * R[ij], b = R[jk] * R[jk], c = R[ik] * R[ik], r1 = R[ij] * R[ik] * R[jk], r3 = r1 ** 3, r5 = r3 * r1 * r1, c9 = S9 * Math.sqrt(C[ij] * C[ik] * C[jk]);
            const u = 6 * Math.pow((r0[ij] * r0[ik] * r0[jk]) / r1, 16 / 3), f = 1 / (1 + u), ang = (0.375 * (a + b - c) * (a - b + c) * (-a + b + c)) / r5 + 1 / r3, e = c9 * ang * f;
            energy += e;
            if (!grad) continue;
            const df = (16 / 3) * u * f * f; // r df/dr
            const pair = (p: number, s: number, t: number, A: number, B: number) => {
              const da = (-0.375 * (p ** 3 + p * p * (s + t) + p * (3 * s * s + 2 * s * t + 3 * t * t) - 5 * (s - t) ** 2 * (s + t))) / r5, g = (c9 * (da * f + ang * df)) / p;
              for (let m = 0; m < 3; m++) { const d = g * (x[3 * A + m] - x[3 * B + m]); grad[3 * A + m] += d; grad[3 * B + m] -= d; }
            };
            pair(a, b, c, i, j); pair(b, a, c, j, k); pair(c, a, b, i, k);
            dcn[i] += 0.5 * e * (dC[ij] / C[ij] + dC[ik] / C[ik]); dcn[j] += 0.5 * e * (dC[j * n + i] / C[ij] + dC[jk] / C[jk]); dcn[k] += 0.5 * e * (dC[k * n + i] / C[ik] + dC[k * n + j] / C[jk]);
          }
        }
        return { energy, dcn };
      },
    };
  }
}

/** The six quadrupole potentials as factors of xx, xy, yy, xz, yz, zz of the plain second moments. */
function traceless(v: Float64Array, at: number): number[] {
  const tr = 0.5 * (v[at + 3] + v[at + 5] + v[at + 8]);
  return [1.5 * v[at + 3] - tr, 1.5 * v[at + 4], 1.5 * v[at + 5] - tr, 1.5 * v[at + 6], 1.5 * v[at + 7], 1.5 * v[at + 8] - tr];
}

/** P = sum of (fa + fb) c c^T over the orbitals, times the orbital energy when `e` is given. C holds one orbital per row. */
function density(C: Float64Array, n: number, fa: Float64Array, fb: Float64Array, e: Float64Array | null, P: Float64Array) {
  P.fill(0);
  let k = 0;
  const f = (i: number) => (fa[i] + fb[i]) * (e ? e[i] : 1), used = (i: number) => fa[i] + fb[i] > 1e-13;
  const last = (() => { let i = n; while (i > 0 && !used(i - 1)) i--; return i; })();
  for (; k + 3 < last; k += 4) { // four orbitals at a time
    const a = k * n, b = a + n, c = b + n, d = c + n, f0 = f(k), f1 = f(k + 1), f2 = f(k + 2), f3 = f(k + 3);
    for (let i = 0; i < n; i++) { const x0 = f0 * C[a + i], x1 = f1 * C[b + i], x2 = f2 * C[c + i], x3 = f3 * C[d + i], at = i * n; for (let j = 0; j <= i; j++) P[at + j] += x0 * C[a + j] + x1 * C[b + j] + x2 * C[c + j] + x3 * C[d + j]; }
  }
  for (; k < last; k++) { const a = k * n, f0 = f(k); for (let i = 0; i < n; i++) { const x0 = f0 * C[a + i], at = i * n; for (let j = 0; j <= i; j++) P[at + j] += x0 * C[a + j]; } }
  for (let i = 0; i < n; i++) for (let j = 0; j < i; j++) P[j * n + i] = P[i * n + j];
}

/** Next charges from the last few attempts (Anderson mixing). */
class Mixer {
  private X: Float64Array[] = []; private F: Float64Array[] = [];
  constructor(private n: number, private damp = 0.6, private keep = 12) {}
  next(x: Float64Array, out: Float64Array): Float64Array {
    const n = this.n, f = new Float64Array(n);
    for (let i = 0; i < n; i++) f[i] = out[i] - x[i];
    this.X.push(x.slice()); this.F.push(f);
    if (this.X.length > this.keep) { this.X.shift(); this.F.shift(); }
    const m = this.X.length - 1, r = new Float64Array(n);
    for (let i = 0; i < n; i++) r[i] = x[i] + this.damp * f[i];
    if (!m) return r;
    // the mixture of the last attempts whose error is smallest
    const A: number[][] = [], b: number[] = [], d = this.F.slice(0, m).map((g) => { const y = new Float64Array(n); for (let i = 0; i < n; i++) y[i] = f[i] - g[i]; return y; });
    for (let i = 0; i < m; i++) { A.push([]); for (let j = 0; j < m; j++) { let s = 0; for (let k = 0; k < n; k++) s += d[i][k] * d[j][k]; A[i].push(s); } let s = 0; for (let k = 0; k < n; k++) s += d[i][k] * f[k]; b.push(s); }
    for (let i = 0; i < m; i++) A[i][i] *= 1 + 1e-8;
    const c = solve(A, b);
    if (!c) return r;
    for (let j = 0; j < m; j++) { const X = this.X[j], g = d[j], w = c[j]; for (let i = 0; i < n; i++) r[i] -= w * (x[i] - X[i] + this.damp * g[i]); }
    return r;
  }
}
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    if (!(Math.abs(M[p][i]) > 1e-300)) return null;
    [M[i], M[p]] = [M[p], M[i]];
    for (let k = i + 1; k < n; k++) { const f = M[k][i] / M[i][i]; for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j]; }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j]; x[i] = s / M[i][i]; }
  return x.every(Number.isFinite) ? x : null;
}

/** Error function (W. J. Cody's rational approximations, as series and continued fraction; 1e-15). */
function erf(x: number): number {
  const a = Math.abs(x);
  if (a > 6) return Math.sign(x);
  if (a < 2.5) { let t = a, s = a; for (let k = 1; k < 60; k++) { t *= (-a * a) / k; const d = t / (2 * k + 1); s += d; if (Math.abs(d) < 1e-17) break; } return (Math.sign(x) * 2 * s) / Math.sqrt(Math.PI); }
  let f = 0;
  for (let k = 60; k > 0; k--) f = k / 2 / (a + f);
  return Math.sign(x) * (1 - Math.exp(-a * a) / ((a + f) * Math.sqrt(Math.PI)));
}

export const gfn2Elements = (el: string[]): number[] | string => { const z = el.map(atomicNumber), bad = z.findIndex((k) => !(k >= 1 && k <= 86)); return bad < 0 ? z : `GFN2-xTB has no parameters for ${el[bad]}.`; };
