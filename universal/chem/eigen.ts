// Eigenvalues and eigenvectors of symmetric matrices, for gfn2.ts: Householder reduction to three diagonals, then QL.
// Classic algorithms (Wilkinson and Reinsch; EISPACK tred2 and tql2), written so that the inner loops run along rows.
// When only the lower part of the vectors is needed, they come from inverse iteration (as in LAPACK's dstein), which saves more
// than half of the time; each one is tested, and the slower way is used when a test fails.

/** L^-1 (lower triangle, by rows) of S = L L^T; null when S is not positive definite. */
export function choleskyInverse(S: Float64Array, n: number): Float64Array | null {
  const L = S.slice(), X = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = L[i * n + j];
    const a = i * n, b = j * n;
    for (let k = 0; k < j; k++) s -= L[a + k] * L[b + k];
    if (i === j) { if (!(s > 1e-10)) return null; L[a + i] = Math.sqrt(s); } else L[a + j] = s / L[b + j];
  }
  for (let i = 0; i < n; i++) {
    const a = i * n, d = 1 / L[a + i];
    for (let k = 0; k < i; k++) { const f = -L[a + k] * d, b = k * n; if (f) for (let j = 0; j <= k; j++) X[a + j] += f * X[b + j]; }
    X[a + i] = d;
  }
  return X;
}

/** H c = e S c with Li = L^-1 of S. Fills e (rising) and returns the vectors, one per row: all, or the first `need(e)` (the other rows stay 0). */
export function eigenSym(H: Float64Array, Li: Float64Array, n: number, e: Float64Array, need?: (e: Float64Array) => number): Float64Array {
  // A = Li H Li^T
  const T = new Float64Array(n * n), A = new Float64Array(n * n);
  // (of T only the columns up to the row are needed)
  for (let i = 0; i < n; i++) {
    const a = i * n;
    let k = 0;
    for (; k + 3 <= i; k += 4) { const f = Li[a + k], g = Li[a + k + 1], h = Li[a + k + 2], l = Li[a + k + 3], b = k * n, c = b + n, d = c + n, q = d + n; for (let j = 0; j <= i; j++) T[a + j] += f * H[b + j] + g * H[c + j] + h * H[d + j] + l * H[q + j]; }
    for (; k <= i; k++) { const f = Li[a + k], b = k * n; for (let j = 0; j <= i; j++) T[a + j] += f * H[b + j]; }
  }
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) { let s = 0, k = 0; const a = i * n, b = j * n; for (; k + 3 <= j; k += 4) s += T[a + k] * Li[b + k] + T[a + k + 1] * Li[b + k + 1] + T[a + k + 2] * Li[b + k + 2] + T[a + k + 3] * Li[b + k + 3]; for (; k <= j; k++) s += T[a + k] * Li[b + k]; A[a + j] = A[b + i] = s; }
  const { V, m } = eigen(A, n, e, need), C = new Float64Array(n * n);
  // back: c = Li^T v
  for (let i = 0; i < m; i++) {
    const a = i * n;
    let k = 0;
    for (; k + 3 < n; k += 4) { const f = V[a + k], g = V[a + k + 1], h = V[a + k + 2], l = V[a + k + 3], b = k * n, c = b + n, d = c + n, q = d + n; for (let j = 0; j <= k + 3; j++) C[a + j] += f * Li[b + j] + g * Li[c + j] + h * Li[d + j] + l * Li[q + j]; }
    for (; k < n; k++) { const f = V[a + k], b = k * n; for (let j = 0; j <= k; j++) C[a + j] += f * Li[b + j]; }
  }
  return C;
}

