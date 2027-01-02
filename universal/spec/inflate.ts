// ─────────────────────────────────────────────────────────────
//  Synchronous zlib reader (RFC 1950 / 1951). Unlike
//  DecompressionStream it reports how many bytes a block used, so
//  blocks embedded in a larger file can be read one after another.
// ─────────────────────────────────────────────────────────────

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huff { count: Uint16Array; symbol: Uint16Array; }

function huffman(len: number[]): Huff {
    const count = new Uint16Array(16), symbol = new Uint16Array(len.length), offs = new Uint16Array(16);
    for (const l of len) count[l]++;
    count[0] = 0;
    let left = 1;
    for (let i = 1; i < 16; i++) { left = (left << 1) - count[i]; if (left < 0) throw new Error('bad code'); offs[i] = i > 1 ? offs[i - 1] + count[i - 1] : 0; }
    len.forEach((l, s) => { if (l) symbol[offs[l]++] = s; });
    return { count, symbol };
}

let fixed: [Huff, Huff] | null = null;
function fixedTables(): [Huff, Huff] {
    if (!fixed) {
        const l: number[] = []; for (let i = 0; i < 288; i++) l.push(i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8);
        fixed = [huffman(l), huffman(new Array<number>(30).fill(5))];
    }
    return fixed;
}

/** Inflate the zlib block that starts at `at` (`checked` false: packed data without header and checksum starts at `at` + 2). Returns null when it is not a complete, valid block. */
export function unzlib(src: Uint8Array, at: number, maxOut = 64 << 20, checked = true): { data: Uint8Array; end: number } | null {
    let pos = at + 2, bitBuf = 0, bitCnt = 0;
    let out = new Uint8Array(4096), n = 0;
    const need = (k: number) => {
        if (n + k <= out.length) return;
        if (n + k > maxOut) throw new Error('too large');
        const b = new Uint8Array(Math.max(out.length * 2, n + k)); b.set(out.subarray(0, n)); out = b;
    };
    const bits = (k: number) => {
        while (bitCnt < k) { if (pos >= src.length) throw new Error('eof'); bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
        const v = bitBuf & ((1 << k) - 1); bitBuf >>>= k; bitCnt -= k; return v;
    };
    const decode = (h: Huff) => {
        let code = 0, first = 0, index = 0;
        for (let l = 1; l < 16; l++) {
            code |= bits(1); const c = h.count[l];
            if (code - c < first) return h.symbol[index + (code - first)];
            index += c; first = (first + c) << 1; code <<= 1;
        }
        throw new Error('bad symbol');
    };
    try {
        let final = 0;
        do {
            final = bits(1); const type = bits(2);
            if (type === 0) {
                bitBuf = 0; bitCnt = 0;
                const len = src[pos] | (src[pos + 1] << 8), inv = src[pos + 2] | (src[pos + 3] << 8); pos += 4;
                if ((len ^ inv) !== 0xffff || pos + len > src.length) return null;
                need(len); out.set(src.subarray(pos, pos + len), n); n += len; pos += len;
                continue;
            }
            if (type === 3) return null;
            let lit: Huff, dist: Huff;
            if (type === 1) [lit, dist] = fixedTables();
            else {
                const nl = bits(5) + 257, nd = bits(5) + 1, nc = bits(4) + 4;
                const cl = new Array<number>(19).fill(0); for (let i = 0; i < nc; i++) cl[CL_ORDER[i]] = bits(3);
                const ch = huffman(cl); const lens: number[] = [];
                while (lens.length < nl + nd) {
                    const s = decode(ch);
                    if (s < 16) lens.push(s);
                    else { const v = s === 16 ? lens[lens.length - 1] : 0; if (v === undefined) return null; let r = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); while (r--) lens.push(v); }
                }
                if (lens.length > nl + nd) return null;
                lit = huffman(lens.slice(0, nl)); dist = huffman(lens.slice(nl));
            }
            for (;;) {
                const s = decode(lit);
                if (s < 256) { need(1); out[n++] = s; continue; }
                if (s === 256) break;
                const li = s - 257; if (li > 28) return null;
                const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
                const ds = decode(dist); if (ds > 29) return null;
                const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]); if (d > n) return null;
                need(len); for (let i = 0; i < len; i++, n++) out[n] = out[n - d];
            }
        } while (!final);
    } catch { return null; }
    pos -= bitCnt >> 3;
    if (!checked) return { data: out.slice(0, n), end: pos };
    // Adler-32 rules out chance matches
    let a = 1, b = 0; for (let i = 0; i < n;) { const e = Math.min(n, i + 3800); for (; i < e; i++) { a += out[i]; b += a; } a %= 65521; b %= 65521; }
    if (pos + 4 > src.length) return null;
    const sum = ((src[pos] << 24) | (src[pos + 1] << 16) | (src[pos + 2] << 8) | src[pos + 3]) >>> 0;
    if (sum !== ((b * 65536 + a) >>> 0)) return null;
    return { data: out.slice(0, n), end: pos + 4 };
}
