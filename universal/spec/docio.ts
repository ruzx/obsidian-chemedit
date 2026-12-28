// ─────────────────────────────────────────────────────────────
//  Documents: loading, saving (.nmr), exports, reports, PubNMR
// ─────────────────────────────────────────────────────────────
import { Annotations, ChemSpecSettings, DEFAULT_PROC, StructureInfo, Multiplet, ProcParams, SpecDoc, Spectrum, emptyAnnotations, SpecKind } from './types';
import { FileSource, baseName, dirName, extOf } from './source';
import type { DiskApi } from './source';
import { MnovaRecord, NmrData, loadMnova, parseNmredata } from './mnova';
import { dataRoots, findRawData } from './rawdata';
import { parseDelimited, parseJcampAll, parseSPC, makeSpectrum, cvBreaks } from './parsers';
import { findNmrDataset, loadBruker, loadVarian } from './vendors';
import { indexOf, integrate, processDoc, rng } from './processing';

let idCounter = 0;
export const newId = () => `cs${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export const TEXT_EXT = ['csv', 'tsv', 'txt', 'xy', 'dat', 'asc', 'prn'];
export const JCAMP_EXT = ['jdx', 'jcamp', 'dx', 'jcm'];
export const ALL_EXT = ['nmr', ...JCAMP_EXT, 'spc', 'mnova', 'nmredata', ...TEXT_EXT];
export const isSpectrumFile = (name: string) => ALL_EXT.includes(extOf(name));

export function newDoc(spec: Spectrum, settings: ChemSpecSettings, saveTarget = '', originPath = ''): SpecDoc {
    const proc: ProcParams = { ...DEFAULT_PROC, lb: spec.nucleus && /13C/i.test(spec.nucleus) ? 1.0 : settings.defaultLB, zf: settings.defaultZF };
    const useFid = !!spec.fid && (spec.y.length === 0 || settings.brukerPreferFid);
    const doc: SpecDoc = {
        id: newId(), spec, proc, ann: emptyAnnotations(), useFid, saveTarget, originPath, dirty: false,
        px: spec.x, py: spec.y, yMaxAbs: 1, yDisp: 1, cache: {},
    };
    if (spec.attached) applyAttached(doc);
    processDoc(doc);
    return doc;
}

export interface LoadOptions {
    settings: ChemSpecSettings;
    /** desktop app: read-only access to other folders, to find the raw data behind a .mnova document */
    disk?: DiskApi;
}

const PAGED = /^(.+\.(?:jdx|jcamp|dx|jcm|mnova))#(\d+)$/i;
/** "file.jdx#3" → the file and its third spectrum. */
export function splitPage(path: string): { file: string; page: number } {
    const m = path.match(PAGED); return m ? { file: m[1], page: parseInt(m[2]) } : { file: path, page: 0 };
}

/** Results that other programs stored in the file: Mnova integrals, nmr_jdx.py records. */
function applyAttached(doc: SpecDoc) {
    const s = doc.spec, a = s.attached; if (!a || !s.x.length) return;
    const hi = Math.max(s.x[0], s.x[s.x.length - 1]), lo = Math.min(s.x[0], s.x[s.x.length - 1]);
    if (a.nmrkit) {
        try {
            const k = JSON.parse(a.nmrkit) as { shift_applied?: number; reference?: string; multiplets?: { centre: number; shape: string; J: number[]; lo: number; hi: number }[]; integrals?: { lo: number; hi: number; value: number }[] };
            doc.proc.ref = k.shift_applied || 0;
            doc.ann.integrals = (k.integrals || []).map((i) => ({ from: i.hi, to: i.lo }));
            if (k.integrals?.length) doc.ann.intRef = { kind: 'int', index: 0, value: k.integrals[0].value };
            if (k.reference) s.meta.push(['Referenced (nmr_jdx.py)', k.reference]);
            return;
        } catch { /* not readable: ignore */ }
    }
    if (a.integrals) {
        const inside = (v: number) => v <= hi && v >= lo;
        // the limits are in ppm or in Hz depending on the program version
        const f = a.integrals.every(([p, q]) => inside(p) && inside(q)) ? 1 : a.integrals.every(([p, q]) => inside(p / (s.sf || 400)) && inside(q / (s.sf || 400))) ? 1 / (s.sf || 400) : 0;
        if (!f) return;
        const l = a.integrals.filter(([p, q]) => p !== q);
        doc.ann.integrals = l.map(([p, q]) => ({ from: Math.max(p, q) * f, to: Math.min(p, q) * f }));
        const k = l.findIndex((q) => q[2] > 0); if (k >= 0) doc.ann.intRef = { kind: 'int', index: k, value: l[k][2] };
    }
}

/** Give the spectra of one file their own identity ("file#n"). */
function asPages(docs: SpecDoc[], path: string): SpecDoc[] {
    const many = docs.length > 1;
    for (const [i, d] of docs.entries()) {
        const id = many ? `${path}#${i + 1}` : path;
        d.spec.source = id; d.originPath = id;
    }
    return docs;
}