/** Symmetric A (destroyed): eigenvalues into e, rising; eigenvectors as rows of V, the first m of them. */
export function eigen(A: Float64Array, n: number, e: Float64Array, need?: (e: Float64Array) => number): { V: Float64Array; m: number } {
  const d = new Float64Array(n), o = new Float64Array(n), p = new Float64Array(n), tau = new Float64Array(n);
  // Householder, from the last row up: row i keeps its vector u (length i), full symmetric storage so that A u runs along rows
  for (let i = n - 1; i > 0; i--) {
    const a = i * n;
    let s = 0;
    for (let k = 0; k < i; k++) s += A[a + k] * A[a + k];
    const last = A[a + i - 1];
    d[i] = A[a + i];
    if (s - last * last < 1e-30) { o[i] = last; tau[i] = 0; continue; }
    const g = last > 0 ? -Math.sqrt(s) : Math.sqrt(s), h = s - last * g;
    o[i] = g; A[a + i - 1] = last - g; tau[i] = 1 / h;
    p.fill(0, 0, i);
    for (let k = 0; k < i; k++) { const b = k * n, u = A[a + k]; let t = A[b + k] * u; for (let j = 0; j < k; j++) { const m = A[b + j]; t += m * A[a + j]; p[j] += m * u; } p[k] += t; }
    let f = 0;
    for (let k = 0; k < i; k++) { p[k] /= h; f += p[k] * A[a + k]; }
    f /= 2 * h;
    for (let k = 0; k < i; k++) p[k] -= f * A[a + k];
    for (let k = 0; k < i; k++) { const b = k * n, u = A[a + k], w = p[k]; for (let j = 0; j <= k; j++) A[b + j] -= u * p[j] + w * A[a + j]; }
  }
  d[0] = A[0];
  const b = new Float64Array(n + 1);
  for (let i = 1; i < n; i++) b[i - 1] = o[i];
  let out: Float64Array | null = null, m = n;
  if (need) {
    const dd = d.slice();
    quick(dd, b.slice(), n, null);
    e.set(dd.sort());
    m = Math.max(0, Math.min(n, need(e)));
    out = lowest(d, b, n, e, m);
  }
  if (!out) {
    const V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1;
    quick(d, b, n, V);
    const order = Array.from(d, (_, i) => i).sort((x, y) => d[x] - d[y]), W = new Float64Array(n * n);
    order.forEach((k, i) => { e[i] = d[k]; W.set(V.subarray(k * n, k * n + n), i * n); });
    out = W; m = n;
  }
  // the Householder reflections, in the reverse order, on every vector
  for (let v = 0; v < m; v++) { const z = v * n; for (let i = 1; i < n; i++) { if (!tau[i]) continue; const a = i * n; let s = 0; for (let k = 0; k < i; k++) s += A[a + k] * out[z + k]; s *= tau[i]; for (let k = 0; k < i; k++) out[z + k] -= s * A[a + k]; } }
  return { V: out, m };
}

/** QL with implicit shifts on three diagonals (d, and b beside it). V: the unit matrix, turned row against row into the vectors. */
function quick(d: Float64Array, b: Float64Array, n: number, V: Float64Array | null) {
  for (let l = 0; l < n; l++) {
    for (let turn = 0; turn < 60; turn++) {
      let m = l;
      for (; m < n - 1; m++) { const t = Math.abs(d[m]) + Math.abs(d[m + 1]); if (Math.abs(b[m]) <= 1.2e-16 * t) break; }
      if (m === l) break;
      let g = (d[l + 1] - d[l]) / (2 * b[l]), r = Math.sqrt(g * g + 1);
      g = d[m] - d[l] + b[l] / (g + (g >= 0 ? r : -r));
      let s = 1, c = 1, q = 0, i = m - 1;
      for (; i >= l; i--) {
        let f = s * b[i];
        const t = c * b[i];
        r = Math.sqrt(f * f + g * g); b[i + 1] = r;
        if (r === 0) { d[i + 1] -= q; b[m] = 0; break; }
        s = f / r; c = g / r; g = d[i + 1] - q; r = (d[i] - g) * s + 2 * c * t; q = s * r; d[i + 1] = g + q; g = c * r - t;
        if (V) for (let k = 0, x = (i + 1) * n, y = i * n; k < n; k++, x++, y++) { f = V[x]; const w = V[y]; V[x] = s * w + c * f; V[y] = c * w - s * f; }
      }
      if (r === 0 && i >= l) continue;
      d[l] -= q; b[l] = g; b[m] = 0;
    }
  }
}

