// ─────────────────────────────────────────────────────────────
//  Text / binary spectrum formats: JCAMP-DX, delimited XY, SPC
// ─────────────────────────────────────────────────────────────
import { SpecKind, Spectrum } from './types';
import { isMonotonic } from './processing';

const AXIS: Record<SpecKind, { x: string; y: string; rev: boolean }> = {
    NMR: { x: 'Chemical shift (ppm)', y: 'Intensity', rev: true },
    IR: { x: 'Wavenumber (cm⁻¹)', y: 'Transmittance (%)', rev: true },
    RAMAN: { x: 'Raman shift (cm⁻¹)', y: 'Intensity', rev: false },
    UVVIS: { x: 'Wavelength (nm)', y: 'Absorbance', rev: false },
    MS: { x: 'm/z', y: 'Relative abundance', rev: false },
    XRD: { x: '2θ (°)', y: 'Intensity (counts)', rev: false },
    CV: { x: 'Potential (V)', y: 'Current', rev: false },
    CHROM: { x: 'Retention time (min)', y: 'Intensity', rev: false },
    XY: { x: 'x', y: 'y', rev: false },
};

export function makeSpectrum(kind: SpecKind, x: Float64Array, y: Float64Array, init: Partial<Spectrum>): Spectrum {
    const ax = AXIS[kind];
    return {
        kind, x, y, title: 'Spectrum', source: '', format: '', meta: [],
        xLabel: ax.x, yLabel: ax.y, xReversed: ax.rev, ...init,
    };
}

// ── JCAMP-DX ─────────────────────────────────────────────────
type Tok = { t: 'abs' | 'dif' | 'dup'; v: number };

const SQZ: Record<string, number> = { '@': 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9, a: -1, b: -2, c: -3, d: -4, e: -5, f: -6, g: -7, h: -8, i: -9 };
const DIF: Record<string, number> = { '%': 0, J: 1, K: 2, L: 3, M: 4, N: 5, O: 6, P: 7, Q: 8, R: 9, j: -1, k: -2, l: -3, m: -4, n: -5, o: -6, p: -7, q: -8, r: -9 };
const DUP: Record<string, number> = { S: 1, T: 2, U: 3, V: 4, W: 5, X: 6, Y: 7, Z: 8, s: 9 };

/** `asdf`: the table is in a compressed form, where E/e is a digit and never an exponent. */
function tokenizeAsdf(line: string, asdf: boolean): Tok[] {
    const out: Tok[] = [];
    let i = 0; const n = line.length;
    while (i < n) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t' || ch === ',' || ch === ';') { i++; continue; }
        if (ch === '$' && line[i + 1] === '$') break; // comment
        let t: Tok['t'], lead: string;
        if (/[0-9.+-]/.test(ch)) { t = 'abs'; lead = ch === '+' ? '' : ch; i++;
            let s = lead;
            while (i < n) {
                const c = line[i];
                if (/[0-9.]/.test(c)) { s += c; i++; }
                else if (!asdf && (c === 'E' || c === 'e') && /[0-9]/.test(s.slice(-1)) && /^[+-]?[0-9]/.test(line.substring(i + 1, i + 3))) {
                    s += 'e'; i++; if (line[i] === '+' || line[i] === '-') { s += line[i]; i++; }
                } else break;
            }
            const v = parseFloat(s); if (!isNaN(v)) out.push({ t, v });
            continue;
        }
        let base: number | undefined;
        if ((base = SQZ[ch]) !== undefined) t = 'abs';
        else if ((base = DIF[ch]) !== undefined) t = 'dif';
        else if ((base = DUP[ch]) !== undefined) t = 'dup';
        else { i++; continue; }
        i++;
        let digits = '';
        while (i < n && /[0-9]/.test(line[i])) digits += line[i++];
        const neg = base < 0 || Object.is(base, -0);
        const mag = Math.abs(base);
        let v = parseFloat(String(mag) + digits);
        if (t === 'abs' || t === 'dif') { if (neg) v = -v; }
        out.push({ t, v });
    }
    return out;
}