/** Peak positions only, for .mnova spectra whose raw data are out of reach. Drawn as sticks, never as a trace. */
function peakListDoc(r: MnovaRecord, st: ChemSpecSettings): SpecDoc {
    const spec = makeSpectrum('NMR', new Float64Array(r.peaks.map((p) => p.x)), new Float64Array(r.peaks.map((p) => p.y)), {
        title: r.name, format: 'Peak list only (raw data not found)', nucleus: r.acqus.get('NUC1') || '1H', solvent: r.acqus.get('SOLVENT') || 'Unknown', sf: parseFloat(r.procs.get('SF') || r.acqus.get('SFO1') || '400'), stick: true,
    });
    return newDoc(spec, st);
}

async function loadMnovaDocs(src: FileSource, path: string, opt: LoadOptions): Promise<SpecDoc[]> {
    const st = opt.settings; const stem = baseName(path).replace(/\.mnova$/i, '');
    const r = await loadMnova(src, path);
    const docs: SpecDoc[] = [];
    if (r.zipDatasets) {
        const z = r.zipDatasets.src;
        for (const p of r.zipDatasets.paths) {
            const ds = await findNmrDataset(z, p); if (!ds) continue;
            docs.push(newDoc(ds.vendor === 'bruker' ? await loadBruker(z, ds.dir, st.pdataSubpath, st.brukerPreferFid) : await loadVarian(z, ds.dir), st));
        }
        if (!docs.length) throw new Error('Raw data inside the .mnova archive could not be read.');
    } else if (r.specs.length) {
        for (const s of r.specs) { if (!s.title || s.title === 'JCAMP-DX') s.title = stem; docs.push(newDoc(s, st)); }
    } else if (r.records) {
        const roots = dataRoots(st.nmrDataFolders);
        for (const q of r.records) {
            const at = await findRawData(src, path, q, roots, opt.disk);
            let d: SpecDoc | null = null;
            if (at) {
                try { d = newDoc(await loadBruker(at.src, at.dir, `pdata/${q.procno}`, st.brukerPreferFid), st); d.spec.title = q.name; }
                catch { d = null; }
            }
            if (!d) { if (!q.peaks.length) continue; d = peakListDoc(q, st); }
            d.spec.meta.unshift(['Trace', at ? 'original Bruker data' : 'not available: raw data folder not found'], ['Recorded location', q.folder || 'not recorded']);
            docs.push(d);
        }
        if (!docs.length) throw new Error(`“${baseName(path)}” lists ${r.records.length} spectra, but their Bruker folders were not found and the document holds no peak lists. Add the folder that holds your NMR data under Settings ▸ ChemSpec ▸ NMR data folders.`);
    } else if (r.nmredata?.spectra.length) docs.push(nmredataDoc(r.nmredata, st, stem));
    if (!docs.length) throw new Error('Nothing readable in this .mnova file.');
    for (const d of docs) {
        if (!d.spec.stick) d.spec.format = `Mnova document, ${r.note}`;
        if (r.nmredata && (docs.length === 1 || r.nmredata.spectra.length === 0) && (r.specs.length || r.records || r.zipDatasets)) applyNmredata(d, r.nmredata);
    }
    return asPages(docs, path);
}

/** Every spectrum of a file or dataset. JCAMP-DX and .mnova documents can hold several. */
export async function loadDocuments(src: FileSource, path: string, opt: LoadOptions): Promise<SpecDoc[]> {
    const { file, page } = splitPage(path);
    const ext = extOf(file); const paged = JCAMP_EXT.includes(ext) || ext === 'mnova';
    if (!paged || await src.isFolder(file).catch(() => false)) return [await loadSingle(src, path, opt.settings)];
    let docs: SpecDoc[];
    if (ext === 'mnova') docs = await loadMnovaDocs(src, file, opt);
    else {
        docs = parseJcampAll(await src.read(file)).map((s) => { if (s.title === 'JCAMP-DX' || !s.title) s.title = baseName(file); return newDoc(s, opt.settings); });
        docs = asPages(docs, file);
    }
    if (!page) return docs;
    if (!docs[page - 1]) throw new Error(`“${baseName(file)}” has ${docs.length} spectra; number ${page} does not exist.`);
    return [docs[page - 1]];
}

