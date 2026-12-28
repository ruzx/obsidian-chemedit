// ─────────────────────────────────────────────────────────────
//  Mestrelab .mnova documents (closed format – best effort) and
//  NMReDATA (open SDF-based format that Mnova exports).
//
//  .mnova documents are opened read-only and never written.
//  Order of attempts:
//   1. an export with the same name next to it (X.jdx / X.nmredata …)
//   2. zip container → embedded spectra / raw vendor data
//   3. JCAMP-DX text stored inside
//   4. the ordinary TopSpin files the document carries in standard zlib
//      blocks (acqus, procs, parm.txt, peaklist.xml) and the recorded
//      location of the raw data → the original Bruker data are drawn
//  The displayed trace itself is packed in Mestrelab's private encoding.
//  It is deliberately not decoded.
//  ChemSpec is not affiliated with Mestrelab Research.
// ─────────────────────────────────────────────────────────────
import { Spectrum } from './types';
import { FileSource, baseName, dirName, joinPath } from './source';
import { parseJcampAll } from './parsers';
import { unzlib } from './inflate';
import { brukerParams } from './vendors';
import { parseMolfile, Mol } from './mol';

// ── decompression helpers (DecompressionStream: Electron / Node ≥ 18) ──
type Fmt = 'deflate' | 'deflate-raw' | 'gzip';

/** Inflate; returns whatever could be decoded before an error (trailing junk is common). */
export async function inflate(bytes: Uint8Array, fmt: Fmt, maxOut = 64 << 20): Promise<Uint8Array | null> {
    const DS = (window as unknown as { DecompressionStream?: new (f: string) => TransformStream<Uint8Array, Uint8Array> }).DecompressionStream;
    if (!DS) return null;
    const ds = new DS(fmt);
    const writer = ds.writable.getWriter();
    writer.write(bytes).catch(() => undefined);
    writer.close().catch(() => undefined);
    const reader = ds.readable.getReader();
    const parts: Uint8Array[] = []; let n = 0;
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) { parts.push(value); n += value.length; if (n > maxOut) break; }
        }
    } catch { /* keep partial output */ }
    if (!n) return null;
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

// ── minimal zip reader ───────────────────────────────────────
export interface ZipEntry { name: string; method: number; csize: number; usize: number; offset: number; }

export function zipEntries(buf: ArrayBuffer): ZipEntry[] {
    const dv = new DataView(buf); const u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return [];
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
    const out: ZipEntry[] = [];
    for (let k = 0; k < n && p + 46 <= buf.byteLength; k++) {
        if (dv.getUint32(p, true) !== 0x02014b50) break;
        const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
        const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
        const lho = dv.getUint32(p + 42, true);
        const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
        const lnl = dv.getUint16(lho + 26, true), lxl = dv.getUint16(lho + 28, true);
        out.push({ name, method, csize, usize, offset: lho + 30 + lnl + lxl });
        p += 46 + nl + xl + cl;
    }
    return out;
}

export async function zipRead(buf: ArrayBuffer, e: ZipEntry): Promise<Uint8Array | null> {
    const raw = new Uint8Array(buf, e.offset, e.csize);
    if (e.method === 0) return raw.slice();
    if (e.method === 8) return inflate(raw, 'deflate-raw');
    return null;
}

