// ChemDraw drawings inside Word, PowerPoint and Excel files, new (.docx, .pptx, .xlsx) and old (.doc, .ppt, .xls).
// Read-only, own code, no libraries. New files are ZIP archives; an embedded drawing is an OLE compound file in
// …/embeddings/ whose CONTENTS stream is the CDX file. Old files are compound files themselves. Pictures are searched
// too, because ChemDraw can leave its data inside them (as on the Mac).
import type { ChemDoc } from "./model";
import { parseCdx } from "./cdx";
import { parseCdxml } from "./formats";
import { unzlib } from "../spec/inflate";

export const OFFICE_EXT = ["docx", "docm", "dotx", "pptx", "pptm", "ppsx", "potx", "xlsx", "xlsm", "doc", "ppt", "pps", "xls"];
export interface OfficeDrawing { doc: ChemDoc; /** "Slide 3", "Sheet1"; "" when the file has no such places */ place: string }
export interface OfficeResult { drawings: OfficeDrawing[]; /** ChemDraw data that could not be read */ failed: number }

const MAX = 256 << 20;
const u16 = (b: Uint8Array, p: number) => b[p] | (b[p + 1] << 8);
const u32 = (b: Uint8Array, p: number) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
const isZip = (b: Uint8Array) => b.length > 22 && u32(b, 0) === 0x04034b50;
const isOle = (b: Uint8Array) => b.length >= 512 && u32(b, 0) === 0xe011cfd0 && u32(b, 4) === 0xe11ab1a1;
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function find(b: Uint8Array, what: Uint8Array, from = 0): number {
  for (let i = b.indexOf(what[0], from); i >= 0 && i + what.length <= b.length; i = b.indexOf(what[0], i + 1)) {
    let k = 1;
    while (k < what.length && b[i + k] === what[k]) k++;
    if (k === what.length) return i;
  }
  return -1;
}

/** The same without the browser's help: only the packed part between header and checksum is read. */
export function inflateHere(data: Uint8Array, format: "deflate" | "deflate-raw" | "gzip"): Uint8Array {
  let start = 0;
  if (format === "deflate") start = 2;
  else if (format === "gzip") {
    const flags = data[3];
    start = 10;
    if (flags & 4) start += 2 + u16(data, start);
    for (const bit of [8, 16]) if (flags & bit) { while (start < data.length && data[start]) start++; start++; }
    if (flags & 2) start += 2;
  }
  const r = unzlib(data, start - 2, MAX, false);
  if (!r) throw new Error("the packed data is damaged");
  return r.data;
}

async function inflate(data: Uint8Array, format: "deflate" | "deflate-raw" | "gzip"): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") return inflateHere(data, format); // iOS before 16.4
  const reader = (new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format)) as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX) { void reader.cancel(); throw new Error("too large"); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  n = 0;
  for (const p of parts) { out.set(p, n); n += p.length; }
  return out;
}

// ---------------------------------------------------------------- ZIP
class Zip {
  readonly names: string[] = [];
  private at = new Map<string, { method: number; offset: number; size: number }>();
  constructor(private b: Uint8Array) {
    let end = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) if (u32(b, i) === 0x06054b50) { end = i; break; }
    if (end < 0) throw new Error("the file is damaged");
    let p = u32(b, end + 16);
    for (let k = u16(b, end + 10); k > 0 && p + 46 <= b.length && u32(b, p) === 0x02014b50; k--) {
      const nl = u16(b, p + 28), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl));
      this.names.push(name);
      this.at.set(name, { method: u16(b, p + 10), offset: u32(b, p + 42), size: u32(b, p + 20) });
      p += 46 + nl + u16(b, p + 30) + u16(b, p + 32);
    }
  }
  async read(name: string): Promise<Uint8Array | null> {
    const e = this.at.get(name);
    if (!e) return null;
    const start = e.offset + 30 + u16(this.b, e.offset + 26) + u16(this.b, e.offset + 28), raw = this.b.subarray(start, start + e.size);
    return e.method === 0 ? raw : e.method === 8 ? inflate(raw, "deflate-raw") : null;
  }
  async text(name: string): Promise<string> { const b = await this.read(name); return b ? new TextDecoder().decode(b) : ""; }
}