/** The first (or the "#n") spectrum of a file or dataset. */
export async function loadDocument(src: FileSource, path: string, opt: LoadOptions): Promise<SpecDoc> { return (await loadDocuments(src, path, opt))[0]; }

/** Load any supported dataset from a file source (a file, or a Bruker/Varian folder; "" = root of the source). */
async function loadSingle(src: FileSource, path: string, st: ChemSpecSettings): Promise<SpecDoc> {
    const ext = extOf(path);
    const isDir = !path || await src.isFolder(path).catch(() => false);
    const name = baseName(path);
    if (!isDir && ext === 'nmr') return loadNmrJson(src, path, st);
    if (!isDir && (ext === 'nmredata' || (ext === 'sdf' && /\.nmredata\.sdf$/i.test(name)))) {
        const doc = nmredataDoc(parseNmredata(await src.read(path)), st, name.replace(/(\.nmredata)?(\.sdf)?$/i, '')); doc.spec.source = path; return doc;
    }
    if (!isDir && ext === 'spc') {
        const spec = parseSPC(await src.readBinary(path), name); spec.source = path;
        return newDoc(spec, st, '', path);
    }
    if (!isDir && TEXT_EXT.includes(ext)) {
        const spec = parseDelimited(await src.read(path), name); spec.source = path;
        return newDoc(spec, st, '', path);
    }
    const ds = await findNmrDataset(src, path);
    if (!ds) throw new Error(`Unrecognised file or dataset: "${path || 'folder'}". Supported: Bruker/Varian folders, .nmr, .jdx/.dx, .mnova, .nmredata, .spc, .csv/.txt/.xy`);
    const spec = ds.vendor === 'bruker' ? await loadBruker(src, ds.dir, st.pdataSubpath, st.brukerPreferFid) : await loadVarian(src, ds.dir);
    spec.source = ds.dir;
    return newDoc(spec, st, '', ds.dir);
}

// ── NMReDATA → document ──────────────────────────────────────
function structureOf(nd: NmrData): StructureInfo | undefined {
    if (!nd.molfile || !nd.mol) return undefined;
    return { data: nd.molfile, molfile: nd.molfile, pos: { fx: 0.02, fy: 0.03, fw: 0.26 }, numbers: true };
}

/** Simulated spectrum (with assignments) from an NMReDATA record that has no spectrum data. */
export function nmredataDoc(nd: NmrData, st: ChemSpecSettings, title: string): SpecDoc {
    const sp = nd.spectra[0];
    if (!sp) throw new Error('NMReDATA file has no 1D signal list.');
    const doc = simulateSignals(sp.signals.map((g) => ({ shift: g.shift, to: g.to, n: g.n, mult: g.mult, J: g.J })), { nucleus: sp.nucleus, sf: sp.larmor, solvent: nd.solvent || '', title, format: 'NMReDATA (simulated from the signal list)' }, st, true);
    doc.structure = structureOf(nd); doc.mol = nd.mol;
    if (/13C/i.test(sp.nucleus)) doc.ann.assign = sp.signals.filter((g) => g.atoms.length).map((g) => ({ x: g.shift, atoms: [...g.atoms], label: g.label || 'C-' + g.atoms.map((a) => a + 1).join(','), kind: 'peak' as const }));
    else doc.ann.assign = sp.signals.map((g, i) => ({ g, m: doc.ann.multiplets[i] })).filter((q) => q.m && q.g.atoms.length).map((q) => ({ x: q.m.center, atoms: [...q.g.atoms], label: 'H-' + q.g.atoms.map((a) => a + 1).join(','), kind: 'mult' as const }));
    doc.spec.meta.push(['NMReDATA signals', String(sp.signals.length)]);
    return doc;
}