/** File source backed by zip contents (lets the vendor loaders read raw data inside a zip). */
export class ZipSource implements FileSource {
    readonly kind = 'local' as const;
    private map = new Map<string, ZipEntry>();
    constructor(private buf: ArrayBuffer, entries: ZipEntry[]) { for (const e of entries) if (!e.name.endsWith('/')) this.map.set(e.name.replace(/\\/g, '/'), e); }
    get paths() { return [...this.map.keys()]; }
    private async bytes(p: string) { const e = this.map.get(p); if (!e) throw new Error(`Not in archive: ${p}`); const b = await zipRead(this.buf, e); if (!b) throw new Error(`Cannot decompress ${p}`); return b; }
    async read(p: string) { return new TextDecoder('latin1').decode(await this.bytes(p)); }
    async readBinary(p: string) { const b = await this.bytes(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer; }
    async exists(p: string) { return this.map.has(p) || (await this.isFolder(p)); }
    async isFolder(p: string) { const pre = p ? p.replace(/\/$/, '') + '/' : ''; return [...this.map.keys()].some((k) => k.startsWith(pre)); }
    async list(p: string) {
        const pre = p ? p.replace(/\/$/, '') + '/' : ''; const files: string[] = []; const folders = new Set<string>();
        for (const k of this.map.keys()) { if (!k.startsWith(pre)) continue; const rest = k.substring(pre.length); const s = rest.indexOf('/'); if (s < 0) files.push(k); else folders.add(pre + rest.substring(0, s)); }
        return { files, folders: [...folders] };
    }
}

// ── embedded-text scan ───────────────────────────────────────
const latin1 = (b: Uint8Array) => new TextDecoder('latin1').decode(b);

/** Every zlib block of a container, in file order. */
export function scanZlib(u8: Uint8Array, maxBlocks = 4000): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let i = 0; i < u8.length - 6 && out.length < maxBlocks; i++) {
        if (u8[i] !== 0x78) continue;
        const f = u8[i + 1];
        if (f !== 0x01 && f !== 0x5e && f !== 0x9c && f !== 0xda) continue;
        const r = unzlib(u8, i, 32 << 20);
        if (r) { if (r.data.length > 64) out.push(r.data); i = r.end - 1; }
    }
    return out;
}

/** UTF-16LE text (Qt QString serialisation) → plain text, if the block looks like it. */
function maybeUtf16(b: Uint8Array): string | null {
    let zeros = 0; const n = Math.min(b.length, 4000);
    for (let i = 1; i < n; i += 2) if (b[i] === 0) zeros++;
    return zeros > n / 2 * 0.8 ? new TextDecoder('utf-16le').decode(b) : null;
}

/** One spectrum of a .mnova document, as far as it is stored in readable form. */
export interface MnovaRecord {
    name: string; expno: string; procno: string;
    folder: string;                  // recorded location of the raw data ('' = not recorded)
    acqus: Map<string, string>; procs: Map<string, string>;
    peaks: { x: number; y: number }[];   // TopSpin's own peak list
}

/** Paths kept by the document (UTF-16BE strings): "name/expno" → experiment folder. */
export function mnovaFolders(u8: Uint8Array): Map<string, string> {
    const out = new Map<string, string>();
    const add = (s: string) => {
        const p = s.replace(/\\/g, '/');
        const m = p.match(/((?:[A-Za-z]:|\/)\/?.*?([^/]+)\/(\d+))\/(?:fid|ser|acqus?|pulseprogram|pdata\/.*)$/);
        if (m && !out.has(`${m[2]}/${m[3]}`)) out.set(`${m[2]}/${m[3]}`, m[1]);
    };
    // printable characters stored as 00 xx; both alignments are covered because we step byte by byte
    for (let i = 0; i + 1 < u8.length;) {
        if (u8[i] !== 0 || u8[i + 1] < 0x20) { i++; continue; }
        let j = i; const c: number[] = [];
        while (j + 1 < u8.length && ((u8[j] === 0 && u8[j + 1] >= 0x20) || (u8[j] > 0 && u8[j] < 0x20 && c.length > 0))) { c.push((u8[j] << 8) | u8[j + 1]); j += 2; }
        if (c.length >= 10) {
            let t = ''; for (const k of c) t += String.fromCharCode(k);
            // the low byte of the string length can look like a first character
            const st = t.search(/[A-Za-z]:[/\\]|[/\\]{1,2}[^/\\]/); if (st >= 0 && st <= 2) add(t.substring(st));
            i = j;
        } else i += c.length ? 1 : 2;
    }
    return out;
}

