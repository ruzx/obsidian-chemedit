// The Gaussian-process model behind every suggestion ChemEdit makes.
//
// Small data (5–100 experiments), mixed factors: a categorical factor matches or it does not,
// a numeric factor is smooth. The kernel is a mixture of additive main effects and one product
// (interaction) term; the weight rho, the amplitude and the noise are chosen by maximum marginal
// likelihood over a small grid, which is stable on tiny data sets and needs no gradients.

export interface GpFit {
  predict: (x: number[]) => { mean: number; sd: number };
  /** log marginal likelihood of the chosen hyperparameters */
  lml: number;
  amp: number;
  rho: number;
  noise: number;
}

export function chol(A: number[][]): number[][] | null {
  const n = A.length, L = A.map(() => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = A[i][j];
    for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    if (i === j) { if (s <= 0) return null; L[i][i] = Math.sqrt(s); } else L[i][j] = s / L[j][j];
  }
  return L;
}
export const solveL = (L: number[][], b: number[]) => { const x = b.slice(); for (let i = 0; i < x.length; i++) { for (let k = 0; k < i; k++) x[i] -= L[i][k] * x[k]; x[i] /= L[i][i]; } return x; };
export const solveLT = (L: number[][], b: number[]) => { const x = b.slice(); for (let i = x.length - 1; i >= 0; i--) { for (let k = i + 1; k < x.length; k++) x[i] -= L[k][i] * x[k]; x[i] /= L[i][i]; } return x; };

export const erf = (x: number) => { const t = 1 / (1 + 0.3275911 * Math.abs(x)); const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; };
export const Phi = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
export const phi = (z: number) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

/** Expected improvement over `best` (both in the same, usually standardised, units). */
export function expectedImprovement(mean: number, sd: number, best: number, xi = 0.01): number {
  if (!(sd > 0)) return Math.max(0, mean - best - xi);
  const z = (mean - best - xi) / sd;
  return (mean - best - xi) * Phi(z) + sd * phi(z);
}

export const kernelOf = (isNum: boolean[], rho: number, ls = 0.35) => (a: number[], b: number[]) => {
  let m = 0, prod = 1;
  for (let i = 0; i < a.length; i++) {
    const sim = isNum[i] ? Math.exp(-((a[i] - b[i]) ** 2) / (2 * ls * ls)) : a[i] === b[i] ? 1 : 0;
    m += sim; prod *= sim;
  }
  return (1 - rho) * (m / (a.length || 1)) + rho * prod + 0.05;
};

const RHOS = [0.05, 0.2, 0.4, 0.7];
const NOISES = [0.03, 0.08];
const AMPS = [1, 2, 4];

/** Fit the model. `y` should be standardised (mean 0, sd 1). Returns null if no fit is possible. */
export function fitGP(X: number[][], y: number[], isNum: boolean[]): GpFit | null {
  if (!X.length || X.length !== y.length) return null;
  let best: { L: number[][]; alpha: number[]; rho: number; noise: number; lml: number; amp: number } | null = null;
  for (const rho of RHOS) for (const noise of NOISES) for (const amp of AMPS) {
    const kern = kernelOf(isNum, rho);
    const K = X.map((a, i) => X.map((b, j) => amp * kern(a, b) + (i === j ? noise : 0)));
    const L = chol(K);
    if (!L) continue;
    const alpha = solveLT(L, solveL(L, y));
    const lml = -0.5 * y.reduce((s, v, i) => s + v * alpha[i], 0) - L.reduce((s, r, i) => s + Math.log(r[i]), 0);
    if (!best || lml > best.lml) best = { L, alpha, rho, noise, lml, amp };
  }
  if (!best) return null;
  const { L, alpha, rho, amp, noise, lml } = best;
  const kern = kernelOf(isNum, rho);
  return {
    lml, amp, rho, noise,
    predict: (x: number[]) => {
      const k = X.map((a) => amp * kern(a, x));
      const mean = k.reduce((s, v, i) => s + v * alpha[i], 0);
      const v = solveL(L, k);
      const varr = Math.max(1e-9, amp * kern(x, x) - v.reduce((s, q) => s + q * q, 0));
      return { mean, sd: Math.sqrt(varr) };
    },
  };
}

/** Leave-one-out predictions, for honest error estimates and for factor importance. */
export function looPredictions(X: number[][], y: number[], isNum: boolean[]): number[] | null {
  if (X.length < 3) return null;
  const out: number[] = [];
  for (let i = 0; i < X.length; i++) {
    const Xi = X.filter((_, j) => j !== i), yi = y.filter((_, j) => j !== i);
    const g = fitGP(Xi, yi, isNum);
    if (!g) return null;
    out.push(g.predict(X[i]).mean);
  }
  return out;
}

export const rmse = (a: number[], b: number[]) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / (a.length || 1));

/** A small deterministic random generator, so that every suggestion can be reproduced. */
export function rng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

/** One standard normal draw from two uniforms (Box–Muller). */
export const normalFrom = (u1: number, u2: number) => Math.sqrt(-2 * Math.log(Math.max(u1, 1e-12))) * Math.cos(2 * Math.PI * u2);