/** Put NMReDATA structure, multiplets and assignments onto real spectrum data. */
export function applyNmredata(doc: SpecDoc, nd: NmrData) {
    const st = structureOf(nd); if (st) { doc.structure = st; doc.mol = nd.mol; }
    const sp = nd.spectra.find((q) => (q.nucleus || '').toUpperCase() === (doc.spec.nucleus || '1H').toUpperCase());
    if (!sp || doc.spec.kind !== 'NMR') return;
    const sf = doc.spec.sf || sp.larmor;
    if (/13C/i.test(sp.nucleus)) {
        doc.ann.peaks = sp.signals.map((g) => g.shift);
        doc.ann.assign = sp.signals.filter((g) => g.atoms.length).map((g) => ({ x: g.shift, atoms: [...g.atoms], label: 'C-' + g.atoms.map((a) => a + 1).join(','), kind: 'peak' as const }));
        return;
    }
    doc.ann.multiplets = sp.signals.map((g) => {
        const half = g.to !== undefined ? Math.abs(g.shift - g.to) : Math.max(0.012, g.J.reduce((t, j) => t + j, 0) / 2 / sf + 0.01);
        return { from: g.shift + half, to: g.shift - half, center: g.shift, mult: g.mult, J: g.J, peaks: [] };
    });
    if (sp.signals.length) doc.ann.intRef = { kind: 'mult', index: 0, value: sp.signals[0].n };
    doc.ann.assign = sp.signals.map((g, i) => ({ g, i })).filter((q) => q.g.atoms.length).map((q) => ({ x: q.g.shift, atoms: [...q.g.atoms], label: 'H-' + q.g.atoms.map((a) => a + 1).join(','), kind: 'mult' as const }));
}

// ── .nmr (ChemSpec JSON) ─────────────────────────────────────
interface SavedV2 {
    chemspec: 2;
    spectrum: { kind: SpecKind; title: string; format: string; nucleus?: string; solvent?: string; sf?: number; xLabel: string; yLabel: string; xReversed: boolean; peaksDown?: boolean; stick?: boolean; x: number[]; y: number[]; yi?: number[]; meta: [string, string][] };
    origin: string; useFid: boolean;
    structure?: StructureInfo;
    proc: ProcParams; ann: Annotations;
    view?: SpecDoc['view'];
    /** 2: the height scale is relative to the tallest signal that is not solvent */
    viewScale?: number;
}

interface LegacyNmr {
    nucleus?: string; solvent?: string; sf?: number; rawPpms?: number[]; intensities?: number[]; ppmShift?: number;
    multiplets?: { startPpm: number; endPpm: number; centerPpm: number; multiplicity: string; jCouplings: number[]; peaks: { ppm: number }[] }[];
    integrals?: { startPpm: number; endPpm: number }[]; peaks?: number[]; viewOffsetPpm?: number; viewWidthPpm?: number; yScale?: number;
}

const round = (a: Float64Array | number[]) => Array.from(a, (v) => +v.toPrecision(8));

/** Saved processed spectrum. FID data is stored as the transformed spectrum (the raw dataset is not copied). */
export function serializeDoc(doc: SpecDoc): string {
    const s = doc.spec;
    const fromFid = doc.useFid && !!doc.cache.x;
    const out: SavedV2 = {
        chemspec: 2,
        spectrum: { kind: s.kind, title: s.title, format: s.format, nucleus: s.nucleus, solvent: s.solvent, sf: s.sf, xLabel: s.xLabel, yLabel: s.yLabel, xReversed: s.xReversed, peaksDown: s.peaksDown, stick: s.stick,
            x: round(fromFid ? doc.cache.x! : s.x), y: round(fromFid && doc.cache.re ? doc.cache.re : s.y),
            yi: (fromFid && doc.cache.im) ? round(doc.cache.im) : s.yi ? round(s.yi) : undefined, meta: s.meta },
        origin: doc.originPath, useFid: false, proc: doc.proc, ann: doc.ann, view: doc.view, viewScale: 2, structure: doc.structure,
    };
    return JSON.stringify(out);
}

