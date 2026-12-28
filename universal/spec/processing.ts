// ─────────────────────────────────────────────────────────────
//  ChemSpec – numerical processing (FFT, phasing, baseline,
//  peak picking, integration, multiplet analysis)
// ─────────────────────────────────────────────────────────────
import { FidData, Multiplet, SpecDoc, WATER, solventByName } from './types';

// ── helpers ──────────────────────────────────────────────────
export const nextPow2 = (n: number) => { let p = 1; while (p < n) p <<= 1; return p; };

/** Index of the sample closest to v. Works for increasing or decreasing arrays. */
export function indexOf(x: Float64Array, v: number): number {
    const n = x.length; if (n === 0) return 0;
    const dec = x[0] > x[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if ((x[mid] > v) === dec) lo = mid; else hi = mid;
    }
    return Math.abs(x[lo] - v) <= Math.abs(x[hi] - v) ? lo : hi;
}

export function isMonotonic(x: Float64Array): boolean {
    if (x.length < 3) return true;
    const s = Math.sign(x[x.length - 1] - x[0]);
    for (let i = 1; i < x.length; i++) if (Math.sign(x[i] - x[i - 1]) === -s) return false;
    return true;
}

export function range(a: Float64Array, i0 = 0, i1 = a.length - 1): [number, number] {
    let mn = Infinity, mx = -Infinity;
    for (let i = Math.max(0, i0); i <= Math.min(a.length - 1, i1); i++) { const v = a[i]; if (v < mn) mn = v; if (v > mx) mx = v; }
    return [mn, mx];
}

// ── FFT (in-place, radix-2) ──────────────────────────────────
export function fft(re: Float64Array, im: Float64Array, inverse = false) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (inverse ? 2 : -2) * Math.PI / len;
        const wr = Math.cos(ang), wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0;
            for (let j = 0; j < len / 2; j++) {
                const a = i + j, b = a + len / 2;
                const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
                re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
                const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
            }
        }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/** FID → complex spectrum ordered from high to low frequency, plus ppm axis. */
export function fidToSpectrum(fid: FidData, lb: number, zf: number) {
    const np = fid.re.length;
    const n = nextPow2(np) * Math.max(1, zf);
    const re = new Float64Array(n), im = new Float64Array(n);
    const dw = 1 / fid.swHz;
    const sgn = fid.conjugate ? -1 : 1;
    for (let i = 0; i < np; i++) {
        const t = Math.max(0, i - fid.grpdly) * dw;
        const w = lb ? Math.exp(-Math.PI * lb * t) : 1;
        re[i] = fid.re[i] * w; im[i] = sgn * fid.im[i] * w;
    }
    // first point of the true FID gets half weight (removes DC offset)
    const fp = Math.round(fid.grpdly);
    if (fp < np) { re[fp] *= 0.5; im[fp] *= 0.5; }
    fft(re, im);
    // fftshift + remove digital-filter delay (linear phase) + reverse → high freq first
    const R = new Float64Array(n), I = new Float64Array(n);
    for (let k = 0; k < n; k++) {
        const src = (k + n / 2) % n;           // shifted index
        const kSigned = k - n / 2;
        const ph = 2 * Math.PI * fid.grpdly * kSigned / n;
        const c = Math.cos(ph), s = Math.sin(ph);
        const r = re[src], m = im[src];
        const dst = n - 1 - k;
        R[dst] = r * c - m * s; I[dst] = r * s + m * c;
    }
    // ppm axis: index 0 = +sw/2 relative to carrier
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) {
        const fHz = fid.swHz / 2 - (i * fid.swHz) / n;
        x[i] = ((fid.sfo1 * 1e6 + fHz) - fid.sf * 1e6) / fid.sf;
    }
    return { x, re: R, im: I };
}

/** Imaginary part reconstructed via Hilbert transform (for real-only spectra). */
export function hilbertImag(y: Float64Array): Float64Array {
    const n0 = y.length, n = nextPow2(n0 * 2);
    const re = new Float64Array(n), im = new Float64Array(n);
    re.set(y);
    fft(re, im);
    for (let k = 1; k < n / 2; k++) { re[k] *= 2; im[k] *= 2; }
    for (let k = n / 2 + 1; k < n; k++) { re[k] = 0; im[k] = 0; }
    fft(re, im, true);
    return im.slice(0, n0);
}

