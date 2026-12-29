// SHA-256 without waiting (crypto.subtle only answers later, and a note is changed in one go).
const K: number[] = [], H0: number[] = [];
for (let n = 2; K.length < 64; n++) {
  let prime = true;
  for (let i = 2; i * i <= n; i++) if (n % i === 0) { prime = false; break; }
  if (!prime) continue;
  const frac = (x: number) => ((x - Math.floor(x)) * 0x100000000) | 0;
  if (H0.length < 8) H0.push(frac(Math.sqrt(n)));
  K.push(frac(Math.cbrt(n)));
}
export function sha256Now(text: string): string {
  const src = new TextEncoder().encode(text), len = ((src.length + 72) >> 6) << 6, b = new Uint8Array(len), v = new DataView(b.buffer);
  b.set(src); b[src.length] = 0x80;
  v.setUint32(len - 8, Math.floor(src.length / 0x20000000)); v.setUint32(len - 4, (src.length << 3) >>> 0);
  const h = [...H0], w = new Int32Array(64), r = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let p = 0; p < len; p += 64) {
    for (let i = 0; i < 64; i++) {
      if (i < 16) { w[i] = v.getInt32(p + i * 4); continue; }
      const x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + (r(x, 7) ^ r(x, 18) ^ (x >>> 3)) + w[i - 7] + (r(y, 17) ^ r(y, 19) ^ (y >>> 10))) | 0;
    }
    let [a, c, d, e, f, g, k, l] = h;
    for (let i = 0; i < 64; i++) {
      const t = (l + (r(f, 6) ^ r(f, 11) ^ r(f, 25)) + ((f & g) ^ (~f & k)) + K[i] + w[i]) | 0;
      const u = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & c) ^ (a & d) ^ (c & d))) | 0;
      l = k; k = g; g = f; f = (e + t) | 0; e = d; d = c; c = a; a = (t + u) | 0;
    }
    [a, c, d, e, f, g, k, l].forEach((x, i) => { h[i] = (h[i] + x) | 0; });
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
