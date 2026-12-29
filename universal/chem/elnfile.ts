// Open export: the .eln file of The ELN Consortium, a ZIP with an RO-Crate description (specification 1.2).
// Other lab notebooks can import it, and any program can unzip it. No Obsidian code here.
//   https://github.com/TheELNConsortium/TheELNFileFormat
import { sha256 } from "./timestamp";

export interface CrateFile { name: string; data: Uint8Array; type: string; description?: string }
export interface CrateValue { id: string; name: string; value: string | number; unit?: string }
export interface CrateItem {
  /** folder name inside the archive */
  id: string; name: string; html: string; created?: Date; modified?: Date; keywords?: string[]; values: CrateValue[]; files: CrateFile[];
}

// ---------------------------------------------------------------- ZIP
const TABLE = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
export function crc32(d: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = TABLE[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

async function pack(d: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined" || d.length < 200) return null;
  try { return new Uint8Array(await new Response(new Blob([d as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()); } catch { return null; } // an old browser without deflate-raw
}

export async function writeZip(files: Array<{ path: string; data: Uint8Array }>, when = new Date()): Promise<Uint8Array> {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], central: Uint8Array[] = [];
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1), day = (Math.max(0, when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  let at = 0;
  const push = (l: Uint8Array[], x: Uint8Array) => { l.push(x); return x.length; };
  for (const f of files) {
    const name = enc.encode(f.path), z = await pack(f.data), small = z && z.length < f.data.length ? z : null, body = small ?? f.data;
    const common = new DataView(new ArrayBuffer(26)); // from "version needed" to "extra length"
    common.setUint16(0, 20, true); common.setUint16(2, 0x0800, true); common.setUint16(4, small ? 8 : 0, true); common.setUint16(6, time, true); common.setUint16(8, day, true);
    common.setUint32(10, crc32(f.data), true); common.setUint32(14, body.length, true); common.setUint32(18, f.data.length, true); common.setUint16(22, name.length, true);
    const c = new Uint8Array(common.buffer), start = at;
    at += push(parts, Uint8Array.of(0x50, 0x4b, 3, 4)) + push(parts, c) + push(parts, name) + push(parts, body);
    const tail = new DataView(new ArrayBuffer(14)); tail.setUint32(10, start, true);
    central.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), c, new Uint8Array(tail.buffer), name);
  }
  const size = central.reduce((s, x) => s + x.length, 0), end = new DataView(new ArrayBuffer(22));
  if (files.length > 65535 || at + size > 0xffffffff) throw new Error("Too much for one file");
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, size, true); end.setUint32(16, at, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)], out = new Uint8Array(at + size + 22);
  let p = 0; for (const x of all) { out.set(x, p); p += x.length; }
  return out;
}

// ---------------------------------------------------------------- description
/** Local time with its offset, 2026-12-29T01:40:00+01:00. */
export function isoLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0"), o = -d.getTimezoneOffset(), a = Math.abs(o);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${o < 0 ? "-" : "+"}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}
/** A name that is allowed in every file system. */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|#%\u0000-\u001f]/g, "-").replace(/[. ]+$/, "").trim() || "file";

const CRATE = "https://w3id.org/ro/crate/1.2", ELN = "https://purl.archive.org/purl/elnconsortium/eln-spec/1.2+20260923";

export async function writeElnFile(name: string, items: CrateItem[], o: { author?: string; program: string; version: string; url: string; now?: Date }): Promise<Uint8Array> {
  const now = o.now ?? new Date(), root = safeName(name), files: Array<{ path: string; data: Uint8Array }> = [], graph: Array<Record<string, unknown>> = [], top: Array<{ "@id": string }> = [];
  const author = o.author?.trim(), who = author ? { "@id": "#author" } : undefined, folders = new Set<string>();
  for (const it of items) {
    let dir = safeName(it.id); for (let n = 2; folders.has(dir.toLowerCase()); n++) dir = `${safeName(it.id)} (${n})`;
    folders.add(dir.toLowerCase());
    const id = `./${dir}/`, parts: Array<{ "@id": string }> = [], used = new Set<string>(), values: Array<{ "@id": string }> = [];
    for (const f of it.files) {
      const nm = safeName(f.name), dot = nm.lastIndexOf("."), [stem, ext] = dot > 0 ? [nm.slice(0, dot), nm.slice(dot)] : [nm, ""];
      let fn = nm; for (let n = 2; used.has(fn.toLowerCase()); n++) fn = `${stem} (${n})${ext}`;
      used.add(fn.toLowerCase());
      const fid = `./${dir}/${fn}`;
      parts.push({ "@id": fid }); files.push({ path: `${root}/${dir}/${fn}`, data: f.data });
      graph.push({ "@id": fid, "@type": "File", name: fn, ...(f.description ? { description: f.description } : {}), encodingFormat: f.type, contentSize: String(f.data.length), sha256: await sha256(f.data) });
    }
    for (const v of it.values) { const vid = `#${encodeURIComponent(dir)}-${v.id}`; values.push({ "@id": vid }); graph.push({ "@id": vid, "@type": "PropertyValue", propertyID: v.id, name: v.name, value: v.value, ...(v.unit ? { unitText: v.unit } : {}) }); }
    graph.push({
      "@id": id, "@type": "Dataset", name: it.name, identifier: it.id, genre: "experiment", ...(who ? { author: who } : {}), ...(it.created ? { dateCreated: isoLocal(it.created) } : {}), ...(it.modified ? { dateModified: isoLocal(it.modified) } : {}),
      ...(it.keywords?.length ? { keywords: it.keywords.map((k) => k.replace(/,/g, " ")).join(", ") } : {}), text: it.html, encodingFormat: "text/html", ...(values.length ? { variableMeasured: values } : {}), hasPart: parts,
    });
    top.push({ "@id": id }, ...parts);
  }
  const meta = { "@context": "https://w3id.org/ro/crate/1.2/context", "@graph": [
    { "@id": "ro-crate-metadata.json", "@type": "CreativeWork", about: { "@id": "./" }, conformsTo: { "@id": CRATE }, dateCreated: isoLocal(now), sdPublisher: { "@id": o.url }, version: "1.0" },
    { "@id": "./", "@type": "Dataset", conformsTo: [{ "@id": CRATE }, { "@id": ELN }], name, description: `${items.length} experiment${items.length === 1 ? "" : "s"} exported with ${o.program} ${o.version}`, datePublished: isoLocal(now), ...(who ? { author: who } : {}), license: "Not stated. Ask the author before reuse.", hasPart: top },
    { "@id": o.url, "@type": "Organization", name: o.program, url: o.url },
    { "@id": CRATE, "@type": ["CreativeWork", "Profile"], name: "RO-Crate 1.2 Specification" },
    { "@id": ELN, "@type": ["CreativeWork", "Profile"], name: "ELN-File Format 1.2+20260923 Specification" },
    ...(author ? [{ "@id": "#author", "@type": "Person", name: author }] : []), ...graph,
  ] };
  return writeZip([{ path: `${root}/ro-crate-metadata.json`, data: new TextEncoder().encode(JSON.stringify(meta, null, 2)) }, ...files], now);
}