// ---------------------------------------------------------------- OLE compound file
interface Stream { name: string; data: Uint8Array }
function oleStreams(b: Uint8Array): Stream[] {
  const size = 1 << u16(b, 30), mini = 1 << u16(b, 32), cutoff = u32(b, 56);
  if ((size !== 512 && size !== 4096) || mini !== 64) return [];
  const sector = (n: number) => b.subarray((n + 1) * size, (n + 2) * size);
  const last = Math.ceil(b.length / size);
  const fatAt: number[] = [];
  for (let i = 0; i < 109; i++) fatAt.push(u32(b, 76 + i * 4));
  for (let d = u32(b, 68), left = u32(b, 72); d < last && left > 0; left--) {
    const s = sector(d);
    if (s.length < size) break;
    for (let i = 0; i < size / 4 - 1; i++) fatAt.push(u32(s, i * 4));
    d = u32(s, size - 4);
  }
  const fat: number[] = [];
  for (const n of fatAt) {
    if (n >= last) continue;
    const s = sector(n);
    for (let i = 0; i + 4 <= s.length; i += 4) fat.push(u32(s, i));
  }
  /** follow a chain; a loop or a number outside the file ends it */
  const chain = (start: number, table: number[], piece: (n: number) => Uint8Array, unit: number, want = Infinity) => {
    const parts: Uint8Array[] = [];
    let n = 0;
    for (let s = start, left = table.length; s < table.length && left > 0 && n < want; s = table[s], left--) { const p = piece(s); parts.push(p); n += p.length; if (p.length < unit) break; }
    const out = new Uint8Array(n);
    n = 0;
    for (const p of parts) { out.set(p, n); n += p.length; }
    return out.subarray(0, Math.min(out.length, want));
  };
  const dir = chain(u32(b, 48), fat, sector, size);
  const miniFatRaw = chain(u32(b, 60), fat, sector, size), miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(u32(miniFatRaw, i));
  let miniStream: Uint8Array = new Uint8Array(0);
  const out: Stream[] = [];
  for (let p = 0; p + 128 <= dir.length; p += 128) {
    const type = dir[p + 66], start = u32(dir, p + 116), len = u32(dir, p + 120);
    if (type === 5) miniStream = chain(start, fat, sector, size, len);
    if (type !== 2 || !len) continue;
    let name = "";
    for (let i = 0; i < Math.min(62, u16(dir, p + 64) - 2); i += 2) name += String.fromCharCode(u16(dir, p + i));
    out.push({ name, data: len < cutoff ? chain(start, miniFat, (n) => miniStream.subarray(n * 64, (n + 1) * 64), 64, len) : chain(start, fat, sector, size, len) });
  }
  return out;
}

// ---------------------------------------------------------------- ChemDraw data in anything
const CDX = ascii("VjCD0100"), CDX64 = ascii("VmpDRDAxMDA"), CDXML = ascii("<CDXML"), CDXML_END = ascii("</CDXML>"), STREAM = ascii("stream"), ENDSTREAM = ascii("endstream");

/** ChemDraw data lying open in `b`, as CDX bytes or CDXML text. */
function lying(b: Uint8Array): Array<Uint8Array | string> {
  const out: Array<Uint8Array | string> = [];
  for (let i = find(b, CDX); i >= 0; i = find(b, CDX, i + 8)) out.push(b.subarray(i));
  for (let i = find(b, CDX64); i >= 0; i = find(b, CDX64, i + 8)) {
    let s = "";
    for (let k = i; k < b.length; k++) {
      const c = b[k];
      if (c === 10 || c === 13 || c === 32) continue;
      if (!((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 47 && c <= 57) || c === 43)) break;
      s += String.fromCharCode(c);
    }
    try { out.push(ascii(atob(s.slice(0, s.length - (s.length % 4 === 1 ? 1 : 0))))); } catch { /* not base64 after all */ }
  }
  for (let i = find(b, CDXML); i >= 0; i = find(b, CDXML, i + 6)) {
    const e = find(b, CDXML_END, i);
    if (e > 0) out.push(new TextDecoder().decode(b.subarray(i, e + CDXML_END.length)));
  }
  return out;
}