export function parseNmrJson(text: string, path: string, st: ChemSpecSettings): SpecDoc {
    const raw = JSON.parse(text) as SavedV2 | LegacyNmr;
    if ((raw as SavedV2).chemspec === 2) {
        const d = raw as SavedV2; const sp = d.spectrum;
        const spec: Spectrum = makeSpectrum(sp.kind, new Float64Array(sp.x), new Float64Array(sp.y), {
            title: sp.title, format: sp.format, nucleus: sp.nucleus, solvent: sp.solvent, sf: sp.sf, xLabel: sp.xLabel, yLabel: sp.yLabel,
            xReversed: sp.xReversed, peaksDown: sp.peaksDown, stick: sp.stick, yi: sp.yi ? new Float64Array(sp.yi) : undefined, meta: sp.meta, source: path,
        });
        if (spec.kind === 'CV') spec.cycleBreaks = cvBreaks(spec.x);
        const doc = newDoc(spec, st, path, d.origin || path);
        doc.useFid = false; doc.proc = { ...DEFAULT_PROC, ...d.proc };
        if (doc.proc.pivot === null) doc.proc.pivot = NaN;
        doc.ann = { ...emptyAnnotations(), ...d.ann };
        doc.view = d.view; doc.structure = d.structure; processDoc(doc);
        if (doc.view && d.viewScale !== 2) doc.view.ys *= doc.yDisp / doc.yMaxAbs;
        return doc;
    }
    const L = raw as LegacyNmr;
    const spec = makeSpectrum('NMR', new Float64Array(L.rawPpms || []), new Float64Array(L.intensities || []), {
        title: baseName(path), format: 'ChemSpec v1 (.nmr)', nucleus: L.nucleus || '1H', solvent: L.solvent || 'Unknown', sf: L.sf || 400, source: path,
    });
    spec.meta = [['File', path], ['Format', 'ChemSpec v1'], ['Nucleus', spec.nucleus || ''], ['Solvent', spec.solvent || ''], ['Frequency', `${(spec.sf || 400).toFixed(2)} MHz`]];
    const doc = newDoc(spec, st, path, path);
    doc.proc.ref = L.ppmShift || 0;
    doc.ann.peaks = L.peaks || [];
    doc.ann.integrals = (L.integrals || []).map((i) => ({ from: Math.max(i.startPpm, i.endPpm), to: Math.min(i.startPpm, i.endPpm) }));
    doc.ann.multiplets = (L.multiplets || []).map((m) => ({ from: Math.max(m.startPpm, m.endPpm), to: Math.min(m.startPpm, m.endPpm), center: m.centerPpm, mult: m.multiplicity, J: m.jCouplings || [], peaks: (m.peaks || []).map((p) => p.ppm) }));
    if (L.viewOffsetPpm !== undefined && L.viewWidthPpm) doc.view = { x0: L.viewOffsetPpm, x1: L.viewOffsetPpm - L.viewWidthPpm, ys: L.yScale || 1, yOff: 0, yMin: 0, yMax: 1 };
    processDoc(doc);
    if (doc.view) doc.view.ys *= doc.yDisp / doc.yMaxAbs;
    return doc;
}

async function loadNmrJson(src: FileSource, path: string, st: ChemSpecSettings): Promise<SpecDoc> {
    return parseNmrJson(await src.read(path), path, st);
}

// ── integral values / reports ────────────────────────────────
export function chromArea(x: Float64Array, y: Float64Array, a: number, b: number): number {
    let i0 = indexOf(x, a), i1 = indexOf(x, b); if (i0 > i1) [i0, i1] = [i1, i0];
    const y0 = y[i0], y1 = y[i1]; let s = 0;
    for (let i = i0; i < i1; i++) { const base = y0 + ((y1 - y0) * (i - i0)) / Math.max(1, i1 - i0); s += (y[i] - base) * Math.abs(x[i + 1] - x[i]); }
    return s;
}
export function integralValues(doc: SpecDoc): { ints: number[]; mults: number[] } {
    const x = doc.px, y = doc.py, a = doc.ann;
    if (doc.spec.kind === 'CHROM') {
        const raw = a.integrals.map((i) => chromArea(x, y, i.from, i.to));
        const tot = raw.reduce((s, v) => s + v, 0) || 1;
        return { ints: raw.map((v) => (100 * v) / tot), mults: [] };
    }
    const ri = a.integrals.map((i) => integrate(x, y, i.from, i.to));
    const rm = a.multiplets.map((m) => integrate(x, y, m.from, m.to));
    let refRaw = 0, refVal = 1;
    const r = a.intRef;
    if (r && r.kind === 'int' && ri[r.index] !== undefined) { refRaw = ri[r.index]; refVal = r.value; }
    else if (r && r.kind === 'mult' && rm[r.index] !== undefined) { refRaw = rm[r.index]; refVal = r.value; }
    else if (rm.length) refRaw = rm[0]; else if (ri.length) refRaw = ri[0];
    const f = refRaw ? refVal / refRaw : 1;
    return { ints: ri.map((v) => v * f), mults: rm.map((v) => v * f) };
}

const SUPN: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
const nucLabel = (n: string) => n.replace(/^(\d+)([A-Za-z]+)$/, (_, a: string, b: string) => a.split('').map((c) => SUPN[c] || c).join('') + b);
const solvLabel = (s: string) => s.replace(/(\d)/g, (c) => ({ '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' } as Record<string, string>)[c] || c);