/** Decode an (X++(Y..Y)) block including SQZ/DIF/DUP and DIF y-checks. */
export function decodeXYData(lines: string[]): number[] {
    const ys: number[] = [];
    const body = lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('##') && !l.startsWith('$$'));
    const asdf = body.some((l) => /[@%A-DF-Za-df-s]/.test(l.split('$$')[0]));
    let prevDif = false;
    for (const line of body) {
        const toks = tokenizeAsdf(line, asdf);
        if (toks.length < 2) continue;
        const vals: number[] = [];
        let last = NaN, lastDiff = 0, lastWasDif = false;
        for (let k = 1; k < toks.length; k++) {
            const tk = toks[k];
            if (tk.t === 'abs') { last = tk.v; vals.push(last); lastWasDif = false; }
            else if (tk.t === 'dif') { last = (isNaN(last) ? (ys.length ? ys[ys.length - 1] : 0) : last) + tk.v; lastDiff = tk.v; vals.push(last); lastWasDif = true; }
            else { for (let r = 1; r < tk.v; r++) { last = lastWasDif ? last + lastDiff : last; vals.push(last); } }
        }
        // after a DIF line the first value repeats the previous one as a check
        if (prevDif && vals.length && ys.length && toks[1].t === 'abs' && Math.abs(vals[0] - ys[ys.length - 1]) <= Math.abs(ys[ys.length - 1]) * 1e-6 + 1.5) vals.shift();
        prevDif = lastWasDif;
        for (const v of vals) ys.push(v);
    }
    return ys;
}

function ldrs(block: string): Map<string, string> {
    const map = new Map<string, string>();
    const re = /^##([^=]+)=(.*)$/gm; let m: RegExpExecArray | null;
    while ((m = re.exec(block)) !== null) {
        const key = m[1].trim().toUpperCase().replace(/[\s_-]/g, '');
        if (!map.has(key)) map.set(key, m[2].trim());
    }
    return map;
}

const num = (s: string | undefined, d = NaN) => { if (s === undefined) return d; const v = parseFloat(s.split(/[,\s]/).filter((t) => t)[0]); return isNaN(v) ? d : v; };

function kindFromJcamp(dt: string, xu: string): SpecKind {
    const d = dt.toUpperCase(), u = xu.toUpperCase();
    if (d.includes('NMR')) return 'NMR';
    if (d.includes('RAMAN')) return 'RAMAN';
    if (d.includes('INFRARED') || /\bIR\b/.test(d)) return 'IR';
    if (d.includes('UV') || d.includes('VIS')) return 'UVVIS';
    if (d.includes('MASS')) return 'MS';
    if (d.includes('X-RAY') || d.includes('XRD')) return 'XRD';
    if (u.includes('1/CM')) return 'IR';
    if (u.includes('NANOMETER') || u === 'NM') return 'UVVIS';
    if (u.includes('M/Z')) return 'MS';
    if (u === 'PPM' || u === 'HZ') return 'NMR';
    return 'XY';
}

const HAS_DATA = /^##(XYDATA|XYPOINTS|PEAK\s*TABLE|NTUPLES|DATA\s*TABLE)=/im;
const HAS_TRACE = /^##(XYDATA|NTUPLES)=/im;