/** The vectors of the lowest m eigenvalues e of three diagonals, by inverse iteration. null when one is not good enough. */
function lowest(d: Float64Array, b: Float64Array, n: number, e: Float64Array, m: number): Float64Array | null {
  const V = new Float64Array(n * n), u0 = new Float64Array(n), u1 = new Float64Array(n), u2 = new Float64Array(n), low = new Float64Array(n), swap = new Uint8Array(n), x = new Float64Array(n);
  let size = 0, seed = 1, group = 0;
  for (let i = 0; i < n; i++) size = Math.max(size, Math.abs(d[i]) + Math.abs(b[i]) + (i ? Math.abs(b[i - 1]) : 0));
  const near = 1e-3 * size, tiny = 2.3e-16 * size || 1e-300;
  let used = -Infinity;
  for (let v = 0; v < m; v++) {
    // equal eigenvalues are pulled apart a little, so that they do not give the same vector
    const l = Math.max(e[v], used + 10 * tiny);
    used = l;
    if (v && e[v] - e[v - 1] > near) group = v;
    // T - l = P L U
    let a = d[0] - l, c = b[0];
    for (let i = 0; i < n - 1; i++) {
      const s = b[i], an = d[i + 1] - l, cn = i + 1 < n - 1 ? b[i + 1] : 0;
      if (Math.abs(a) >= Math.abs(s)) { const f = a ? s / a : 0; if (!a) a = tiny; u0[i] = a; u1[i] = c; u2[i] = 0; low[i] = f; swap[i] = 0; a = an - f * c; c = cn; }
      else { const f = a / s; u0[i] = s; u1[i] = an; u2[i] = cn; low[i] = f; swap[i] = 1; a = c - f * an; c = -f * cn; }
    }
    u0[n - 1] = a || tiny;
    for (let i = 0; i < n; i++) if (Math.abs(u0[i]) < tiny) u0[i] = u0[i] < 0 ? -tiny : tiny;
    for (let i = 0; i < n; i++) { seed = (seed * 16807) % 2147483647; x[i] = seed / 2147483647 - 0.5; }
    const at = v * n;
    let good = false;
    for (let turn = 0; turn < 6 && !good; turn++) {
      if (turn) for (let i = 0; i < n - 1; i++) { if (swap[i]) { const t = x[i]; x[i] = x[i + 1]; x[i + 1] = t - low[i] * x[i]; } else x[i + 1] -= low[i] * x[i]; }
      for (let i = n - 1; i >= 0; i--) x[i] = (x[i] - (i + 1 < n ? u1[i] * x[i + 1] : 0) - (i + 2 < n ? u2[i] * x[i + 2] : 0)) / u0[i];
      let big = 0;
      for (let i = 0; i < n; i++) big = Math.max(big, Math.abs(x[i]));
      if (!(big > 0) || !Number.isFinite(big)) return null;
      for (let i = 0; i < n; i++) x[i] /= big;
      for (let twice = 0; twice < 2; twice++) for (let w = group; w < v; w++) { const z = w * n; let s = 0; for (let i = 0; i < n; i++) s += V[z + i] * x[i]; for (let i = 0; i < n; i++) x[i] -= s * V[z + i]; }
      let s = 0;
      for (let i = 0; i < n; i++) s += x[i] * x[i];
      if (!(s > 1e-200)) { for (let i = 0; i < n; i++) { seed = (seed * 16807) % 2147483647; x[i] = seed / 2147483647 - 0.5; } continue; }
      s = 1 / Math.sqrt(s);
      for (let i = 0; i < n; i++) x[i] *= s;
      if (!turn) continue;
      let off = 0;
      for (let i = 0; i < n; i++) off = Math.max(off, Math.abs((d[i] - e[v]) * x[i] + (i ? b[i - 1] * x[i - 1] : 0) + (i < n - 1 ? b[i] * x[i + 1] : 0)));
      good = off < 1e-12 * size * Math.sqrt(n) + 1e-15;
    }
    if (!good) return null;
    V.set(x, at);
  }
  return V;
}
