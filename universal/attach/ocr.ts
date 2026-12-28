// Reads an experiment code ("RS253") from a photo, on the device and without any library. It is not general text
// recognition: it looks for the known letters of the code followed by digits, printed or hand-written in separate
// characters. Pure functions, no DOM. The small neural network was trained on NIST hand-written characters (EMNIST),
// on printed fonts and on drawn "1" and "7" as written in Europe.
import { OCR_WEIGHTS } from "./ocrweights";

export interface Pixels { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
export interface CodeHit {
  number: number;
  /** digits as read, with leading zeros */
  digits: string;
  /** 0..1 */
  score: number;
}

const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ", CLASSES = 37;
/** Characters that look the same in handwriting; the place in the code decides between them. */
const ALIKE: Record<string, string> = { S: "5", "5": "S", O: "0QD", "0": "OQD", I: "1L", "1": "IL", Z: "2", "2": "Z", B: "8", "8": "B", G: "6", "6": "G", "7": "T", "9": "G", "4": "Y", L: "1", Q: "0O", D: "0O", T: "7", Y: "4" };

// ------------------------------------------------------------------ network

/** numbers that the last layer looks at: 72 channels of 3×3 */
const LAST = 72 * 9;

interface Net { conv: Array<{ w: Float32Array; b: Float32Array; i: number; o: number }>; fw: Float32Array; fb: Float32Array }
let net: Net | null = null;
function load(): Net {
  if (net) return net;
  const raw = Uint8Array.from(atob(OCR_WEIGHTS), (c) => c.charCodeAt(0));
  let at = 0;
  const floats = (n: number) => { const f = new Float32Array(raw.slice(at, at + 4 * n).buffer); at += 4 * n; return f; };
  // whole numbers from -127 to 127 with one scale per output channel
  const layer = (o: number, per: number) => { const s = floats(o), w = new Float32Array(o * per); for (let c = 0; c < o; c++) for (let k = 0; k < per; k++) w[c * per + k] = ((raw[at++] << 24) >> 24) * s[c]; return w; };
  const conv = ([[1, 24], [24, 48], [48, 72]] as const).map(([i, o]) => ({ w: layer(o, i * 9), b: floats(o), i, o }));
  return (net = { conv, fw: layer(CLASSES, LAST), fb: floats(CLASSES) });
}

/** Raw scores for one 28×28 image (0..255, bright = ink). */
export function logits(img: ArrayLike<number>): Float32Array {
  const n = load();
  let x = new Float32Array(784), s = 28;
  for (let i = 0; i < 784; i++) x[i] = img[i] / 255;
  for (const { w, b, i: ci, o: co } of n.conv) {
    // a border of zeros around each channel, so that the inner loop needs no checks
    const half = s >> 1, S = s + 2, pad = new Float32Array(ci * S * S), y = new Float32Array(co * half * half), t = new Float32Array(s * s);
    for (let c = 0; c < ci; c++) for (let r = 0; r < s; r++) pad.set(x.subarray((c * s + r) * s, (c * s + r + 1) * s), c * S * S + (r + 1) * S + 1);
    for (let o = 0; o < co; o++) {
      t.fill(b[o]);
      for (let c = 0; c < ci; c++) {
        const k = (o * ci + c) * 9, k0 = w[k], k1 = w[k + 1], k2 = w[k + 2], k3 = w[k + 3], k4 = w[k + 4], k5 = w[k + 5], k6 = w[k + 6], k7 = w[k + 7], k8 = w[k + 8];
        for (let r = 0; r < s; r++) {
          let p = c * S * S + r * S, q = p + S, u = q + S;
          for (let e = r * s, end = e + s; e < end; e++, p++, q++, u++)
            t[e] += k0 * pad[p] + k1 * pad[p + 1] + k2 * pad[p + 2] + k3 * pad[q] + k4 * pad[q + 1] + k5 * pad[q + 2] + k6 * pad[u] + k7 * pad[u + 1] + k8 * pad[u + 2];
        }
      }
      for (let r = 0; r < half; r++) for (let q = 0; q < half; q++) { const p = 2 * r * s + 2 * q; y[(o * half + r) * half + q] = Math.max(0, t[p], t[p + 1], t[p + s], t[p + s + 1]); }
    }
    x = y; s = half;
  }
  const out = Float32Array.from(n.fb);
  for (let o = 0; o < CLASSES; o++) for (let i = 0; i < LAST; i++) out[o] += n.fw[o * LAST + i] * x[i];
  return out;
}

// ------------------------------------------------------------------ ink

interface Glyph { x0: number; y0: number; x1: number; y1: number; ids: number[]; p?: Float32Array; p2?: Float32Array; parts?: Glyph[][] }
interface Page { w: number; h: number; label: Int32Array; glyphs: Glyph[] }
const wd = (g: Glyph) => g.x1 - g.x0, ht = (g: Glyph) => g.y1 - g.y0;

function gray(img: Pixels): { w: number; h: number; d: Float32Array } {
  const d = new Float32Array(img.width * img.height);
  for (let i = 0, k = 0; i < d.length; i++, k += 4) d[i] = 0.3 * img.data[k] + 0.59 * img.data[k + 1] + 0.11 * img.data[k + 2];
  return { w: img.width, h: img.height, d };
}
function turn(g: { w: number; h: number; d: Float32Array }): typeof g {
  const o = { w: g.h, h: g.w, d: new Float32Array(g.d.length) };
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) o.d[x * o.w + (g.h - 1 - y)] = g.d[y * g.w + x];
  return o;
}
/** Turned by a small angle (radians); the corners that come in are filled with the nearest edge. */
function tilt(g: { w: number; h: number; d: Float32Array }, a: number): typeof g {
  const o = { w: g.w, h: g.h, d: new Float32Array(g.d.length) }, c = Math.cos(a), s = Math.sin(a), cx = g.w / 2, cy = g.h / 2;
  for (let y = 0, i = 0; y < g.h; y++) for (let x = 0; x < g.w; x++, i++) {
    const X = Math.min(g.w - 1.001, Math.max(0, cx + (x - cx) * c - (y - cy) * s)), Y = Math.min(g.h - 1.001, Math.max(0, cy + (x - cx) * s + (y - cy) * c));
    const l = X | 0, t = Y | 0, u = X - l, v = Y - t, k = t * g.w + l;
    o.d[i] = (g.d[k] * (1 - u) + g.d[k + 1] * u) * (1 - v) + (g.d[k + g.w] * (1 - u) + g.d[k + g.w + 1] * u) * v;
  }
  return o;
}

