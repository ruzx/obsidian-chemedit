// JCAMP-DX reader for embedded spectra (attachments in experiment notes).
// Same decoder as the Spectra page (pwa/src/spec/parsers.ts), without its dependencies.

export type MiniKind = 'NMR' | 'IR' | 'RAMAN' | 'UVVIS' | 'MS' | 'XRD' | 'CV' | 'CHROM' | 'XY';
type SpecKind = MiniKind;
export interface MiniSpectrum {
    kind: MiniKind; title: string; x: Float64Array; y: Float64Array; stick: boolean;
    xLabel: string; yLabel: string; peaksDown: boolean; meta: [string, string][];
    sf?: number; nucleus?: string; solvent?: string;
}

function xLabelFor(kind: MiniKind, xu: string): string {
    if (kind === 'NMR') return 'δ (ppm)';
    if (kind === 'IR' || kind === 'RAMAN') return 'Wavenumber (cm⁻¹)';
    if (kind === 'UVVIS') return 'Wavelength (nm)';
    if (kind === 'MS') return 'm/z';
    if (kind === 'XRD') return '2θ (°)';
    return xu ? xu.toLowerCase() : 'x';
}

// ── JCAMP-DX ─────────────────────────────────────────────────
type Tok = { t: 'abs' | 'dif' | 'dup'; v: number };

const SQZ: Record<string, number> = { '@': 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9, a: -1, b: -2, c: -3, d: -4, e: -5, f: -6, g: -7, h: -8, i: -9 };
const DIF: Record<string, number> = { '%': 0, J: 1, K: 2, L: 3, M: 4, N: 5, O: 6, P: 7, Q: 8, R: 9, j: -1, k: -2, l: -3, m: -4, n: -5, o: -6, p: -7, q: -8, r: -9 };
const DUP: Record<string, number> = { S: 1, T: 2, U: 3, V: 4, W: 5, X: 6, Y: 7, Z: 8, s: 9 };

function tokenizeAsdf(line: string): Tok[] {
    const out: Tok[] = [];
    let i = 0; const n = line.length;
    while (i < n) {
        const ch = line[i];
        if (ch === ' ' || ch === '\t' || ch === ',' || ch === ';') { i++; continue; }
        if (ch === '$' && line[i + 1] === '$') break;
        let t: Tok['t'];
        if (/[0-9.+-]/.test(ch)) {
            t = 'abs'; let s = ch === '+' ? '' : ch; i++;
            while (i < n) {
                const c = line[i];
                if (/[0-9.]/.test(c)) { s += c; i++; }
                else if ((c === 'E' || c === 'e') && /[0-9]/.test(s.slice(-1)) && /^[+-]?[0-9]/.test(line.substring(i + 1, i + 3))) {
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
    let prevDif = false;
    for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('##')) continue;
        const toks = tokenizeAsdf(line);
        if (toks.length < 2) continue;
        const vals: number[] = [];
        let last = NaN, lastDiff = 0, lastWasDif = false;
        for (let k = 1; k < toks.length; k++) {
            const tk = toks[k];
            if (tk.t === 'abs') { last = tk.v; vals.push(last); lastWasDif = false; }
            else if (tk.t === 'dif') { last = (isNaN(last) ? (ys.length ? ys[ys.length - 1] : 0) : last) + tk.v; lastDiff = tk.v; vals.push(last); lastWasDif = true; }
            else { for (let r = 1; r < tk.v; r++) { last = lastWasDif ? last + lastDiff : last; vals.push(last); } }
        }
        if (prevDif && vals.length && ys.length && Math.abs(vals[0] - ys[ys.length - 1]) <= Math.abs(ys[ys.length - 1]) * 1e-6 + 1e-9) vals.shift();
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

export function parseJcamp(text: string): MiniSpectrum {
    const blocks = text.split(/(?=##TITLE=)/i).filter((b) => /##(XYDATA|XYPOINTS|PEAK\s*TABLE|NTUPLES|DATA\s*TABLE)=/i.test(b));
    if (!blocks.length) throw new Error('No ##XYDATA, ##XYPOINTS, ##PEAK TABLE or ##NTUPLES block found.');
    const block = blocks.find((b) => /##(XYDATA|NTUPLES)=/i.test(b)) || blocks[0];
    const L = ldrs(block);
    const title = L.get('TITLE') || 'JCAMP-DX';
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
    if (kind === 'NMR' && X[0] < X[X.length - 1]) { X = X.reverse(); Y = Y.reverse(); if (YI) YI = YI.reverse(); }
    void YI;
    const s: MiniSpectrum = { kind, title, x: X, y: Y, stick, xLabel: xLabelFor(kind, xu), yLabel: 'Intensity', peaksDown: false, meta: [] };
    if (kind === 'NMR') { s.sf = sf; s.nucleus = nucleus; s.solvent = solvent || 'Unknown'; }
    if (kind === 'IR') {
        const ab = yu.includes('ABSORB');
        s.yLabel = ab ? 'Absorbance' : yu.includes('TRANSMIT') ? 'Transmittance (%)' : 'Intensity';
        s.peaksDown = !ab;
        if (s.peaksDown) { let mx = 0; for (let i = 0; i < Y.length; i++) mx = Math.max(mx, Y[i]); if (mx <= 1.5) { for (let i = 0; i < Y.length; i++) Y[i] *= 100; } }
    }
    if (kind === 'MS') { s.stick = true; normalizeMax(s.y, 100); }
    if (kind === 'MS') s.yLabel = 'Relative intensity (%)';
    if (kind === 'UVVIS' && yu.includes('TRANSMIT')) s.yLabel = 'Transmittance (%)';
    const meta: [string, string][] = [['Title', title], ['Format', 'JCAMP-DX ' + (L.get('JCAMPDX') || '')], ['Data type', L.get('DATATYPE') || '—'],
        ['Points', String(Y.length)], ['X units', xu || '—'], ['Y units', yu || '—']];
    for (const [k, label] of [['ORIGIN', 'Origin'], ['OWNER', 'Owner'], ['LONGDATE', 'Date'], ['DATE', 'Date'], ['SPECTROMETER/DATASYSTEM', 'Instrument'], ['SPECTROMETERDATASYSTEM', 'Instrument'], ['SAMPLINGPROCEDURE', 'Sampling'], ['MOLFORM', 'Formula'], ['CASNAME', 'Name'], ['RESOLUTION', 'Resolution']]) {
        const v = L.get(k); if (v && !meta.some((m) => m[0] === label)) meta.push([label, v]);
    }
    if (kind === 'NMR') meta.push(['Nucleus', s.nucleus || ''], ['Frequency', `${sf.toFixed(2)} MHz`], ['Solvent', s.solvent || '']);
    s.meta = meta;
    return s;
}

function normalizeMax(y: Float64Array, to: number) {
    let mx = 0; for (let i = 0; i < y.length; i++) mx = Math.max(mx, y[i]);
    if (mx > 0) for (let i = 0; i < y.length; i++) y[i] = (y[i] / mx) * to;
}