/** A picture: also looks into packed metafiles and the packed parts of a PDF. */
async function inPicture(b: Uint8Array): Promise<Array<Uint8Array | string>> {
  if (b[0] === 0x1f && b[1] === 0x8b) { try { b = await inflate(b, "gzip"); } catch { return []; } }
  const out = lying(b);
  if (out.length || find(b.subarray(0, 1024), ascii("%PDF")) < 0) return out;
  for (let i = find(b, STREAM); i >= 0;) {
    const start = i + 6 + (b[i + 6] === 13 ? 2 : 1), end = find(b, ENDSTREAM, start);
    if (end < 0) break;
    // the line end before "endstream" is not part of the data
    let e = end;
    if (b[e - 1] === 10) e--;
    if (b[e - 1] === 13) e--;
    for (const stop of new Set([e, end])) { try { out.push(...lying(await inflate(b.subarray(start, stop), "deflate"))); break; } catch { /* another kind of packing */ } }
    i = find(b, STREAM, end + 9);
  }
  return out;
}

async function inOle(b: Uint8Array, depth: number): Promise<Array<Uint8Array | string>> {
  const out: Array<Uint8Array | string> = [];
  const streams = oleStreams(b);
  if (streams.some((s) => s.name === "EncryptedPackage")) throw new Error("the file is protected with a password");
  for (const { name, data } of streams) {
    if (["contents", "\u0001ole10native", "package"].includes(name.toLowerCase())) out.push(...(depth < 3 && (isZip(data) || isOle(data)) ? await inside(data, depth + 1) : lying(data)));
    else if (name === "PowerPoint Document") {
      // embedded objects are records of type 0x1011: a compound file, usually packed behind its length
      for (let p = 0; p + 8 <= data.length;) {
        const ver = u16(data, p), type = u16(data, p + 2), len = u32(data, p + 4);
        if (type === 0x1011) {
          try {
            const obj = ver >> 4 === 1 ? await inflate(data.subarray(p + 12, p + 8 + len), "deflate") : data.subarray(p + 8, p + 8 + len);
            if (isOle(obj) && depth < 3) out.push(...(await inOle(obj, depth + 1)));
          } catch { /* not a drawing */ }
        }
        p += 8 + ((ver & 15) === 15 && type !== 0x1011 ? 0 : len); // containers are entered, other records skipped
      }
    }
  }
  return out;
}

/** An object inside another file: everything in it, without places. */
async function inside(b: Uint8Array, depth: number): Promise<Array<Uint8Array | string>> {
  if (isOle(b)) return inOle(b, depth);
  if (!isZip(b)) return lying(b);
  const z = new Zip(b), out: Array<Uint8Array | string> = [];
  for (const n of z.names.filter((x) => /\/embeddings\//i.test(x))) { const d = await z.read(n).catch(() => null); if (d) out.push(...(await inside(d, depth + 1))); }
  return out;
}

// ---------------------------------------------------------------- where things are in a new Office file
interface Rel { id: string; target: string }
async function rels(z: Zip, part: string): Promise<Rel[]> {
  const dir = part.replace(/[^/]*$/, ""), xml = await z.text(`${dir}_rels/${part.slice(dir.length)}.rels`);
  const out: Rel[] = [];
  for (const [tag] of xml.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)) {
    const id = /\sId="([^"]*)"/.exec(tag)?.[1], to = /\sTarget="([^"]*)"/.exec(tag)?.[1];
    if (!id || !to || /TargetMode="External"/.test(tag)) continue;
    const path: string[] = [];
    for (const s of (to.startsWith("/") ? to.slice(1) : dir + to).split("/")) { if (s === "..") path.pop(); else if (s && s !== ".") path.push(s); }
    out.push({ id, target: path.join("/") });
  }
  return out;
}
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Parts that show objects, in reading order, each with its place. */
async function places(z: Zip): Promise<Array<{ part: string; place: string }>> {
  if (z.names.includes("ppt/presentation.xml")) {
    const xml = await z.text("ppt/presentation.xml"), rs = await rels(z, "ppt/presentation.xml");
    const list = [...xml.matchAll(/<(?:\w+:)?sldId\s[^>]*?\br:id="([^"]+)"/g)].map((m) => rs.find((r) => r.id === m[1])?.target ?? "");
    return list.map((part, i) => ({ part, place: `Slide ${i + 1}` }));
  }
  if (z.names.includes("xl/workbook.xml")) {
    const xml = await z.text("xl/workbook.xml"), rs = await rels(z, "xl/workbook.xml"), out: Array<{ part: string; place: string }> = [];
    for (const [tag] of xml.matchAll(/<(?:\w+:)?sheet\s[^>]*>/g)) {
      const part = rs.find((r) => r.id === /\br:id="([^"]+)"/.exec(tag)?.[1])?.target;
      if (!part) continue;
      const place = unesc(/\sname="([^"]*)"/.exec(tag)?.[1] ?? "");
      out.push({ part, place });
      for (const r of await rels(z, part)) if (/\/drawings\/[^/]*\.xml$/.test(r.target)) out.push({ part: r.target, place });
    }
    return out;
  }
  return z.names.filter((n) => /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/.test(n)).sort((a, b) => Number(b.includes("document")) - Number(a.includes("document"))).map((part) => ({ part, place: "" }));
}