/** Separate dark marks on their brighter surroundings (or bright on dark), with a threshold that follows the light. */
function marks(g: { w: number; h: number; d: Float32Array }, keep: number, light: boolean): Page {
  const { w, h, d } = g, sum = new Float64Array((w + 1) * (h + 1)), r = Math.round(Math.max(w, h) / 28);
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += d[y * w + x]; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + row; } }
  const label = new Int32Array(w * h);
  for (let y = 0; y < h; y++) {
    const a = Math.max(0, y - r) * (w + 1), b = Math.min(h, y + r + 1) * (w + 1), rows = (b - a) / (w + 1);
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - r), q = Math.min(w, x + r + 1), mean = (sum[b + q] - sum[a + q] - sum[b + l] + sum[a + l]) / (rows * (q - l)), v = d[y * w + x];
      if (light ? 255 - v < (255 - mean) * keep - 3 : v < mean * keep - 3) label[y * w + x] = -1;
    }
  }
  const glyphs: Glyph[] = [], stack: number[] = [], lo = Math.max(9, h * 0.012), hi = h * 0.6;
  let id = 0;
  for (let i = 0; i < label.length; i++) {
    if (label[i] !== -1) continue;
    id++;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, n = 0;
    stack.push(i); label[i] = id;
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p / w) | 0;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X >= 0 && Y >= 0 && X < w && Y < h && label[Y * w + X] === -1) { label[Y * w + X] = id; stack.push(Y * w + X); }
      }
    }
    if (n >= 12 && Math.max(x1 - x0, y1 - y0) + 1 >= lo * 0.4 && y1 - y0 < hi && x1 - x0 < w * 0.7) glyphs.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, ids: [id] });
  }
  // loose strokes (the bar of a 5) join the character they sit at
  const big = glyphs.filter((c) => ht(c) >= lo).sort((a, b) => ht(b) - ht(a)).slice(0, 700);
  for (const s of glyphs) {
    const cx = (s.x0 + s.x1) / 2;
    const c = big.find((b) => b !== s && ht(s) < ht(b) * 0.45 && wd(s) < ht(b) && cx > b.x0 - 0.1 * ht(b) && cx < b.x1 + 0.35 * ht(b) && s.y0 < b.y1 && s.y1 > b.y0 - 0.2 * ht(b) && (s.x0 < b.x1 + 0.08 * ht(b)));
    if (c) { c.ids.push(...s.ids); c.x0 = Math.min(c.x0, s.x0); c.y0 = Math.min(c.y0, s.y0); c.x1 = Math.max(c.x1, s.x1); c.y1 = Math.max(c.y1, s.y1); }
  }
  return { w, h, label, glyphs: big };
}