export function applyPhase(re: Float64Array, im: Float64Array, ph0: number, ph1: number, pivotFrac: number): Float64Array {
    const n = re.length, out = new Float64Array(n);
    const d2r = Math.PI / 180;
    for (let i = 0; i < n; i++) {
        const p = (ph0 + ph1 * (i / (n - 1) - pivotFrac)) * d2r;
        out[i] = re[i] * Math.cos(p) - im[i] * Math.sin(p);
    }
    return out;
}

/** Automatic phasing – ACME (entropy of 1st derivative + negativity penalty). */
export function autoPhase(re: Float64Array, im: Float64Array, pivotFrac: number): { ph0: number; ph1: number } {
    // work on a decimated copy (by local magnitude maxima) for speed
    const step = Math.max(1, Math.floor(re.length / 16384));
    const m = Math.floor(re.length / step);
    const r = new Float64Array(m), q = new Float64Array(m);
    for (let i = 0; i < m; i++) { r[i] = re[i * step]; q[i] = im[i * step]; }
    let scale = 0; for (let i = 0; i < m; i++) scale = Math.max(scale, Math.hypot(r[i], q[i]));
    if (!scale) return { ph0: 0, ph1: 0 };
    for (let i = 0; i < m; i++) { r[i] /= scale; q[i] /= scale; }
    const cost = (p0: number, p1: number) => {
        const y = applyPhase(r, q, p0, p1, pivotFrac);
        let sum = 0; const d = new Float64Array(m - 1);
        for (let i = 0; i < m - 1; i++) { d[i] = Math.abs(y[i + 1] - y[i]); sum += d[i]; }
        let ent = 0; if (sum > 0) for (let i = 0; i < m - 1; i++) { const h = d[i] / sum; if (h > 0) ent -= h * Math.log(h); }
        let pen = 0, tot = 0;
        for (let i = 0; i < m; i++) { tot += y[i]; if (y[i] < 0) pen += y[i] * y[i]; }
        return ent + 1000 * pen + (tot < 0 ? 1e6 : 0);
    };
    let best0 = 0, best1 = 0, bestC = Infinity;
    for (let p0 = -180; p0 < 180; p0 += 5) { const c = cost(p0, 0); if (c < bestC) { bestC = c; best0 = p0; } }
    // coordinate descent refinement
    let s0 = 5, s1 = 60;
    for (let it = 0; it < 60 && (s0 > 0.05 || s1 > 0.1); it++) {
        let moved = false;
        for (const [d0, d1] of [[s0, 0], [-s0, 0], [0, s1], [0, -s1]]) {
            const c = cost(best0 + d0, best1 + d1);
            if (c < bestC) { bestC = c; best0 += d0; best1 += d1; moved = true; break; }
        }
        if (!moved) { s0 /= 2; s1 /= 2; }
    }
    const wrap = (a: number) => ((a + 180) % 360 + 360) % 360 - 180;
    return { ph0: Math.round(wrap(best0) * 10) / 10, ph1: Math.round(best1 * 10) / 10 };
}

// ── noise / baseline ─────────────────────────────────────────
export function estimateNoise(y: Float64Array, i0 = 0, i1 = y.length - 1): number {
    // median absolute deviation of first differences (robust to peaks)
    const n = Math.max(0, i1 - i0);
    if (n < 4) return 1e-12;
    const step = Math.max(1, Math.floor(n / 20000));
    const d: number[] = [];
    for (let i = i0 + step; i <= i1; i += step) d.push(Math.abs(y[i] - y[i - step]));
    d.sort((a, b) => a - b);
    return (d[Math.floor(d.length / 2)] / 0.6745) / Math.SQRT2 || 1e-12;
}