function mnovaRecords(blocks: string[], u8: Uint8Array): MnovaRecord[] {
    const folders = mnovaFolders(u8); const out: MnovaRecord[] = []; const seen = new Set<string>();
    // each spectrum is a run of blocks that ends with its acqus file
    let start = 0;
    blocks.forEach((b, i) => {
        if (!/##\$SOLVENT=/.test(b) || !/##\$(SFO1|NUC1)=/.test(b)) return;
        const run = blocks.slice(start, i); start = i + 1;
        const acqus = brukerParams(b);
        const procs = [...run].reverse().find((q) => /##\$OFFSET=/.test(q));
        const parm = [...run].reverse().find((q) => /^Current Data Parameters/.test(q)) || '';
        const xml = [...run].reverse().find((q) => q.includes('<PeakList1D')) || '';
        const at = (k: string) => xml.match(new RegExp(`<PeakList1DHeader[^>]*\\b${k}="([^"]*)"`))?.[1] || '';
        const pm = (k: string) => parm.match(new RegExp(`^${k}\\s+(\\S+)\\s*$`, 'm'))?.[1] || '';
        const own = b.match(/^\$\$\s+(\S.*?)([^/\\]+)[/\\](\d+)[/\\]acqus?\s*$/m);
        const name = pm('NAME') || at('name') || own?.[2] || `Spectrum ${out.length + 1}`, expno = pm('EXPNO') || at('expNo') || own?.[3] || '1';
        const key = `${name}/${expno}`; if (seen.has(key)) return; seen.add(key);
        const peaks = [...xml.matchAll(/<Peak1D\s+F1="([-\d.Ee+]+)"\s+intensity="([-\d.Ee+]+)"/g)].map((m) => ({ x: parseFloat(m[1]), y: parseFloat(m[2]) })).filter((q) => isFinite(q.x) && isFinite(q.y)).sort((p, q) => q.x - p.x);
        out.push({ name, expno, procno: at('procNo') || pm('PROCNO') || '1', folder: folders.get(key) || '', acqus, procs: procs ? brukerParams(procs) : new Map<string, string>(), peaks });
    });
    return out;
}

export interface MnovaScan { records: MnovaRecord[]; jcamp: string[]; params: Map<string, string> | null; molfiles: string[]; texts: number; blocks: number; zip: string[]; }

export function scanMnova(buf: ArrayBuffer): MnovaScan {
    const u8 = new Uint8Array(buf);
    const res: MnovaScan = { records: [], jcamp: [], params: null, molfiles: [], texts: 0, blocks: 0, zip: [] };
    const chunks: string[] = [];
    const take = (b: Uint8Array) => { chunks.push(latin1(b)); const w = maybeUtf16(b); if (w) chunks.push(w); };
    take(u8);
    const blocks = scanZlib(u8);
    res.blocks = blocks.length;
    for (const b of blocks) take(b);
    res.records = mnovaRecords(blocks.map(latin1), u8);
    for (const t of chunks) {
        let k = 0;
        while ((k = t.indexOf('##TITLE=', k)) >= 0) {
            const e = t.indexOf('##END=', k);
            if (e < 0) break;
            const blk = t.substring(k, t.indexOf('\n', e) > 0 ? t.indexOf('\n', e) : e + 6);
            if (/##(XYDATA|NTUPLES|XYPOINTS|PEAK\s*TABLE)=/i.test(blk)) res.jcamp.push(blk);
            k = e + 6;
        }
        if (!res.params && /##\$(SFO1|BF1|NUC1)=/.test(t)) {
            const m = t.match(/##TITLE=[\s\S]*?##END=/) || t.match(/##\$[\s\S]{0,40000}/);
            if (m) res.params = brukerParams(m[0]);
        }
        for (let v = t.indexOf(' V2000'); v >= 0; v = t.indexOf(' V2000', v + 6)) {
            let a = v; for (let n = 0; n < 4 && a > 0; n++) a = t.lastIndexOf('\n', a - 1);   // three header lines + counts line
            const e = t.indexOf('M  END', v);
            if (e > 0 && v - a < 1000) res.molfiles.push(t.substring(a > 0 ? a + 1 : 0, e + 6));
        }
    }
    res.texts = chunks.length;
    return res;
}

// ── NMReDATA ─────────────────────────────────────────────────
export interface NmrDataSignal { shift: number; to?: number; mult: string; n: number; J: number[]; label?: string; atoms: number[]; }
export interface NmrData { mol: Mol | null; molfile: string; solvent: string; temperature?: string; spectra: { nucleus: string; larmor: number; signals: NmrDataSignal[] }[]; smiles?: string; }

export function isNmredata(text: string) { return /> *<NMREDATA_/i.test(text); }

export function parseNmredata(text: string): NmrData {
    const t = text.replace(/\r/g, '');
    const endMol = t.indexOf('M  END');
    const molfile = endMol >= 0 ? t.substring(0, endMol + 6) : '';
    let mol: Mol | null = null;
    try { if (molfile) mol = parseMolfile(molfile); } catch { mol = null; }
    const tags = new Map<string, string[]>();
    const re = /^> *<([^>]+)>\s*$/gm; const heads: { name: string; at: number; end: number }[] = []; let m: RegExpExecArray | null;
    while ((m = re.exec(t)) !== null) heads.push({ name: m[1].trim().toUpperCase(), at: m.index, end: m.index + m[0].length });
    heads.forEach((h, i) => {
        const body = t.substring(h.end, i + 1 < heads.length ? heads[i + 1].at : t.length).split('$$$$')[0];
        tags.set(h.name, body.split('\n').map((l) => l.replace(/\\+\s*$/, '').trim()).filter((l) => l && !l.startsWith(';')));
    });
    const val = (k: string) => (tags.get(k) || [])[0] || '';
    // labels → atoms
    const lab = new Map<string, { shift: number; atoms: number[] }>();
    for (const l of tags.get('NMREDATA_ASSIGNMENT') || []) {
        const p = l.split(',').map((s) => s.trim());
        if (p.length < 2) continue;
        lab.set(p[0], { shift: parseFloat(p[1]), atoms: p.slice(2).map((a) => parseInt(a.replace(/^H/i, '')) - 1).filter((a) => !isNaN(a) && a >= 0) });
    }
    const spectra: NmrData['spectra'] = [];
    for (const [k, lines] of tags) {
        const mm = k.match(/^NMREDATA_1D_(\d+[A-Z][a-z]?)/i); if (!mm) continue;
        const nucleus = mm[1].replace(/^(\d+)([a-z])/i, (_, a: string, b: string) => a + b.toUpperCase());
        let larmor = 400; const signals: NmrDataSignal[] = [];
        for (const l of lines) {
            const lm = l.match(/^Larmor\s*=\s*([\d.]+)/i); if (lm) { larmor = parseFloat(lm[1]); continue; }
            if (/^[A-Za-z_]+\s*=/.test(l)) continue;
            const parts = l.split(',').map((s) => s.trim());
            const sh = parts[0].match(/^(-?[\d.]+)(?:\s*-\s*(-?[\d.]+))?$/); if (!sh) continue;
            const a = parseFloat(sh[1]), b = sh[2] !== undefined ? parseFloat(sh[2]) : NaN;
            const s: NmrDataSignal = { shift: isNaN(b) ? a : (a + b) / 2, to: isNaN(b) ? undefined : Math.min(a, b), mult: 's', n: 1, J: [], atoms: [] };
            for (const kv of parts.slice(1)) {
                const q = kv.match(/^([A-Za-z]+)\s*=\s*(.*)$/); if (!q) continue;
                const key = q[1].toUpperCase(), v = q[2];
                if (key === 'S') s.mult = v.toLowerCase();
                else if (key === 'N') s.n = parseFloat(v) || 1;
                else if (key === 'L') { s.label = v; const L = lab.get(v); if (L) s.atoms = L.atoms; }
                else if (key === 'J') s.J = v.split(/[;\s]+/).map((x) => parseFloat(x)).filter((x) => !isNaN(x)).sort((x, y) => y - x);
            }
            if (s.label && !s.atoms.length) { const L = lab.get(s.label); if (L) s.atoms = L.atoms; }
            if (!s.mult) s.mult = /13C/i.test(nucleus) ? 's' : 'm';
            signals.push(s);
        }
        spectra.push({ nucleus, larmor, signals });
    }
    spectra.sort((x, y) => (/1H/i.test(x.nucleus) ? -1 : 1) - (/1H/i.test(y.nucleus) ? -1 : 1));
    return { mol, molfile, solvent: val('NMREDATA_SOLVENT'), temperature: val('NMREDATA_TEMPERATURE') || undefined, spectra, smiles: val('NMREDATA_SMILES') || undefined };
}

// ── .mnova loader ────────────────────────────────────────────
export interface MnovaResult { specs: Spectrum[]; nmredata: NmrData | null; zipDatasets?: { src: ZipSource; paths: string[] }; records?: MnovaRecord[]; note: string; }

export async function loadMnova(src: FileSource, path: string): Promise<MnovaResult> {
    const dir = dirName(path), stem = baseName(path).replace(/\.mnova$/i, '').toLowerCase();
    // 1. exports with the same name
    let specs: Spectrum[] = [], nmr: NmrData | null = null; const used: string[] = [];
    const sib = await src.list(dir).catch(() => ({ files: [] as string[], folders: [] as string[] }));
    for (const f of sib.files.filter((q) => baseName(q).toLowerCase().startsWith(stem + '.')).sort()) {
        const low = f.toLowerCase();
        try {
            if (/\.(jdx|dx|jcamp)$/.test(low) && !specs.length) { specs = parseJcampAll(await src.read(f)); specs.forEach((s) => s.meta.push(['Mnova export', baseName(f)])); used.push(baseName(f)); }
            else if (/\.(nmredata|sdf)$/.test(low) && !nmr) { const t = await src.read(f); if (isNmredata(t)) { nmr = parseNmredata(t); used.push(baseName(f)); } }
        } catch { /* ignore a broken export */ }
    }
    if (specs.length) return { specs, nmredata: nmr, note: `from the export ${used.join(', ')}` };

    const buf = await src.readBinary(path);
    const u8 = new Uint8Array(buf);
    // 2. zip container
    if (u8[0] === 0x50 && u8[1] === 0x4b) {
        const ents = zipEntries(buf);
        const jdx = ents.find((e) => /\.(jdx|dx|jcamp)$/i.test(e.name));
        if (jdx) { const b = await zipRead(buf, jdx); if (b) return { specs: parseJcampAll(latin1(b)), nmredata: nmr, note: `JCAMP-DX inside the archive (${jdx.name})` }; }
        const acq = ents.filter((e) => /(^|\/)(acqus|procpar)$/i.test(e.name)).map((e) => dirName(e.name.replace(/\\/g, '/')));
        if (acq.length) return { specs: [], nmredata: nmr, zipDatasets: { src: new ZipSource(buf, ents), paths: acq }, note: 'raw data inside the archive' };
    }
    // 3. / 4. embedded text
    const sc = scanMnova(buf);
    const mols = [...new Set(sc.molfiles)];
    if (!nmr && mols.length === 1) nmr = { mol: safeMol(mols[0]), molfile: mols[0], solvent: '', spectra: [] };
    if (sc.jcamp.length) return { specs: parseJcampAll(sc.jcamp.join('\n')), nmredata: nmr, note: 'JCAMP-DX stored in the document' };
    if (sc.records.length) return { specs: [], nmredata: nmr, records: sc.records, note: 'original Bruker data' };
    if (nmr?.spectra.length) return { specs: [], nmredata: nmr, note: `from the export ${used.join(', ')}` };
    throw new Error(`No readable spectrum found in “${baseName(path)}”. ChemSpec reads .mnova documents that came from Bruker data. For others, save a JCAMP-DX file with the same name next to it (Mnova: File ▸ Save as ▸ JCAMP-DX).`);
}

function safeMol(m: string): Mol | null { try { return parseMolfile(m); } catch { return null; } }

export { joinPath };