/** One character as 28×28: longer side 20, centred, as in the training pictures. */
function small(page: Page, g: Glyph, lean = 0): Float32Array {
  const ids = new Set(g.ids), W = wd(g), H = ht(g), k = 20 / Math.max(W, H), nw = Math.max(1, Math.round(W * k)), nh = Math.max(1, Math.round(H * k));
  const out = new Float32Array(784), ox = (28 - nw) >> 1, oy = (28 - nh) >> 1;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const a = g.y0 + (y * H) / nh, b = g.y0 + ((y + 1) * H) / nh, off = lean * (y + 0.5 - nh / 2) * (H / nh), l = Math.max(0, g.x0 + (x * W) / nw + off), r = Math.min(page.w, g.x0 + ((x + 1) * W) / nw + off);
    let ink = 0, all = 0;
    for (let Y = Math.floor(a); Y < b; Y++) for (let X = Math.floor(l); X < r; X++) {
      const share = (Math.min(b, Y + 1) - Math.max(a, Y)) * (Math.min(r, X + 1) - Math.max(l, X));
      all += share; if (ids.has(page.label[Y * page.w + X])) ink += share;
    }
    out[(y + oy) * 28 + x + ox] = all ? (255 * ink) / all : 0;
  }
  return out;
}

function softmax(z: Float32Array): Float32Array {
  const m = Math.max(...z);
  let s = 0;
  for (let i = 0; i < z.length; i++) s += z[i] = Math.exp(z[i] - m);
  for (let i = 0; i < z.length; i++) z[i] /= s;
  return z;
}

/** Probability of each character, counting its look-alikes. */
function probs(page: Page, g: Glyph, twice = false): Float32Array {
  const kept = twice ? g.p2 : g.p;
  if (kept) return kept;
  const z = softmax(logits(small(page, g)));
  // unsure: look again with the character leaning a little to both sides
  if (twice && Math.max(...z) < 0.97 && z[36] < 0.8) for (const lean of [-0.2, 0.2]) { const q = softmax(logits(small(page, g, lean))); for (let i = 0; i < CLASSES; i++) z[i] += q[i]; }
  let s = 0;
  for (let i = 0; i < CLASSES; i++) s += z[i];
  const p = new Float32Array(36);
  for (let i = 0; i < 36; i++) { p[i] = z[i] / s; for (const c of ALIKE[CHARS[i]] ?? "") p[i] += z[CHARS.indexOf(c)] / s; }
  return twice ? (g.p2 = p) : (g.p = p);
}

/** Cut touching characters where there is least ink. */
function cuts(page: Page, g: Glyph): Glyph[][] {
  if (g.parts) return g.parts;
  g.parts = [];
  const W = wd(g), H = ht(g), ids = new Set(g.ids);
  if (W < H * 0.85 || W > H * 4) return g.parts;
  const col = new Float32Array(W);
  for (let x = 0; x < W; x++) for (let y = g.y0; y < g.y1; y++) if (ids.has(page.label[y * page.w + g.x0 + x])) col[x]++;
  const n0 = W / (H * 0.65);
  for (const n of new Set([Math.floor(n0), Math.ceil(n0)])) {
    if (n < 2) continue;
    const at = [0];
    for (let i = 1; i < n; i++) {
      const mid = (i * W) / n, span = (0.28 * W) / n;
      let best = Math.round(mid), low = Infinity;
      for (let x = Math.max(at[i - 1] + 2, Math.ceil(mid - span)); x <= mid + span && x < W - 1; x++) { const v = col[x] + 0.15 * H * Math.abs(x - mid) / span; if (v < low) { low = v; best = x; } }
      at.push(best);
    }
    at.push(W);
    const out: Glyph[] = [];
    for (let i = 0; i < n; i++) {
      let y0 = g.y1, y1 = g.y0;
      for (let x = g.x0 + at[i]; x < g.x0 + at[i + 1]; x++) for (let y = g.y0; y < g.y1; y++) if (ids.has(page.label[y * page.w + x])) { if (y < y0) y0 = y; if (y + 1 > y1) y1 = y + 1; }
      if (y1 > y0) out.push({ x0: g.x0 + at[i], x1: g.x0 + at[i + 1], y0, y1, ids: g.ids, parts: [] });
    }
    if (out.length === n) g.parts.push(out);
  }
  return g.parts;
}

// ------------------------------------------------------------------ code

/** A cut character is a guess: it must read clearly better than the whole one. */
const CUT = Math.log(0.4);