function solve(A: number[][], b: number[]): number[] {
    const n = b.length;
    for (let c = 0; c < n; c++) {
        let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
        [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
        const v = A[c][c] || 1e-30;
        for (let r = c + 1; r < n; r++) { const f = A[r][c] / v; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
    }
    const x = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = s / (A[r][r] || 1e-30); }
    return x;
}

/** Iterative polynomial baseline: signal points are progressively excluded. */
export function polyBaseline(y: Float64Array, order: number): Float64Array {
    const n = y.length; const step = Math.max(1, Math.floor(n / 4096));
    const idx: number[] = []; for (let i = 0; i < n; i += step) idx.push(i);
    let use = idx.map(() => true);
    let coef: number[] = new Array<number>(order + 1).fill(0);
    const tOf = (i: number) => (2 * i) / (n - 1) - 1;
    const evalP = (t: number) => { let s = 0, p = 1; for (let k = 0; k <= order; k++) { s += coef[k] * p; p *= t; } return s; };
    for (let it = 0; it < 12; it++) {
        const A = Array.from({ length: order + 1 }, () => new Array<number>(order + 1).fill(0));
        const b = new Array<number>(order + 1).fill(0);
        idx.forEach((i, j) => {
            if (!use[j]) return;
            const t = tOf(i); const pw: number[] = []; let p = 1;
            for (let k = 0; k <= 2 * order; k++) { pw.push(p); p *= t; }
            for (let r = 0; r <= order; r++) { b[r] += y[i] * pw[r]; for (let c = 0; c <= order; c++) A[r][c] += pw[r + c]; }
        });
        coef = solve(A, b);
        const res = idx.map((i) => y[i] - evalP(tOf(i)));
        const kept = res.filter((_, j) => use[j]).map(Math.abs).sort((a, b2) => a - b2);
        const sigma = (kept[Math.floor(kept.length / 2)] || 0) * 1.4826 || 1e-12;
        const next = res.map((r) => r < 3 * sigma);
        if (next.every((v, j) => v === use[j])) break;
        use = next;
    }
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = evalP(tOf(i));
    return out;
}

// ── processing pipeline ──────────────────────────────────────
export function processDoc(doc: SpecDoc) {
    const s = doc.spec, p = doc.proc;
    let x: Float64Array, y: Float64Array;
    if (s.kind === 'NMR') {
        let re: Float64Array, im: Float64Array | undefined;
        if (doc.useFid && s.fid) {
            const key = `${p.lb}|${p.zf}`;
            if (doc.cache.fftKey !== key || !doc.cache.re) {
                const r = fidToSpectrum(s.fid, p.lb, p.zf);
                doc.cache = { fftKey: key, re: r.re, im: r.im, x: r.x };
            }
            re = doc.cache.re as Float64Array; im = doc.cache.im; x = doc.cache.x as Float64Array;
        } else {
            re = s.y; x = s.x; im = s.yi;
            if (!im && (p.ph0 || p.ph1)) { doc.cache.hilbert = doc.cache.hilbert || hilbertImag(re); im = doc.cache.hilbert; }
        }
        const pivotFrac = isNaN(p.pivot) ? 0.5 : Math.min(1, Math.max(0, indexOf(x, p.pivot - p.ref) / (x.length - 1)));
        y = im && (p.ph0 || p.ph1) ? applyPhase(re, im, p.ph0, p.ph1, pivotFrac) : re.slice();
        if (p.baseline > 0) { const b = polyBaseline(y, p.baseline); for (let i = 0; i < y.length; i++) y[i] -= b[i]; }
    } else {
        x = s.x; y = s.y;
        if (s.channels && s.channels.length) y = (s.channels[Math.min(p.channel || 0, s.channels.length - 1)] || s.channels[0]).y;
    }
    if (p.ref) { const xs = new Float64Array(x.length); for (let i = 0; i < x.length; i++) xs[i] = x[i] + p.ref; x = xs; }
    doc.px = x; doc.py = y;
    let mx = 0; for (let i = 0; i < y.length; i++) { const v = Math.abs(y[i]); if (v > mx) mx = v; }
    doc.yMaxAbs = mx || 1;
    doc.yDisp = displayMax(doc);
}

/** Tallest line outside the solvent and water windows, so that a huge solvent peak does not flatten the compound. */
function displayMax(doc: SpecDoc): number {
    const s = doc.spec, x = doc.px, y = doc.py;
    if (s.kind !== 'NMR' || s.stick || y.length < 64) return doc.yMaxAbs;
    const is13 = /13C/i.test(s.nucleus || ''); if (!is13 && !/1H/i.test(s.nucleus || '')) return doc.yMaxAbs;
    const sv = solventByName(s.solvent); if (!sv) return doc.yMaxAbs;
    const win: [number, number][] = (is13 ? sv.c : sv.h).map((v) => [v, is13 ? 1.3 : 0.12]);
    if (!is13 && WATER[sv.name] !== undefined) win.push([WATER[sv.name], 0.15]);
    if (!is13) win.push([0, 0.06]);
    let t = 0;
    for (let i = 0; i < x.length; i++) { const v = Math.abs(y[i]); if (v > t && !win.some(([c, w]) => Math.abs(x[i] - c) < w)) t = v; }
    // nothing but solvent: keep the plain scale instead of blowing up the noise
    return t > 30 * estimateNoise(y) ? Math.max(t, doc.yMaxAbs / 200) : doc.yMaxAbs;
}

/** Complex data currently feeding the phase stage (for auto phase). */
export function phaseInput(doc: SpecDoc): { re: Float64Array; im: Float64Array; x: Float64Array } | null {
    const s = doc.spec;
    if (doc.useFid && s.fid && doc.cache.re && doc.cache.im && doc.cache.x) return { re: doc.cache.re, im: doc.cache.im, x: doc.cache.x };
    if (s.kind !== 'NMR') return null;
    const im = s.yi || (doc.cache.hilbert = doc.cache.hilbert || hilbertImag(s.y));
    return { re: s.y, im, x: s.x };
}

// ── peaks / integrals / multiplets ───────────────────────────
/** Local maxima (or minima when down) above threshold, with parabolic interpolation. */
export function pickPeaks(x: Float64Array, y: Float64Array, a: number, b: number, threshold: number, down = false): number[] {
    let i0 = indexOf(x, a), i1 = indexOf(x, b); if (i0 > i1) [i0, i1] = [i1, i0];
    const sg = down ? -1 : 1; const out: number[] = [];
    for (let i = Math.max(1, i0); i <= Math.min(y.length - 2, i1); i++) {
        const v = sg * y[i];
        if (v >= sg * threshold && v > sg * y[i - 1] && v >= sg * y[i + 1]) {
            const ym = sg * y[i - 1], yp = sg * y[i + 1];
            const den = ym - 2 * v + yp;
            const off = den !== 0 ? 0.5 * (ym - yp) / den : 0;
            out.push(x[i] + off * (x[i + 1] - x[i]));
        }
    }
    return out;
}

/** Peaks filtered by topographic prominence (robust for noisy IR/UV/XRD data). */
export function prominentPeaks(x: Float64Array, y: Float64Array, a: number, b: number, minProm: number, minHeight: number, down = false): number[] {
    let i0 = indexOf(x, a), i1 = indexOf(x, b); if (i0 > i1) [i0, i1] = [i1, i0];
    const sg = down ? -1 : 1; const v = (i: number) => sg * y[i];
    const out: number[] = [];
    for (let i = Math.max(1, i0); i <= Math.min(y.length - 2, i1); i++) {
        const c = v(i);
        if (!(c > v(i - 1) && c >= v(i + 1))) continue;
        if (down ? y[i] > minHeight : y[i] < minHeight) continue;
        let lmin = c, j = i - 1; while (j >= i0 && v(j) <= c) { lmin = Math.min(lmin, v(j)); j--; }
        let rmin = c; j = i + 1; while (j <= i1 && v(j) <= c) { rmin = Math.min(rmin, v(j)); j++; }
        if (c - Math.max(lmin, rmin) < minProm) continue;
        const ym = v(i - 1), yp = v(i + 1); const den = ym - 2 * c + yp;
        const off = den !== 0 ? 0.5 * (ym - yp) / den : 0;
        out.push(x[i] + off * (x[i + 1] - x[i]));
    }
    return out;
}

/** Nearest local maximum to x within ±w (x units). */
export function nearestMax(x: Float64Array, y: Float64Array, v: number, w: number, down = false): number | null {
    const c = pickPeaks(x, y, v - w, v + w, down ? Infinity : -Infinity, down);
    if (!c.length) return null;
    // highest within window, tie → closest
    let best = c[0], bv = -Infinity;
    for (const p of c) { const val = (down ? -1 : 1) * y[indexOf(x, p)] - Math.abs(p - v) * 1e-9; if (val > bv) { bv = val; best = p; } }
    return best;
}

export function integrate(x: Float64Array, y: Float64Array, a: number, b: number): number {
    let i0 = indexOf(x, a), i1 = indexOf(x, b); if (i0 > i1) [i0, i1] = [i1, i0];
    let s = 0; for (let i = i0; i <= i1; i++) s += y[i];
    const dx = x.length > 1 ? Math.abs(x[1] - x[0]) : 1;
    return s * dx;
}

export const valueAt = (x: Float64Array, y: Float64Array, v: number) => y[indexOf(x, v)];

/** First-order multiplet analysis of a region. */
export function analyzeMultiplet(x: Float64Array, y: Float64Array, a: number, b: number, sf: number, noise: number): Multiplet {
    const from = Math.max(a, b), to = Math.min(a, b);
    let i0 = indexOf(x, from), i1 = indexOf(x, to); if (i0 > i1) [i0, i1] = [i1, i0];
    let localMax = 0; for (let i = i0; i <= i1; i++) localMax = Math.max(localMax, y[i]);
    const thr = Math.max(localMax * 0.08, noise * 4);
    // prominence rejects noise ripples in valleys and unresolved shoulders
    const peaks = prominentPeaks(x, y, from, to, Math.max(localMax * 0.04, noise * 6), thr).sort((p, q) => q - p);
    const ints = peaks.map((p) => valueAt(x, y, p));
    const n = peaks.length;
    const hz = (k: number, l: number) => Math.abs(peaks[k] - peaks[l]) * sf;
    const sym = n > 1 ? Math.abs(ints[0] - ints[n - 1]) / Math.max(ints[0], ints[n - 1]) < 0.35 : true;
    let mult = 'm', J: number[] = [];
    let center = n ? (peaks[0] + peaks[n - 1]) / 2 : (from + to) / 2;
    const r = (k: number) => ints[k] / Math.max(1e-30, (ints[0] + ints[n - 1]) / 2);
    const sp = (k: number) => hz(k, k + 1);
    const eq = (u: number, v: number) => Math.abs(u - v) <= Math.max(0.6, 0.12 * Math.max(u, v));
    if (n === 1) { mult = 's'; center = peaks[0]; }
    else if (n === 2 && sym) { mult = 'd'; J = [hz(0, 1)]; }
    else if (n === 3 && sym && eq(sp(0), sp(1))) { mult = r(1) > 1.4 ? 't' : 'dd'; J = mult === 't' ? [(sp(0) + sp(1)) / 2] : [sp(0), sp(0)]; }
    else if (n === 4 && sym) {
        if (eq(sp(0), sp(1)) && eq(sp(1), sp(2)) && r(1) > 2) { mult = 'q'; J = [(sp(0) + sp(1) + sp(2)) / 3]; }
        else if (eq(sp(0), sp(2))) { mult = 'dd'; J = [sp(0) + sp(1), sp(0)]; }
    } else if (n === 5 && sym && r(2) > 3) { mult = 'p'; J = [hz(0, 4) / 4]; }
    else if (n === 6 && sym) {
        // dt (d of t) or td
        if (eq(sp(0), sp(1)) && eq(sp(3), sp(4))) { mult = 'dt'; J = [hz(0, 3), sp(0)]; }
        else if (eq(sp(0), sp(2)) && eq(sp(0), sp(4)) && eq(sp(1), sp(3))) { mult = 'td'; J = [sp(0) + sp(1), sp(0)]; }
    } else if (n === 7 && sym && r(3) > 10) { mult = 'hept'; J = [hz(0, 6) / 6]; }
    else if (n === 8 && sym && eq(sp(0), sp(2)) && eq(sp(4), sp(6)) && eq(sp(0), sp(6))) {
        mult = 'ddd'; const j3 = sp(0); const j2 = hz(0, 2); const j1 = hz(0, 4); J = [j1, j2, j3];
    }
    J = J.map((j) => Math.round(j * 10) / 10).sort((p, q) => q - p);
    return { from, to, center, mult, J, peaks };
}

/** Find signal regions (for auto integration / multiplets). */
export function findRegions(x: Float64Array, y: Float64Array, sf: number, sensitivity: number, minAbs = 0): [number, number][] {
    const noise = estimateNoise(y);
    const thr = Math.max(noise * sensitivity, minAbs);
    const dx = Math.abs(x[1] - x[0]) || 1e-6;
    const padPts = Math.max(2, Math.round((4 / sf) / dx));      // ±4 Hz padding
    const gapPts = Math.max(2, Math.round((8 / sf) / dx));       // merge if closer than 8 Hz
    const n = y.length; const on = new Uint8Array(n);
    for (let i = 0; i < n; i++) if (y[i] > thr) for (let k = Math.max(0, i - padPts); k <= Math.min(n - 1, i + padPts); k++) on[k] = 1;
    const regs: [number, number][] = [];
    let s = -1, lastEnd = -1e9;
    for (let i = 0; i <= n; i++) {
        if (i < n && on[i]) { if (s < 0) s = i; }
        else if (s >= 0) {
            if (regs.length && s - lastEnd < gapPts) regs[regs.length - 1][1] = i - 1; else regs.push([s, i - 1]);
            lastEnd = i - 1; s = -1;
        }
    }
    // split at long, low gaps (tails of strong lines keep weak neighbours glued together otherwise)
    const minGap = Math.max(3, Math.round((20 / sf) / dx));
    const split = (a: number, b: number, depth: number): [number, number][] => {
        let mx = 0; for (let i = a; i <= b; i++) if (y[i] > mx) mx = y[i];
        const L = Math.max(thr, 0.01 * mx);
        const cuts: number[] = [];
        let run = -1;
        for (let i = a; i <= b + 1; i++) {
            const low = i <= b && y[i] < L;
            if (low && run < 0) run = i;
            if (!low && run >= 0) { if (run > a && i <= b && i - run >= minGap) { let k = run; for (let j = run; j < i; j++) if (y[j] < y[k]) k = j; cuts.push(k); } run = -1; }
        }
        if (!cuts.length || depth > 4) return [[a, b]];
        const out: [number, number][] = []; let s0 = a;
        for (const c of cuts) { out.push(...split(s0, c, depth + 1)); s0 = c + 1; }
        out.push(...split(s0, b, depth + 1));
        return out;
    };
    const parts: [number, number][] = []; for (const [a, b] of regs) parts.push(...split(a, b, 0));
    regs.length = 0; regs.push(...parts);
    // drop tiny regions
    const areas = regs.map(([a, b]) => { let t = 0; for (let i = a; i <= b; i++) t += y[i]; return t; });
    const maxA = Math.max(0, ...areas);
    return regs.filter((_, k) => areas[k] > maxA * 0.01).map(([a, b]) => [x[a], x[b]]);
}

// ── axis ticks ───────────────────────────────────────────────
export function niceTicks(a: number, b: number, target: number) {
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const span = hi - lo || 1;
    const raw = span / Math.max(2, target);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag;
    const step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * mag;
    const minorStep = step / (step / mag === 2 ? 4 : 5);
    const major: number[] = [], minor: number[] = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) major.push(+v.toFixed(12));
    for (let v = Math.ceil(lo / minorStep) * minorStep; v <= hi + minorStep * 1e-9; v += minorStep) minor.push(+v.toFixed(12));
    const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
    return { major, minor, decimals };
}

/** Seeded RNG (stable simulated spectra). */
export function rng(seed: number) {
    let s = seed >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