/** The data blocks of a JCAMP-DX file. LINK documents (e.g. a multi-page MestReNova export) hold several. */
export function jcampBlocks(text: string): string[] {
    let blocks = text.split(/^(?=##TITLE=)/im).filter((b) => HAS_DATA.test(b));
    if (!blocks.length) throw new Error('No ##XYDATA, ##XYPOINTS, ##PEAK TABLE or ##NTUPLES block found.');
    // real traces win over peak tables of the same document, spectra win over raw FIDs
    if (blocks.some((b) => HAS_TRACE.test(b))) blocks = blocks.filter((b) => HAS_TRACE.test(b));
    const isFid = (b: string) => /^##DATA\s*TYPE=\s*NMR\s*FID/im.test(b);
    if (blocks.some((b) => !isFid(b))) blocks = blocks.filter((b) => !isFid(b));
    // the same page is often written more than once
    const seen = new Set<string>();
    return blocks.filter((b) => {
        const at = b.search(HAS_DATA);
        const key = (b.match(/^##TITLE=(.*)$/im)?.[1] || '').trim() + '|' + b.substring(at).split(/^##END=/im)[0].replace(/\s+/g, ' ').trim();
        if (seen.has(key)) return false;
        seen.add(key); return true;
    });
}

/** Every spectrum of a JCAMP-DX file, in file order. Blocks that cannot be decoded are skipped unless none can. */
export function parseJcampAll(text: string): Spectrum[] {
    const out: Spectrum[] = []; let err: unknown = null;
    for (const b of jcampBlocks(text)) { try { out.push(parseJcampBlock(b)); } catch (e) { err = err || e; } }
    if (!out.length) throw err instanceof Error ? err : new Error('JCAMP file contains no data points.');
    const used = new Map<string, number>();
    for (const s of out) { const n = (used.get(s.title) || 0) + 1; used.set(s.title, n); if (n > 1) s.title = `${s.title} (${n})`; }
    return out;
}

export function parseJcamp(text: string): Spectrum { return parseJcampAll(text)[0]; }

/** Bruker acquisition parameters that MestReNova copies into the file as comments ("$$ ##$NS= 16"). */
function commentedParams(block: string): Map<string, string> {
    const m = new Map<string, string>(); const lines = block.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const r = lines[i].match(/^\$\$\s*##\$([A-Za-z0-9_]+)=\s*(.*)$/); if (!r) continue;
        let v = r[2].trim();
        if (/^\(0\.\.\d+\)$/.test(v)) {
            const vals: string[] = [];
            while (i + 1 < lines.length && /^\$\$\s*[^#\s]/.test(lines[i + 1])) vals.push(...lines[++i].replace(/^\$\$/, '').trim().split(/\s+/));
            v = vals.join(' ');
        }
        const k = r[1].toUpperCase(); if (!m.has(k)) m.set(k, v.replace(/^<|>$/g, ''));
    }
    return m;
}

function parseJcampBlock(block: string): Spectrum {
    const L = ldrs(block);
    // MestReNova names a spectrum "sample.1.fid"; shown like a Bruker folder, "sample / 1"
    const title = (L.get('TITLE') || 'JCAMP-DX').trim().replace(/^(.+)\.(\d+)\.fid$/i, '$1 / $2');
    if (/\bnD\b|\b2D\b/i.test(L.get('DATATYPE') || '') && /NMR/i.test(L.get('DATATYPE') || '')) throw new Error('2D NMR data are not supported yet.');
    const xu = (L.get('XUNITS') || '').toUpperCase();
    const yu = (L.get('YUNITS') || '').toUpperCase();
    let kind = kindFromJcamp(L.get('DATATYPE') || '', xu);
    const sf = num(L.get('.OBSERVEFREQUENCY'), num(L.get('$SFO1'), num(L.get('$BF1'), 400)));
    const nucleus = (L.get('.OBSERVENUCLEUS') || L.get('$NUC1') || '1H').replace(/[<>^]/g, '').trim();
    const solvent = (L.get('.SOLVENTNAME') || L.get('$SOLVENT') || '').replace(/[<>]/g, '').trim();
    let x: number[] = [], y: number[] = [], yi: number[] | undefined;
    let stick = false;

    const lines = block.split(/\r?\n/);
    const sectionAfter = (re: RegExp) => {
        const i = lines.findIndex((l) => re.test(l));
        if (i < 0) return [] as string[];
        const out: string[] = [];
        for (let k = i + 1; k < lines.length; k++) { if (/^##/.test(lines[k].trim())) break; out.push(lines[k]); }
        return out;
    };

    if (/##NTUPLES=/i.test(block)) {
        // NMR SPECTRUM / NMR FID n-tuples (Bruker / MestReNova exports)
        const rows = (k: string) => (L.get(k) || '').split(',').map((s) => s.trim());
        const names = rows('VARNAME').map((s) => s.toUpperCase());
        const firsts = rows('FIRST').map(parseFloat), lasts = rows('LAST').map(parseFloat);
        const factors = rows('FACTOR').map((s) => parseFloat(s) || 1), dims = rows('VARDIM').map((s) => parseInt(s));
        const units = rows('UNITS').map((s) => s.toUpperCase());
        const pages = block.split(/##PAGE=/i).slice(1);
        const realPg = pages.find((p) => /\(X\+\+\(R\.\.R\)\)/i.test(p));
        const imagPg = pages.find((p) => /\(X\+\+\(I\.\.I\)\)/i.test(p));
        const iR = names.findIndex((n) => n.includes('REAL') || n.includes('SPECTRUM'));
        const iI = names.findIndex((n) => n.includes('IMAG'));
        const iX = 0;
        const dataLines = (pg: string | undefined) => {
            if (!pg) return [] as string[];
            const ls = pg.split(/\r?\n/); const st = ls.findIndex((l) => /##DATA\s*TABLE=/i.test(l));
            const out: string[] = []; for (let k = st + 1; k < ls.length; k++) { if (/^##/.test(ls[k].trim())) break; out.push(ls[k]); }
            return out;
        };
        const yr = decodeXYData(dataLines(realPg)).map((v) => v * (factors[iR] || 1));
        const n = yr.length || dims[iR] || 0;
        const f = firsts[iX], l = lasts[iX];
        x = Array.from({ length: n }, (_, i) => f + (i / Math.max(1, n - 1)) * (l - f));
        if (units[iX] === 'HZ') x = x.map((v) => v / sf);
        y = yr;
        if (imagPg) yi = decodeXYData(dataLines(imagPg)).map((v) => v * (factors[iI] || 1));
        kind = 'NMR';
    } else if (/##XYDATA=/i.test(block)) {
        const xf = num(L.get('XFACTOR'), 1), yf = num(L.get('YFACTOR'), 1);
        const ys = decodeXYData(sectionAfter(/##XYDATA=/i)).map((v) => v * yf);
        const first = num(L.get('FIRSTX'), NaN), last = num(L.get('LASTX'), NaN);
        const n = ys.length;
        if (!isNaN(first) && !isNaN(last)) x = Array.from({ length: n }, (_, i) => first + (i / Math.max(1, n - 1)) * (last - first));
        else x = Array.from({ length: n }, (_, i) => i * xf);
        y = ys;
        if (kind === 'NMR' && xu === 'HZ') x = x.map((v) => v / sf);
    } else {
        // (XY..XY) point lists – XYPOINTS or PEAK TABLE
        const isPeak = /##PEAK\s*TABLE=/i.test(block) && !/##XYPOINTS=/i.test(block);
        const xf = num(L.get('XFACTOR'), 1), yf = num(L.get('YFACTOR'), 1);
        const body = sectionAfter(isPeak ? /##PEAK\s*TABLE=/i : /##XYPOINTS=/i).join(' ');
        const pairs = body.split(/[;\s]+/).filter((s) => s.includes(','));
        for (const p of pairs) { const [a, b] = p.split(',').map(parseFloat); if (!isNaN(a) && !isNaN(b)) { x.push(a * xf); y.push(b * yf); } }
        stick = isPeak || kind === 'MS';
        if (kind === 'NMR' && xu === 'HZ') x = x.map((v) => v / sf);
    }
    if (!y.length) throw new Error('JCAMP file contains no data points.');

    let X = new Float64Array(x), Y = new Float64Array(y);
    let YI = yi && yi.length === y.length ? new Float64Array(yi) : undefined;
    // NMR: store high → low ppm
    if (kind === 'NMR' && X[0] < X[X.length - 1]) { X = X.reverse(); Y = Y.reverse(); if (YI) YI = YI.reverse(); }
    const s = makeSpectrum(kind, X, Y, { title, format: 'JCAMP-DX', stick, yi: YI });
    if (kind === 'NMR') { s.sf = sf; s.nucleus = nucleus; s.solvent = solvent || 'Unknown'; }
    if (kind === 'IR') {
        const ab = yu.includes('ABSORB');
        s.yLabel = ab ? 'Absorbance' : yu.includes('TRANSMIT') ? 'Transmittance (%)' : 'Intensity';
        s.peaksDown = !ab;
        if (s.peaksDown) { let mx = 0; for (let i = 0; i < Y.length; i++) mx = Math.max(mx, Y[i]); if (mx <= 1.5) { for (let i = 0; i < Y.length; i++) Y[i] *= 100; } }
    }
    if (kind === 'MS') { s.stick = true; normalizeMax(s.y, 100); }
    if (kind === 'UVVIS' && yu.includes('TRANSMIT')) s.yLabel = 'Transmittance (%)';
    const meta: [string, string][] = [['Title', title], ['Format', 'JCAMP-DX ' + (L.get('JCAMPDX') || '')], ['Data type', L.get('DATATYPE') || '—'],
        ['Points', String(Y.length)], ['X units', xu || '—'], ['Y units', yu || '—']];
    for (const [k, label] of [['ORIGIN', 'Origin'], ['OWNER', 'Owner'], ['LONGDATE', 'Date'], ['DATE', 'Date'], ['SPECTROMETER/DATASYSTEM', 'Instrument'], ['SPECTROMETERDATASYSTEM', 'Instrument'], ['SAMPLINGPROCEDURE', 'Sampling'], ['MOLFORM', 'Formula'], ['CASNAME', 'Name'], ['RESOLUTION', 'Resolution']]) {
        const v = L.get(k); if (v && !meta.some((m) => m[0] === label)) meta.push([label, v]);
    }
    if (kind === 'NMR') {
        const q = commentedParams(block);
        const add = (label: string, v: string | undefined, unit = '') => { if (v) meta.push([label, v + unit]); };
        add('Pulse program', q.get('PULPROG')); add('Number of scans', q.get('NS')); add('Relaxation delay (D1)', (q.get('D') || '').split(' ')[1], ' s');
        add('Pulse width (P1)', (q.get('P') || '').split(' ')[1], ' µs'); add('Receiver gain', q.get('RG')); add('Acquired points (TD)', q.get('TD'));
        add('Raw data', block.match(/\(acqus,\s*ASCII,\s*([^,]+),/)?.[1].trim());
        const ints = [...block.matchAll(/^\(\s*([-\d.Ee+]+)\s*,\s*([-\d.Ee+]+)\s*,\s*([-\d.Ee+]+)\s*\)\s*$/gm)].map((g) => [parseFloat(g[1]), parseFloat(g[2]), parseFloat(g[3])] as [number, number, number]);
        const kit = L.get('$NMRKIT/JSON');
        if (ints.length || kit) s.attached = { integrals: ints.length ? ints : undefined, nmrkit: kit };
    }
    if (kind === 'NMR') meta.push(['Nucleus', s.nucleus || ''], ['Frequency', `${sf.toFixed(2)} MHz`], ['Solvent', s.solvent || '']);
    s.meta = meta;
    return s;
}

function normalizeMax(y: Float64Array, to: number) {
    let mx = 0; for (let i = 0; i < y.length; i++) mx = Math.max(mx, y[i]);
    if (mx > 0) for (let i = 0; i < y.length; i++) y[i] = (y[i] / mx) * to;
}

// ── delimited text (CSV / TSV / XY / DAT / CV exports) ───────
export function parseDelimited(text: string, fileName: string): Spectrum {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n');
    const sample = lines.filter((l) => l.trim()).slice(0, 200).join('\n');
    const semi = (sample.match(/;/g) || []).length, tabs = (sample.match(/\t/g) || []).length;
    const delim: RegExp = tabs > 0 && tabs >= semi ? /\t/ : semi > 0 ? /;/ : /\d\s*,\s*[-+.\d]/.test(sample) ? /,/ : /\s+/;
    const decimalComma = semi > 0 && /\d,\d/.test(sample) && delim.source === ';';
    const header: string[] = []; const rows: number[][] = [];
    let scanRate: number | undefined;
    for (const l of lines) {
        const t = l.trim(); if (!t) continue;
        const sr = t.match(/scan\s*rate[^=:\d]*[=:]?\s*([\d.]+)/i); if (sr) scanRate = parseFloat(sr[1]);
        const cells = t.split(delim).map((c) => c.trim()).filter((c, i, a) => c !== '' || a.length < 3);
        const nums = cells.map((c) => parseFloat(decimalComma ? c.replace(',', '.') : c));
        const numeric = nums.filter((v) => !isNaN(v)).length;
        if (numeric >= 2 && numeric >= cells.length * 0.6) rows.push(nums);
        else if (!rows.length) header.push(t);
    }
    if (rows.length < 2) throw new Error('No numeric two-column data found.');
    const head = (header[header.length - 1] || '').split(delim).map((s) => s.trim().toLowerCase());
    const all = header.join(' ').toLowerCase() + ' ' + fileName.toLowerCase();

    let xi = 0, yi = 1;
    const col = (re: RegExp) => head.findIndex((h) => re.test(h));
    let kind: SpecKind = 'XY';
    if (/retention|\brt\b|time\s*[(/[]?\s*min|minutes|chromat|hplc|uplc|\bgc\b|lc-?ms|\bmau\b|\btic\b|\bdad\b/.test(all) && !/potential/.test(all)) kind = 'CHROM';
    else if (/potential|volt|\be\s*\/?\s*\(?v|we\(\d\)|current/.test(all)) kind = 'CV';
    else if (/raman/.test(all)) kind = 'RAMAN';
    else if (/wavenumber|cm-1|cm\^-1|cm⁻¹|1\/cm|ftir|\bir\b|atr/.test(all)) kind = 'IR';
    else if (/m\/z|mass/.test(all)) kind = 'MS';
    else if (/2.?theta|2θ|xrd|diffract/.test(all)) kind = 'XRD';
    else if (/wavelength|\bnm\b|absorb|uv|vis/.test(all)) kind = 'UVVIS';
    else if (/ppm|nmr/.test(all)) kind = 'NMR';

    if (kind === 'CV') {
        const cx = col(/potential applied|potential|^e\b|volt/); const cy = col(/we\(\d\)\.current|current|^i\b/);
        if (cx >= 0) xi = cx; if (cy >= 0 && cy !== xi) yi = cy;
    }
    const X: number[] = [], Y: number[] = [];
    for (const r of rows) { const a = r[xi], b = r[yi]; if (!isNaN(a) && !isNaN(b)) { X.push(a); Y.push(b); } }
    const xs = new Float64Array(X), ys = new Float64Array(Y);

    if (kind === 'XY') {
        // infer from data shape
        let mn = Infinity, mx = -Infinity; for (let i = 0; i < Math.min(5000, X.length); i++) { mn = Math.min(mn, X[i]); mx = Math.max(mx, X[i]); }
        if (!isMonotonic(xs) && mx - mn < 10) kind = 'CV';
        else if (mn >= 350 && mx <= 4500 && mx - mn > 1000) kind = 'IR';
        else if (mn >= 150 && mx <= 1200 && mx - mn > 50) kind = 'UVVIS';
        else if (mn >= 2 && mx <= 120 && xs.length > 500) kind = 'XRD';
    }
    const s = makeSpectrum(kind, xs, ys, { title: fileName, format: 'Delimited text' });
    if (head.length > Math.max(xi, yi) && head[xi] && head[yi]) {
        const orig = (header[header.length - 1] || '').split(delim).map((q) => q.trim());
        if (kind === 'XY' || kind === 'UVVIS' || kind === 'XRD') { s.xLabel = orig[xi] || s.xLabel; s.yLabel = orig[yi] || s.yLabel; }
    }
    if (kind === 'IR') {
        const ab = /absorb/.test(all);
        s.peaksDown = !ab; s.yLabel = ab ? 'Absorbance' : /transm|%t/.test(all) ? 'Transmittance (%)' : 'Intensity';
        if (!ab && !/transm|%t/.test(all)) { // guess: values near 100 with dips → transmittance
            let mean = 0; for (let i = 0; i < ys.length; i++) mean += ys[i]; mean /= ys.length;
            s.peaksDown = mean > 40 && mean < 110; if (s.peaksDown) s.yLabel = 'Transmittance (%)';
        }
    }
    if (kind === 'MS') { s.stick = xs.length < 3000; normalizeMax(s.y, 100); }
    if (kind === 'NMR') { s.sf = 400; s.nucleus = '1H'; s.solvent = 'Unknown'; if (xs[0] < xs[xs.length - 1]) { s.x = xs.reverse(); s.y = ys.reverse(); } }
    if (kind === 'CV') s.cycleBreaks = cvBreaks(xs);
    if (kind === 'CHROM') {
        const orig = (header[header.length - 1] || '').split(delim).map((q) => q.trim().replace(/^["']|["']$/g, ''));
        const ncol = Math.max(...rows.slice(0, 50).map((r) => r.length));
        const ch: { name: string; y: Float64Array }[] = [];
        for (let c = 1; c < ncol; c++) {
            const y = new Float64Array(rows.length); let ok = 0;
            rows.forEach((r, i) => { const v = r[c]; if (!isNaN(v)) { y[i] = v; ok++; } });
            if (ok > rows.length * 0.8) ch.push({ name: orig[c] || `Trace ${c}`, y });
        }
        if (ch.length) { s.channels = ch; s.y = ch[0].y; s.x = new Float64Array(rows.map((r) => r[0])); }
        s.yLabel = /mau/i.test(all) ? 'Absorbance (mAU)' : ch[0]?.name || 'Intensity';
        if (/sec|\(s\)/i.test(orig[0] || '') && !/min/i.test(orig[0] || '')) { s.x = s.x.map((v) => v / 60); }
    }
    s.meta = [['File', fileName], ['Format', 'Delimited text'], ['Detected type', kind], ['Points', String(xs.length)]];
    if (s.channels) s.meta.push(['Traces', s.channels.map((c) => c.name).join(', ')]);
    if (scanRate) s.meta.push(['Scan rate', `${scanRate} V/s`]);
    if (header.length) s.meta.push(['Header', header.slice(-3).join(' | ').substring(0, 160)]);
    return s;
}

export function cvBreaks(xs: Float64Array): number[] {
    const breaks = [0]; let dir = 0; const n = xs.length;
    let mn = Infinity, mx = -Infinity; for (let i = 0; i < n; i++) { mn = Math.min(mn, xs[i]); mx = Math.max(mx, xs[i]); }
    const tol = (mx - mn) * 1e-4;
    let anchor = xs[0];
    for (let i = 1; i < n; i++) {
        const d = xs[i] - anchor;
        if (Math.abs(d) <= tol) continue;
        const s = Math.sign(d);
        if (dir !== 0 && s !== dir) breaks.push(i - 1);
        dir = s; anchor = xs[i];
    }
    breaks.push(n);
    return breaks;
}

// ── Thermo Galactic SPC (new LSB format) ─────────────────────
const SPC_X: Record<number, [SpecKind, string]> = {
    1: ['IR', 'Wavenumber (cm⁻¹)'], 2: ['IR', 'Wavelength (µm)'], 3: ['UVVIS', 'Wavelength (nm)'], 9: ['MS', 'm/z'],
    10: ['NMR', 'Chemical shift (ppm)'], 13: ['RAMAN', 'Raman shift (cm⁻¹)'], 18: ['XRD', '2θ (°)'],
};
const SPC_Y: Record<number, string> = { 2: 'Absorbance', 3: 'Kubelka-Munk', 4: 'Counts', 5: 'Volts', 10: 'log(1/R)', 11: 'Percent', 12: 'Intensity', 13: 'Relative intensity', 128: 'Transmittance (%)', 129: 'Reflectance', 131: 'Emission' };

export function parseSPC(buf: ArrayBuffer, fileName: string): Spectrum {
    const dv = new DataView(buf);
    const flags = dv.getUint8(0), ver = dv.getUint8(1);
    if (ver !== 0x4b) throw new Error(ver === 0x4d ? 'Old-format (pre-1996) SPC files are not supported.' : 'Unsupported SPC variant (big-endian or unknown).');
    const fexp = dv.getInt8(3);
    const npts = dv.getInt32(4, true);
    const first = dv.getFloat64(8, true), last = dv.getFloat64(16, true);
    const nsub = dv.getInt32(24, true);
    const xtype = dv.getUint8(28), ytype = dv.getUint8(29);
    const txt = (o: number, l: number) => new TextDecoder('latin1').decode(new Uint8Array(buf, o, l)).replace(/\0.*$/s, '').trim();
    const comment = txt(88, 130), source = txt(45, 9);
    const TXVALS = 0x80, TXYXYS = 0x40, TSPREC = 0x01;
    if (flags & TXYXYS) throw new Error('Multi-file XY SPC is not supported yet.');
    let off = 512;
    const x = new Float64Array(npts);
    if (flags & TXVALS) { for (let i = 0; i < npts; i++) x[i] = dv.getFloat32(off + i * 4, true); off += npts * 4; }
    else for (let i = 0; i < npts; i++) x[i] = first + (i / Math.max(1, npts - 1)) * (last - first);
    // first subfile
    const subexp = dv.getInt8(off + 1);
    off += 32;
    const y = new Float64Array(npts);
    const e = subexp !== 0 || nsub > 1 ? subexp : fexp;
    if (e === -128) for (let i = 0; i < npts; i++) y[i] = dv.getFloat32(off + i * 4, true);
    else if (flags & TSPREC) for (let i = 0; i < npts; i++) y[i] = dv.getInt16(off + i * 2, true) * Math.pow(2, e - 16);
    else for (let i = 0; i < npts; i++) {
        // integer is stored with word order swapped in some writers; standard: plain int32 LE
        y[i] = dv.getInt32(off + i * 4, true) * Math.pow(2, e - 32);
    }
    const [kind, xLabel] = SPC_X[xtype] || ['XY', 'x'];
    const s = makeSpectrum(kind, x, y, { title: fileName, format: 'Galactic SPC', xLabel });
    s.yLabel = SPC_Y[ytype] || s.yLabel;
    if (kind === 'IR') s.peaksDown = ytype === 128;
    if (kind === 'NMR') { s.sf = 400; s.nucleus = '1H'; s.solvent = 'Unknown'; if (x[0] < x[npts - 1]) { s.x = x.reverse(); s.y = y.reverse(); } }
    s.meta = [['File', fileName], ['Format', 'Galactic SPC (new)'], ['Points', String(npts)], ['Subfiles', String(nsub)], ['Source', source || '—'], ['Comment', comment || '—']];
    return s;
}