function find(page: Page, prefix: string, maxDigits: number): CodeHit[] {
  const hits: CodeHit[] = [], letters = Array.from(prefix, (c) => CHARS.indexOf(c));
  const sorted = [...page.glyphs].sort((a, b) => a.x0 - b.x0);
  const after = (g: Glyph, H: number, wide: number) => {
    const cy = (g.y0 + g.y1) / 2;
    const near = sorted.filter((c) => c !== g && c.x0 > g.x0 + 0.25 * wd(g) && c.x0 - g.x1 < wide * H && c.x0 - g.x1 > -0.4 * H && ht(c) > 0.5 * H && ht(c) < (wide > 1 ? 1.9 : 1.45) * H && Math.abs((c.y0 + c.y1) / 2 - cy) < 0.55 * H + 0.3 * Math.max(0, c.x0 - g.x1));
    // the next one, or another mark in the same place; never jump over a character
    return near.filter((c) => c === near[0] || c.x0 < (near[0].x0 + near[0].x1) / 2).slice(0, 2);
  };
  const walk = (glyphs: Glyph[], used: Glyph[], logp: number, digits: string, H: number) => {
    // glyphs: what was just read (one character, or the pieces of a touching group)
    for (const g of glyphs) {
      const n = used.length, p = probs(page, g, n >= letters.length);
      if (n < letters.length) { const q = p[letters[n]]; if (q < 0.12) return; logp += Math.log(Math.min(1, q)); }
      else {
        let best = 0;
        for (let d = 1; d < 10; d++) if (p[d] > p[best]) best = d;
        if (p[best] < 0.4 || digits.length >= maxDigits) return;
        // also follow the second best digit when it is close
        for (let d = 0; d < 10; d++) if (d !== best && p[d] > 0.2 && glyphs.length === 1) step([...used, g], logp + Math.log(Math.min(1, p[d])), digits + d, (H * n + ht(g)) / (n + 1), g);
        logp += Math.log(Math.min(1, p[best])); digits += best;
      }
      used = [...used, g];
      H = (H * n + ht(g)) / (n + 1);
    }
    step(used, logp, digits, H, glyphs[glyphs.length - 1]);
  };
  const step = (used: Glyph[], logp: number, digits: string, H: number, last: Glyph) => {
    const next = after(last, H, used.length === letters.length ? 1.9 : 0.8);
    // one digit alone, or a further mark right behind the last digit: less sure
    if (digits.length) hits.push({ number: parseInt(digits), digits, score: Math.exp(logp / used.length) * (digits.length > 1 ? 1 : 0.6) * (next.length ? 0.75 : 1) });
    for (const c of next) {
      walk([c], used, logp, digits, H);
      for (const cut of cuts(page, c)) walk(cut, used, logp + CUT, digits, H);
    }
  };
  // a code needs enough characters in a row: most marks on a bench have no such neighbours, which saves the slow part
  const row = new Map<Glyph, number>();
  const length = (g: Glyph): number => {
    let n = row.get(g);
    if (n === undefined) {
      const own = Math.max(1, Math.ceil(wd(g) / (0.65 * ht(g))));
      row.set(g, own); // while counting, against going round in circles
      n = own + Math.max(0, ...after(g, ht(g), 1.9).map(length));
      row.set(g, n);
    }
    return n;
  };
  for (const g of sorted) {
    if (ht(g) < 9 || length(g) <= letters.length) continue;
    walk([g], [], 0, "", ht(g));
    for (const cut of cuts(page, g)) walk(cut, [], CUT, "", ht(g));
  }
  return hits;
}

/** The longest reading wins over its own beginning ("RS253" over "RS25"); readings of the same number keep the best score. */
function rank(hits: CodeHit[]): CodeHit[] {
  const by = new Map<number, CodeHit>();
  for (const h of hits) { const o = by.get(h.number); if (!o || h.score > o.score) by.set(h.number, h); }
  const all = [...by.values()];
  return all.filter((h) => !all.some((o) => o.digits.length > h.digits.length && o.digits.startsWith(h.digits) && o.score > 0.82 * h.score)).sort((a, b) => b.score - a.score).slice(0, 4);
}

type Look = readonly [keep: number, light: boolean, tilt: number];
const UPRIGHT: Look[] = [[0.8, false, 0], [0.8, false, 0.24], [0.8, false, -0.24], [0.9, false, 0], [0.8, true, 0]];
/** Phones store photos upright, so a sideways paper is rare: fewer tries. */
const SIDEWAYS: Look[] = [[0.8, false, 0], [0.9, false, 0]];

/** Codes with this prefix in a picture, best first. About 1200 to 1600 px on the longer side works best. */
export async function readCodes(img: Pixels, prefix: string, maxDigits = 5, breathe?: () => Promise<void>): Promise<CodeHit[]> {
  const pre = prefix.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!pre) return [];
  let g = gray(img), best: CodeHit[] = [];
  const good = () => best.length > 0 && best[0].score > 0.75;
  for (let t = 0; t < 4; t++) {
    if (t) g = turn(g);
    // straight first, then for paper that lies at a slant
    for (const [keep, light, a] of t ? SIDEWAYS : UPRIGHT) {
      if (breathe) await breathe(); // let the screen draw between the steps
      best = rank([...best, ...find(marks(a ? tilt(g, a) : g, keep, light), pre, maxDigits)]);
      if (good()) return best;
    }
  }
  return best.filter((h) => h.score > 0.35);
}
