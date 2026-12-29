// A small PDF writer for the final record: text, tables, pictures and attached files. No library, works offline.
// Text uses the standard PDF fonts; characters they do not have (Greek, arrows, other scripts) are given to `picture` and drawn as a small image.

type Style = "n" | "b" | "i";
export interface Picture { w: number; h: number; data: Uint8Array; kind: "jpeg" | "rgb" }
export interface PdfFile { name: string; data: Uint8Array; type: string; note?: string }
/** Draws one word that the PDF fonts cannot show; `h` is its height in points. */
export type WordPicture = (word: string, bold: boolean) => Picture | null;

const list = (s: string) => s.split(",").flatMap((x) => { const [v, n] = x.split("x"); return new Array<number>(Number(n ?? 1)).fill(Number(v)); });
// glyph widths of Helvetica and Helvetica-Bold for the characters 32 to 126, in 1/1000 of the font size
const W_N = list("278x2,355,556x2,889,667,191,333x2,389,584,278,333,278x2,556x10,278x2,584x3,556,1015,667x2,722x2,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667x2,611,278x3,469,556,333,556x2,500,556x2,278,556x2,222x2,500,222,833,556x4,333,500,278,556,500,722,500x3,334,260,334,584");
const W_B = list("278,333,474,556x2,889,722,238,333x2,389,584,278,333,278x2,556x10,333x2,584x3,611,975,722x4,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667x2,611,333,278,333,584,556,333,556,611,556,611,556,333,611x2,278x2,556,278,889,611x4,389,556,333,611,556,778,556x2,500,389,280,389,584");
// characters of the Windows code page above 127
const WIN: Record<string, [number, number]> = { "€": [128, 556], "‚": [130, 222], "„": [132, 333], "…": [133, 1000], "†": [134, 556], "‡": [135, 556], "‰": [137, 1000], "Š": [138, 667], "Œ": [140, 1000], "Ž": [142, 611], "‘": [145, 222], "’": [146, 222], "“": [147, 333], "”": [148, 333], "•": [149, 350], "–": [150, 556], "—": [151, 1000], "™": [153, 1000], "š": [154, 500], "œ": [156, 944], "ž": [158, 500], "Ÿ": [159, 667] };
const LATIN: Record<string, number> = { "¡": 333, "¢": 556, "£": 556, "¤": 556, "¥": 556, "¦": 260, "§": 556, "¨": 333, "©": 737, "ª": 370, "«": 556, "¬": 584, "®": 737, "¯": 333, "°": 400, "±": 584, "´": 333, "µ": 556, "¶": 537, "·": 278, "¸": 333, "º": 365, "»": 556, "¼": 834, "½": 834, "¾": 834, "¿": 611, "Æ": 1000, "×": 584, "Ø": 778, "ß": 611, "æ": 889, "÷": 584, "ø": 611, "ð": 556, "Ð": 722, "þ": 556, "Þ": 667, "\u00a0": 278 };
const SUB = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎", SUP = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾", PLAIN = "0123456789+–=()";

interface Glyph { font: "N" | "B" | "I"; code: number; w: number; rise: number; size: number }
function glyph(c: string, st: Style): Glyph | null {
  let rise = 0, size = 1;
  if (c === "−") c = "–";
  const lo = SUB.indexOf(c), hi = SUP.indexOf(c);
  if (lo >= 0) { c = PLAIN[lo]; rise = -0.16; size = 0.68; } else if (hi >= 0) { c = PLAIN[hi]; rise = 0.36; size = 0.68; }
  const font = st === "b" ? "B" : st === "i" ? "I" : "N", n = c.charCodeAt(0);
  if (n >= 32 && n < 127) return { font, code: n, w: (st === "b" ? W_B : W_N)[n - 32] * size, rise, size };
  const w = WIN[c];
  if (w) return { font, code: w[0], w: w[1] * size, rise, size };
  if (n >= 160 && n < 256) { const base = c.normalize("NFD").charCodeAt(0); return { font, code: n, w: (LATIN[c] ?? (base < 127 ? (st === "b" ? W_B : W_N)[base - 32] : 556)) * size, rise, size }; }
  return null;
}