/** ACS-style report: "¹H NMR (400 MHz, CDCl₃) δ 7.26 (d, J = 8.0 Hz, 2H), …" */
export function nmrReport(doc: SpecDoc): string {
    const s = doc.spec; const { mults } = integralValues(doc);
    const list = doc.ann.multiplets.map((m, i) => ({ m, h: mults[i] })).sort((p, q) => q.m.center - p.m.center);
    const parts = list.map(({ m, h }) => {
        const f2 = (v: number) => (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);
        const shift = m.mult === 'm' ? `${f2(m.from)}–${f2(m.to)}` : f2(m.center);
        const j = m.J.length ? `, J = ${m.J.map((v) => v.toFixed(1)).join(', ')} Hz` : '';
        return `${shift} (${m.mult}${j}, ${Math.max(1, Math.round(h))}H)`;
    });
    return `${nucLabel(s.nucleus || '1H')} NMR (${Math.round(s.sf || 400)} MHz, ${solvLabel(s.solvent || '')}) δ ${parts.join(', ')}.`;
}

export function peakReport(doc: SpecDoc, decimals: number): string {
    const s = doc.spec;
    const pk = [...doc.ann.peaks].sort((a, b) => s.xReversed ? b - a : a - b);
    if (s.kind === 'IR') return `IR (ATR) ν̃ = ${pk.map((p) => Math.round(p)).join(', ')} cm⁻¹.`;
    if (s.kind === 'RAMAN') return `Raman: ${pk.map((p) => Math.round(p)).join(', ')} cm⁻¹.`;
    if (s.kind === 'UVVIS') return `UV-Vis λmax = ${pk.map((p) => Math.round(p)).join(', ')} nm.`;
    if (s.kind === 'NMR' && s.nucleus && /13C/i.test(s.nucleus)) return `¹³C NMR (${Math.round(s.sf || 100)} MHz, ${solvLabel(s.solvent || '')}) δ ${pk.map((p) => p.toFixed(1)).join(', ')}.`;
    return pk.map((p) => p.toFixed(decimals)).join(', ');
}

// ── exports ──────────────────────────────────────────────────
export function toCSV(doc: SpecDoc): string {
    const s = doc.spec; const lines = [`"${s.xLabel}","${s.yLabel}"`];
    for (let i = 0; i < doc.px.length; i++) lines.push(`${+doc.px[i].toPrecision(10)},${+doc.py[i].toPrecision(8)}`);
    return lines.join('\n');
}

export function peaksCSV(doc: SpecDoc): string {
    const s = doc.spec; const lines = [`"${s.xLabel}","${s.yLabel}"${s.kind === 'NMR' ? ',"Hz"' : ''}`];
    for (const p of doc.ann.peaks) {
        const k = indexOf(doc.px, p);
        lines.push(`${p.toFixed(5)},${doc.py[k]}${s.kind === 'NMR' ? ',' + (p * (s.sf || 400)).toFixed(2) : ''}`);
    }
    return lines.join('\n');
}

export function toJcamp(doc: SpecDoc): string {
    const s = doc.spec, x = doc.px, y = doc.py, n = x.length;
    let mx = 0; for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(y[i]));
    const yf = mx / 1e8 || 1;
    const type: Record<SpecKind, string> = { NMR: 'NMR SPECTRUM', IR: 'INFRARED SPECTRUM', RAMAN: 'RAMAN SPECTRUM', UVVIS: 'UV/VIS SPECTRUM', MS: 'MASS SPECTRUM', XRD: 'X-RAY DIFFRACTION', CV: 'CYCLIC VOLTAMMOGRAM', CHROM: 'CHROMATOGRAM', XY: 'UNKNOWN' };
    const xu: Record<SpecKind, string> = { NMR: 'PPM', IR: '1/CM', RAMAN: '1/CM', UVVIS: 'NANOMETERS', MS: 'M/Z', XRD: 'DEGREES', CV: 'VOLTS', CHROM: 'MINUTES', XY: 'ARBITRARY UNITS' };
    const out = [`##TITLE=${s.title}`, '##JCAMP-DX=5.01', `##DATA TYPE=${type[s.kind]}`, '##ORIGIN=ChemEdit', `##OWNER=`,
        `##XUNITS=${xu[s.kind]}`, `##YUNITS=${s.kind === 'IR' && s.peaksDown ? 'TRANSMITTANCE' : 'ARBITRARY UNITS'}`,
        `##FIRSTX=${x[0]}`, `##LASTX=${x[n - 1]}`, `##NPOINTS=${n}`, '##XFACTOR=1', `##YFACTOR=${yf}`];
    if (s.kind === 'NMR') out.push(`##.OBSERVE FREQUENCY=${s.sf}`, `##.OBSERVE NUCLEUS=^${s.nucleus}`, `##.SOLVENT NAME=${s.solvent}`);
    if (s.kind === 'CV' || s.stick) {
        out.push('##XYPOINTS=(XY..XY)');
        for (let i = 0; i < n; i++) out.push(`${x[i]}, ${y[i]}`);
    } else {
        out.push('##XYDATA=(X++(Y..Y))');
        for (let i = 0; i < n; i += 10) {
            const row = [x[i].toPrecision(10)];
            for (let k = i; k < Math.min(n, i + 10); k++) row.push(String(Math.round(y[k] / yf)));
            out.push(row.join(' '));
        }
    }
    out.push('##END=');
    return out.join('\n');
}