// ---------------------------------------------------------------- all together
/** Every ChemDraw drawing in an Office file, in reading order. */
export async function drawingsInOffice(bytes: Uint8Array): Promise<OfficeResult> {
  const out: OfficeDrawing[] = [];
  let failed = 0;
  const key = (d: ChemDoc) => JSON.stringify([d.atoms.map((a) => a.el), d.bonds.length, d.arrows.length, d.texts.map((t) => t.text)]);
  const seen = new Set<string>();
  /** `picture`: skip what an embedded object has already given */
  const take = (found: Array<Uint8Array | string>, place: string, picture: boolean) => {
    const here = new Set<string>();
    for (const f of found) {
      let doc: ChemDoc;
      try { doc = typeof f === "string" ? parseCdxml(f) : parseCdx(f); } catch { failed++; continue; }
      if (!doc.atoms.length && !doc.arrows.length && !doc.texts.length) continue;
      const k = key(doc);
      if (here.has(k) || (picture && seen.has(k))) continue;
      here.add(k); seen.add(k);
      out.push({ doc, place });
    }
  };
  if (isOle(bytes)) { for (const f of await inOle(bytes, 0)) take([f], "", false); return { drawings: out, failed }; }
  if (!isZip(bytes)) throw new Error("this is not a Word, PowerPoint or Excel file");

  const z = new Zip(bytes), order: Array<{ name: string; place: string }> = [], listed = new Set<string>();
  for (const { part, place } of await places(z)) {
    const xml = await z.text(part), rs = await rels(z, part), here = new Set<string>();
    const add = (t: string | undefined) => { if (t && !here.has(t) && /\/(embeddings|media)\//.test(t)) { here.add(t); listed.add(t); order.push({ name: t, place }); } };
    for (const m of xml.matchAll(/\b[rR]:?(?:id|embed|pict)="([^"]+)"/g)) add(rs.find((r) => r.id === m[1])?.target);
    for (const r of rs) add(r.target);
  }
  for (const name of z.names) if (!listed.has(name) && /\/(embeddings|media)\/[^/]+$/.test(name)) order.push({ name, place: "" });
  // embedded objects first, so that their preview pictures add nothing twice; then back into reading order
  const at: number[] = [];
  for (const picture of [false, true]) for (const [i, { name, place }] of order.entries()) {
    if (/\/media\//.test(name) !== picture) continue;
    const data = await z.read(name).catch(() => null), n = out.length;
    if (!data) continue;
    take(picture ? await inPicture(data) : await inside(data, 0).catch(() => []), place, picture);
    for (let k = n; k < out.length; k++) at.push(i);
  }
  return { drawings: out.map((d, i) => ({ d, i })).sort((a, b) => at[a.i] - at[b.i]).map((x) => x.d), failed };
}