const PW = 595.28, PH = 841.89, M = 48;
const num = (v: number) => String(+v.toFixed(2));
const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
/** PDF text string for names and titles, any language. */
const text16 = (s: string) => "<FEFF" + Array.from({ length: s.length }, (_, i) => s.charCodeAt(i).toString(16).padStart(4, "0")).join("").toUpperCase() + ">";

async function deflate(d: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") return null;
  const s = new Blob([d as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

interface Tok { word: string; w: number; pic?: number; gs?: Glyph[] }

export class PdfDoc {
  private pages: string[][] = [];
  private pics: Picture[] = [];
  private words = new Map<string, number | null>();
  private y = 0;
  readonly width = PW - 2 * M;
  constructor(private picture: WordPicture = () => null) { this.page(); }

  private page() { this.pages.push([]); this.y = PH - M; }
  private put(s: string) { this.pages[this.pages.length - 1].push(s); }
  /** Start a new page when less than `h` is left. */
  need(h: number) { if (this.y - h < M + 14) this.page(); }
  space(h: number) { this.y -= h; }

  private tokens(s: string, st: Style): Tok[] {
    return s.replace(/(\d) (?=°C|%|mmol|mg|g|mL|µL|h|min|equiv)/g, "$1\u00a0").split(/([ \t]+)/)
      // Chinese and Japanese have no spaces: a line may break after every character
      .flatMap((x) => (/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(x) ? x.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]|[^\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]+/g) ?? [x] : [x])).filter(Boolean).map((word): Tok => {
      if (/^[ \t]/.test(word)) return { word: " ", w: 278, gs: [glyph(" ", st)!] };
      const gs: Glyph[] = [];
      for (const c of word) {
        const g = glyph(c, st);
        if (g) { gs.push(g); continue; }
        const k = st + word;
        if (!this.words.has(k)) { const p = this.picture(word, st === "b"); this.words.set(k, p ? this.pics.push(p) - 1 : null); }
        const i = this.words.get(k);
        if (i === null || i === undefined) return { word, gs: Array.from(word, (x) => glyph(x, st) ?? glyph("?", st)!), w: Array.from(word).reduce((a, x) => a + (glyph(x, st) ?? glyph("?", st)!).w, 0) };
        return { word, pic: i, w: (this.pics[i].w / this.pics[i].h) * 1250 };
      }
      return { word, gs, w: gs.reduce((a, g) => a + g.w, 0) };
    });
  }

  private wrap(s: string, st: Style, size: number, width: number): Tok[][] {
    const out: Tok[][] = [], max = (width / size) * 1000;
    for (const para of s.replace(/\r/g, "").split("\n")) {
      let line: Tok[] = [], w = 0;
      for (let t of this.tokens(para, st)) {
        if (w + t.w > max && t.word !== " " && line.length) { out.push(line); line = []; w = 0; }
        // a word longer than the line (SMILES, a checksum) is cut
        while (t.gs && t.w > max) {
          let k = 0, part = 0;
          while (k < t.gs.length - 1 && part + t.gs[k].w <= max) part += t.gs[k++].w;
          k = Math.max(1, k);
          out.push([{ word: "", gs: t.gs.slice(0, k), w: part }]);
          t = { word: "…", gs: t.gs.slice(k), w: t.gs.slice(k).reduce((a, g) => a + g.w, 0) };
        }
        if (t.word === " " && !line.length) continue;
        line.push(t); w += t.w;
      }
      out.push(line);
    }
    return out;
  }

  private line(toks: Tok[], x: number, y: number, size: number, grey = 0) {
    let run = "", key = "", at = x, start = x;
    const flush = () => { if (run) this.put(`BT ${grey} g ${key} ${num(start)} ${num(y + rise)} Td <${run}> Tj ET`); run = ""; };
    let rise = 0;
    for (const t of toks) {
      if (t.pic !== undefined) { flush(); key = ""; const h = size * 1.25; this.put(`q ${num((t.w / 1000) * size)} 0 0 ${num(h)} ${num(at)} ${num(y - size * 0.3)} cm /P${t.pic} Do Q`); at += (t.w / 1000) * size; continue; }
      for (const g of t.gs ?? []) {
        const k = `/${g.font} ${num(size * g.size)} Tf`;
        if (k !== key || g.rise * size !== rise) { flush(); key = k; rise = g.rise * size; start = at; }
        run += g.code.toString(16).padStart(2, "0");
        at += (g.w / 1000) * size;
      }
    }
    flush();
  }

  text(s: string, o: { size?: number; style?: Style; indent?: number; grey?: number; after?: number } = {}) {
    const size = o.size ?? 9.5, lead = size * 1.38, x = M + (o.indent ?? 0);
    for (const l of this.wrap(s, o.style ?? "n", size, this.width - (o.indent ?? 0))) { this.need(lead); this.y -= lead; this.line(l, x, this.y + size * 0.3, size, o.grey ?? 0); }
    this.y -= o.after ?? 3;
  }
  heading(s: string, level = 2) {
    const size = level <= 1 ? 16 : level === 2 ? 12 : 10.5;
    this.y -= level <= 1 ? 0 : 7; this.need(size * 4);
    this.text(s, { size, style: "b", after: 2 });
    if (level === 2) { this.put(`0.75 G 0.6 w ${M} ${num(this.y)} m ${num(PW - M)} ${num(this.y)} l S`); this.y -= 4; }
  }
  /** `widths` are shares of the page width. */
  table(head: string[], rows: string[][], widths: number[], size = 8) {
    const sum = widths.reduce((a, b) => a + b, 0), W = widths.map((w) => (w / sum) * this.width), lead = size * 1.32;
    const row = (cells: string[], st: Style) => {
      const cols = cells.map((c, i) => this.wrap(c ?? "", st, size, W[i] - 6));
      let from = 0; const n = Math.max(1, ...cols.map((c) => c.length));
      while (from < n) {
        this.need(lead + 5);
        const fit = Math.max(1, Math.min(n - from, Math.floor((this.y - M - 19) / lead)));
        let x = M;
        cols.forEach((c, i) => { for (let k = 0; k < fit; k++) if (c[from + k]) this.line(c[from + k], x + 3, this.y - lead * (k + 1) + size * 0.25, size); x += W[i]; });
        this.y -= lead * fit + 5; from += fit;
        this.put(`0.85 G 0.4 w ${M} ${num(this.y + 1.5)} m ${num(PW - M)} ${num(this.y + 1.5)} l S`);
      }
    };
    row(head, "b"); for (const r of rows) row(r, "n");
    this.y -= 4;
  }
  image(p: Picture, maxW = this.width, maxH = 300, center = false) {
    const k = Math.min(maxW / p.w, maxH / p.h, 1), w = p.w * k, h = p.h * k;
    this.need(h + 4);
    this.y -= h;
    this.put(`q ${num(w)} 0 0 ${num(h)} ${num(center ? (PW - w) / 2 : M)} ${num(this.y)} cm /P${this.pics.push(p) - 1} Do Q`);
    this.y -= 6;
  }
  /** Lines to sign on. */
  sign(labels: string[]) {
    this.need(70); this.y -= 44;
    const w = (this.width - 24 * (labels.length - 1)) / labels.length;
    labels.forEach((l, i) => { const x = M + i * (w + 24); this.put(`0 G 0.6 w ${num(x)} ${num(this.y)} m ${num(x + w)} ${num(this.y)} l S`); this.line(this.wrap(l, "n", 7.5, w)[0] ?? [], x, this.y - 10, 7.5, 0.35); });
    this.y -= 18;
  }

  async bytes(o: { title: string; author?: string; footer: string; files?: PdfFile[]; date?: Date }): Promise<Uint8Array> {
    const parts: Uint8Array[] = [], at: number[] = [];
    let len = 0;
    const add = (b: Uint8Array | string) => { const u = typeof b === "string" ? enc(b) : b; parts.push(u); len += u.length; };
    add("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n");
    const nP = this.pages.length, nI = this.pics.length, files = [...(o.files ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    // 1 catalog, 2 pages, 3-5 fonts, 6 unused, 7 info, then pictures, page + content pairs, file + description pairs
    const I0 = 8, P0 = I0 + nI, F0 = P0 + 2 * nP, total = F0 + 2 * files.length;
    const obj = (n: number, body: string) => { at[n] = len; add(`${n} 0 obj\n${body}\nendobj\n`); };
    const stream = async (n: number, dict: string, data: Uint8Array, packed = false) => {
      const z = packed ? null : await deflate(data), d = z && z.length < data.length ? z : data;
      at[n] = len; add(`${n} 0 obj\n<< ${dict}${d === z ? " /Filter /FlateDecode" : ""} /Length ${d.length} >>\nstream\n`); add(d); add("\nendstream\nendobj\n");
    };
    const when = o.date ?? new Date(), p2 = (v: number) => String(v).padStart(2, "0"), off = -when.getTimezoneOffset();
    const stamp = `(D:${when.getFullYear()}${p2(when.getMonth() + 1)}${p2(when.getDate())}${p2(when.getHours())}${p2(when.getMinutes())}${p2(when.getSeconds())}${off < 0 ? "-" : "+"}${p2(Math.floor(Math.abs(off) / 60))}'${p2(Math.abs(off) % 60)}')`;
    const names = files.map((f, i) => ({ k: text16(f.name), i }));
    obj(1, `<< /Type /Catalog /Pages 2 0 R${files.length ? ` /PageMode /UseAttachments /Names << /EmbeddedFiles << /Names [${names.map((n) => `${n.k} ${F0 + 2 * n.i + 1} 0 R`).join(" ")}] >> >> /AF [${names.map((n) => `${F0 + 2 * n.i + 1} 0 R`).join(" ")}]` : ""} >>`);
    obj(2, `<< /Type /Pages /Count ${nP} /Kids [${this.pages.map((_, i) => `${P0 + 2 * i} 0 R`).join(" ")}] >>`);
    for (const [n, f] of [[3, "Helvetica"], [4, "Helvetica-Bold"], [5, "Helvetica-Oblique"]] as const) obj(n, `<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
    obj(6, "null");
    obj(7, `<< /Title ${text16(o.title)}${o.author ? ` /Author ${text16(o.author)}` : ""} /Creator ${text16("ChemEdit")} /CreationDate ${stamp} >>`);
    for (let i = 0; i < nI; i++) { const p = this.pics[i]; await stream(I0 + i, `/Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8${p.kind === "jpeg" ? " /Filter /DCTDecode" : ""}`, p.data, p.kind === "jpeg"); }
    const res = `/Resources << /Font << /N 3 0 R /B 4 0 R /I 5 0 R >> /XObject << ${this.pics.map((_, i) => `/P${i} ${I0 + i} 0 R`).join(" ")} >> >>`;
    for (let i = 0; i < nP; i++) {
      this.pages[i].push(`0.75 G 0.4 w ${M} ${M - 4} m ${num(PW - M)} ${M - 4} l S`);
      const own = this.pages; const keep = own[own.length - 1]; own[own.length - 1] = own[i];
      this.line(this.wrap(o.footer, "n", 7, this.width - 60)[0] ?? [], M, M - 14, 7, 0.35);
      this.line(this.wrap(`Page ${i + 1} of ${nP}`, "n", 7, 60)[0], PW - M - 46, M - 14, 7, 0.35);
      own[own.length - 1] = keep;
      obj(P0 + 2 * i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] ${res} /Contents ${P0 + 2 * i + 1} 0 R >>`);
      await stream(P0 + 2 * i + 1, "", enc(this.pages[i].join("\n")));
    }
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      await stream(F0 + 2 * i, `/Type /EmbeddedFile /Subtype /${f.type.replace(/[^\w.+-]/g, (c) => "#" + c.charCodeAt(0).toString(16).padStart(2, "0"))} /Params << /Size ${f.data.length} >>`, f.data);
      obj(F0 + 2 * i + 1, `<< /Type /Filespec /F (${f.name.replace(/[^\x20-\x7e]/g, "_").replace(/[\\()]/g, "\\$&")}) /UF ${text16(f.name)} /EF << /F ${F0 + 2 * i} 0 R >> /AFRelationship /Source${f.note ? ` /Desc ${text16(f.note)}` : ""} >>`);
    }
    const x = len;
    add(`xref\n0 ${total}\n0000000000 65535 f \n${Array.from({ length: total - 1 }, (_, i) => `${String(at[i + 1]).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${total} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${x}\n%%EOF\n`);
    const out = new Uint8Array(len);
    let k = 0; for (const u of parts) { out.set(u, k); k += u.length; }
    return out;
  }
}