// ── PubNMR text → simulated spectrum ─────────────────────────
const MULT_N: Record<string, number> = { s: 1, d: 2, t: 3, q: 4, p: 5, quint: 5, sext: 6, h: 6, hept: 7, sept: 7 };

function splitMult(m: string): number[] {
    const t = m.replace(/^(br\.?\s*|app\.?\s*)+/i, '').trim().toLowerCase();
    if (/^(quint|sext|hept|sept)$/.test(t)) return [MULT_N[t]];
    if (t === 'm' || !t) return [];
    return t.split('').filter((c) => MULT_N[c] !== undefined && c !== 's').map((c) => MULT_N[c]);
}

function pascal(n: number): number[] { let r = [1]; for (let k = 1; k < n; k++) { const nr = [1]; for (let i = 1; i < r.length; i++) nr.push(r[i - 1] + r[i]); nr.push(1); r = nr; } return r; }

export interface SimSignal { shift: number; to?: number; n: number; mult: string; J: number[]; label?: string; atoms?: number[]; }

/** Parse an ACS-style NMR report ("1H NMR (400 MHz, CDCl3) δ 7.26 (d, J = 8.0 Hz, 2H), …"). */
export function parsePubNMR(text: string): { nucleus: string; sf: number; solvent: string; signals: SimSignal[] } {
    const norm = text.replace(/[¹]/g, '1').replace(/[³]/g, '3').replace(/[₃]/g, '3').replace(/[₂]/g, '2').replace(/[₆]/g, '6');
    const head = norm.match(/(\d+\s*[A-Z][a-z]?)\s*NMR\s*\(\s*([\d.]+)\s*MHz\s*,\s*([^)]+)\)/i);
    const nucleus = head ? head[1].replace(/\s/g, '') : '1H';
    const sf = head ? parseFloat(head[2]) : 400;
    const solvent = head ? head[3].trim() : 'CDCl3';
    const is13 = /13C|19F|31P/i.test(nucleus);
    const body = norm.includes('δ') ? norm.substring(norm.indexOf('δ') + 1) : head ? norm.substring((head.index || 0) + head[0].length) : norm;
    const re = /(-?\d+(?:\.\d+)?)(?:\s*[–-]\s*(-?\d+(?:\.\d+)?))?\s*(?:\(([^)]*)\))?/g;
    const signals: SimSignal[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(body)) !== null) {
        if (!m[0].trim()) { re.lastIndex++; continue; }
        if (m[3] === undefined && !is13) continue;
        const a = parseFloat(m[1]), b = m[2] !== undefined ? parseFloat(m[2]) : NaN;
        if (Math.abs(a) > 400) continue;
        const det = m[3] || '';
        const multStr = (det.match(/^\s*((?:br\.?\s*|app\.?\s*)*[a-z]+)/i) || ['', is13 ? 's' : 'm'])[1].trim();
        const jm = det.match(/J\s*=\s*([\d.,\s]+?)\s*Hz/i);
        const J = jm ? jm[1].split(',').map((v) => parseFloat(v)).filter((v) => !isNaN(v)) : [];
        const hm = det.match(/(\d+(?:\.\d+)?)\s*[HC]\b/);
        signals.push({ shift: isNaN(b) ? a : (a + b) / 2, to: isNaN(b) ? undefined : Math.min(a, b), n: hm ? parseFloat(hm[1]) : 1, mult: multStr, J });
    }
    return { nucleus, sf, solvent, signals };
}

/** First-order simulation (splitting trees, Pascal intensities, Lorentzian lines). */
export function simulateSignals(sig: SimSignal[], o: { nucleus: string; sf: number; solvent: string; title: string; format: string; seed?: number }, settings: ChemSpecSettings, annotate = true): SpecDoc {
    const is13 = /13C|19F|31P/i.test(o.nucleus); const sf = o.sf;
    const lw = (is13 ? 1.5 : 0.9) / sf;
    const lines: { x: number; a: number; w: number }[] = [];
    const mults: Multiplet[] = []; const nHs: number[] = [];
    const rand = rng(o.seed ?? 1234567);
    for (const g of sig) {
        const split = splitMult(g.mult);
        let comps: { x: number; a: number }[] = [{ x: g.shift, a: 1 }];
        const bare = g.mult.replace(/br\.?\s*|app\.?\s*/gi, '').trim();
        const isM = bare === 'm' || (!split.length && bare !== 's' && bare !== '');
        if (isM && !is13) {
            const w = g.to !== undefined ? Math.abs(g.shift - g.to) : 0.03;
            comps = Array.from({ length: 9 }, () => ({ x: g.shift + (rand() - 0.5) * 2 * w * 0.85, a: 0.4 + rand() }));
        } else if (!is13) {
            split.forEach((n, k) => {
                const j = (g.J[k] ?? g.J[g.J.length - 1] ?? 7) / sf; const c = pascal(n);
                const next: { x: number; a: number }[] = [];
                for (const p of comps) c.forEach((w, i) => next.push({ x: p.x + (i - (n - 1) / 2) * j, a: p.a * w }));
                comps = next;
            });
        }
        const br = /br/i.test(g.mult) ? 4 : 1;
        const tot = comps.reduce((s, p) => s + p.a, 0);
        comps.forEach((p) => lines.push({ x: p.x, a: (p.a / tot) * g.n, w: lw * br }));
        const xs = comps.map((p) => p.x);
        const ext = (lw * br) * 15;
        if (!is13) { mults.push({ from: Math.max(...xs) + ext, to: Math.min(...xs) - ext, center: g.shift, mult: g.mult || 's', J: g.J.map((v) => +v.toFixed(1)), peaks: [] }); nHs.push(g.n); }
    }
    const allX = lines.map((l) => l.x);
    const left = is13 ? Math.max(220, ...allX) : Math.max(10, ...allX.map((v) => v + 0.5));
    const right = is13 ? Math.min(-5, ...allX) : Math.min(-0.5, ...allX.map((v) => v - 0.5));
    const n = 1 << 16;
    const x = new Float64Array(n), y = new Float64Array(n);
    const noise = 0.004 * Math.min(1, (0.9 / 400) / lw);
    for (let i = 0; i < n; i++) { x[i] = left - (i / (n - 1)) * (left - right); y[i] = (rand() - 0.5) * noise; }
    const dx = (left - right) / (n - 1);
    for (const l of lines) {
        const w = l.w; const amp = l.a / (Math.PI * w);
        const c = Math.round((left - l.x) / dx), span = Math.ceil((w * 400) / dx);
        for (let i = Math.max(0, c - span); i <= Math.min(n - 1, c + span); i++) { const d = x[i] - l.x; y[i] += amp * w * w / (d * d + w * w) * 0.01; }
    }
    const spec = makeSpectrum('NMR', x, y, { title: o.title, format: o.format, nucleus: o.nucleus, solvent: o.solvent, sf });
    spec.meta = [['Source', o.format], ['Nucleus', o.nucleus], ['Frequency', `${sf} MHz`], ['Solvent', o.solvent], ['Signals', String(sig.length)], ['Line width', `${(lw * 2 * sf).toFixed(1)} Hz`]];
    const doc = newDoc(spec, settings);
    if (annotate) {
        doc.ann.multiplets = mults;
        if (mults.length) doc.ann.intRef = { kind: 'mult', index: 0, value: nHs[0] };
        if (is13) doc.ann.peaks = sig.map((g) => g.shift);
    }
    return doc;
}

export function simulateFromText(text: string, settings: ChemSpecSettings): SpecDoc {
    const p = parsePubNMR(text);
    if (!p.signals.length) throw new Error('No signals found. Paste text like “1H NMR (400 MHz, CDCl3) δ 7.26 (d, J = 8.0 Hz, 2H), 2.35 (s, 3H).”');
    return simulateSignals(p.signals, { nucleus: p.nucleus, sf: p.sf, solvent: p.solvent, title: 'Simulated from text', format: 'Simulated from text', seed: text.length * 7919 + 13 }, settings);
}

export { dirName };
