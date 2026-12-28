// ─────────────────────────────────────────────────────────────
//  Vendor NMR datasets: Bruker (fid / 1r / 1i) and Varian/Agilent
// ─────────────────────────────────────────────────────────────
import { FidData, Spectrum } from './types';
import { FileSource, baseName, dirName, joinPath } from './source';
import { makeSpectrum } from './parsers';

export function brukerParams(text: string): Map<string, string> {
    const m = new Map<string, string>();
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const r = lines[i].match(/^##\$?([^=]+)=\s*(.*)$/);
        if (!r) continue;
        let v = r[2].trim();
        if (/^\(\d+\.\.\d+\)$/.test(v)) {
            const vals: string[] = [];
            while (i + 1 < lines.length && !lines[i + 1].startsWith('##')) vals.push(...lines[++i].trim().split(/\s+/));
            v = vals.join(' ');
        }
        m.set(r[1].trim().toUpperCase(), v.replace(/^<|>$/g, ''));
    }
    return m;
}
const pnum = (m: Map<string, string>, k: string, d = 0) => { const v = parseFloat((m.get(k) || '').split(' ')[0]); return isNaN(v) ? d : v; };
const parr = (m: Map<string, string>, k: string, i: number) => { const v = parseFloat((m.get(k) || '').split(' ')[i]); return isNaN(v) ? NaN : v; };

// digital-filter group delay for old DSPFVS 10–12 (nmrglue table)
const DSP: Record<number, Record<number, number>> = {
    10: { 2: 44.75, 3: 33.5, 4: 66.625, 6: 59.0833, 8: 68.5625, 12: 60.375, 16: 69.5313, 24: 61.0208, 32: 70.0156, 48: 61.3438, 64: 70.2578, 96: 61.5052, 128: 70.3789, 192: 61.5859, 256: 70.4395, 384: 61.6263, 512: 70.4697, 768: 61.6465, 1024: 70.4849, 1536: 61.6566, 2048: 70.4924 },
    11: { 2: 46, 3: 36.5, 4: 48, 6: 50.1667, 8: 53.25, 12: 69.5, 16: 72.25, 24: 70.1667, 32: 72.75, 48: 70.5, 64: 73, 96: 70.6667, 128: 72.5, 192: 71.3333, 256: 72.25, 384: 71.6667, 512: 72.125, 768: 71.8333, 1024: 72.0625, 1536: 71.9167, 2048: 72.0313 },
    12: { 2: 46, 3: 36.5, 4: 48, 6: 50.1667, 8: 53.25, 12: 69.5, 16: 71.625, 24: 70.1667, 32: 72.125, 48: 70.5, 64: 72.375, 96: 70.6667, 128: 72.5, 192: 71.3333, 256: 72.25, 384: 71.6667, 512: 72.125, 768: 71.8333, 1024: 72.0625, 1536: 71.9167, 2048: 72.0313 },
};

/** Locate a Bruker experiment folder (containing acqus) or Varian folder (procpar + fid). */
export async function findNmrDataset(src: FileSource, path: string): Promise<{ dir: string; vendor: 'bruker' | 'varian' } | null> {
    const check = async (d: string) => {
        if (await src.exists(joinPath(d, 'acqus'))) return 'bruker' as const;
        if (await src.exists(joinPath(d, 'procpar')) && await src.exists(joinPath(d, 'fid'))) return 'varian' as const;
        return null;
    };
    const isDir = await src.isFolder(path).catch(() => false);
    if (isDir || !path) {
        let level = [path];
        for (let depth = 0; depth < 5 && level.length; depth++) {
            for (const d of level) { const v = await check(d); if (v) return { dir: d, vendor: v }; }
            const next: string[] = [];
            for (const d of level) {
                const l = await src.list(d).catch(() => ({ files: [], folders: [] as string[] }));
                next.push(...l.folders.filter((f) => !/(^|\/)(pdata|\.git)$/.test(f)).sort((a, b) => (parseInt(baseName(a)) || 1e9) - (parseInt(baseName(b)) || 1e9)));
            }
            level = next;
        }
    }
    let cur = isDir ? path : dirName(path);
    for (let i = 0; i < 5; i++) {
        const v = await check(cur); if (v) return { dir: cur, vendor: v };
        if (!cur) break;
        cur = dirName(cur);
    }
    return null;
}

export async function loadBruker(src: FileSource, dir: string, pdata: string, preferFid: boolean): Promise<Spectrum> {
    const acqus = brukerParams(await src.read(joinPath(dir, 'acqus')));
    if (await src.exists(joinPath(dir, 'ser')) && !(await src.exists(joinPath(dir, 'fid')))) throw new Error('2D Bruker datasets (ser) are not supported yet.');
    const pdir = joinPath(dir, pdata.replace(/^\/+|\/+$/g, ''));
    const has1r = await src.exists(joinPath(pdir, '1r'));
    const hasFid = await src.exists(joinPath(dir, 'fid'));
    if (!has1r && !hasFid) throw new Error(`No 1r or fid found in ${dir}`);

    const nucleus = acqus.get('NUC1') || '1H';
    const solvent = acqus.get('SOLVENT') || 'Unknown';
    const sfo1 = pnum(acqus, 'SFO1'), bf1 = pnum(acqus, 'BF1', sfo1), swh = pnum(acqus, 'SW_H');
    const procs = await src.exists(joinPath(pdir, 'procs')) ? brukerParams(await src.read(joinPath(pdir, 'procs'))) : new Map<string, string>();
    const sf = pnum(procs, 'SF', bf1);

    let fid: FidData | undefined;
    if (hasFid) {
        const buf = await src.readBinary(joinPath(dir, 'fid'));
        const dv = new DataView(buf);
        const le = pnum(acqus, 'BYTORDA') === 0;
        const dbl = pnum(acqus, 'DTYPA') === 2;
        const bytes = dbl ? 8 : 4;
        const td = Math.min(pnum(acqus, 'TD') || buf.byteLength / bytes, Math.floor(buf.byteLength / bytes));
        const np = Math.floor(td / 2);
        const re = new Float64Array(np), im = new Float64Array(np);
        for (let i = 0; i < np; i++) {
            re[i] = dbl ? dv.getFloat64(2 * i * 8, le) : dv.getInt32(2 * i * 4, le);
            im[i] = dbl ? dv.getFloat64((2 * i + 1) * 8, le) : dv.getInt32((2 * i + 1) * 4, le);
        }
        let grpdly = pnum(acqus, 'GRPDLY', -1);
        if (grpdly < 0) { const v = pnum(acqus, 'DSPFVS'), dec = pnum(acqus, 'DECIM'); grpdly = (DSP[v] && DSP[v][dec]) || 0; }
        fid = { re, im, swHz: swh, sfo1, sf, grpdly };
    }

    let x = new Float64Array(0), y = new Float64Array(0), yi: Float64Array | undefined;
    let format = 'Bruker FID';
    if (has1r) {
        const read = async (name: string) => {
            const buf = await src.readBinary(joinPath(pdir, name));
            const dv = new DataView(buf);
            const le = pnum(procs, 'BYTORDP') === 0;
            const dbl = pnum(procs, 'DTYPP') === 2;
            const bytes = dbl ? 8 : 4;
            const si = Math.min(pnum(procs, 'SI') || buf.byteLength / bytes, Math.floor(buf.byteLength / bytes));
            const scale = Math.pow(2, pnum(procs, 'NC_PROC'));
            const out = new Float64Array(si);
            for (let i = 0; i < si; i++) out[i] = (dbl ? dv.getFloat64(i * 8, le) : dv.getInt32(i * 4, le)) * scale;
            return out;
        };
        y = await read('1r');
        if (await src.exists(joinPath(pdir, '1i'))) { const t = await read('1i'); if (t.length === y.length) yi = t; }
        const off = pnum(procs, 'OFFSET');
        let swp = pnum(procs, 'SW_P');
        if (!swp || swp > 1e6) swp = swh;
        const n = y.length; x = new Float64Array(n);
        for (let i = 0; i < n; i++) x[i] = off - (i * swp) / sf / n;
        format = 'Bruker processed (1r' + (yi ? '/1i' : '') + ')';
    }
    let title = baseName(dirName(dir) || dir) + ' / ' + baseName(dir);
    if (await src.exists(joinPath(pdir, 'title'))) { const t = (await src.read(joinPath(pdir, 'title'))).trim().split(/\r?\n/)[0]; if (t) title = t; }

    const s = makeSpectrum('NMR', x, y, { title, format, yi, fid, nucleus, solvent, sf });
    const date = pnum(acqus, 'DATE');
    const meta: [string, string][] = [
        ['Dataset', dir], ['Format', format + (hasFid ? ' + FID' : '')], ['Pulse program', acqus.get('PULPROG') || '—'],
        ['Nucleus', nucleus], ['Solvent', solvent], ['Spectrometer frequency', `${sfo1.toFixed(4)} MHz`],
        ['Spectral width', `${swh.toFixed(1)} Hz (${(swh / sf).toFixed(2)} ppm)`], ['Number of scans', String(pnum(acqus, 'NS'))],
        ['Dummy scans', String(pnum(acqus, 'DS'))], ['Acquired points (TD)', String(pnum(acqus, 'TD'))],
        ['Acquisition time', `${(pnum(acqus, 'TD') / 2 / (swh || 1)).toFixed(3)} s`],
        ['Relaxation delay (D1)', isNaN(parr(acqus, 'D', 1)) ? '—' : `${parr(acqus, 'D', 1)} s`],
        ['Pulse width (P1)', isNaN(parr(acqus, 'P', 1)) ? '—' : `${parr(acqus, 'P', 1)} µs`],
        ['Receiver gain', String(pnum(acqus, 'RG'))], ['Temperature', `${pnum(acqus, 'TE').toFixed(1)} K`],
        ['Instrument', acqus.get('INSTRUM') || '—'], ['Probe', acqus.get('PROBHD') || '—'],
        ['Acquisition date', date ? new Date(date * 1000).toLocaleString() : '—'],
    ];
    if (has1r) meta.push(['Processed size (SI)', String(y.length)], ['LB (procs)', `${pnum(procs, 'LB')} Hz`], ['PHC0 / PHC1', `${pnum(procs, 'PHC0').toFixed(1)}° / ${pnum(procs, 'PHC1').toFixed(1)}°`]);
    s.meta = meta;
    if (!has1r || preferFid) { s.format = has1r ? format : 'Bruker FID'; }
    return s;
}

export function parseProcpar(text: string): Map<string, string[]> {
    const m = new Map<string, string[]>();
    const lines = text.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
        const parts = lines[i].trim().split(/\s+/);
        if (parts.length >= 11 && /^[A-Za-z_]/.test(parts[0])) {
            const name = parts[0], basic = parts[2];
            i++;
            const vline = (lines[i] || '').trim();
            const cnt = parseInt(vline);
            let vals: string[] = [];
            if (basic === '2') {
                const strs: string[] = [];
                let rest = vline.replace(/^\d+\s*/, '');
                let k = 0;
                while (k < cnt) {
                    const q = rest.match(/^"((?:[^"\\]|\\.)*)"/);
                    if (q) strs.push(q[1]); else strs.push(rest);
                    k++;
                    if (k < cnt) { i++; rest = (lines[i] || '').trim(); }
                }
                vals = strs;
            } else vals = vline.split(/\s+/).slice(1);
            m.set(name, vals);
            i += 2;
            continue;
        }
        i++;
    }
    return m;
}

export async function loadVarian(src: FileSource, dir: string): Promise<Spectrum> {
    const pp = parseProcpar(await src.read(joinPath(dir, 'procpar')));
    const g = (k: string, d = 0) => { const v = parseFloat((pp.get(k) || [])[0]); return isNaN(v) ? d : v; };
    const gs = (k: string) => (pp.get(k) || [''])[0];
    const buf = await src.readBinary(joinPath(dir, 'fid'));
    const dv = new DataView(buf);
    const npTot = dv.getInt32(8, false), ebytes = dv.getInt32(12, false), status = dv.getInt16(26, false), nbh = dv.getInt32(28, false);
    const isFloat = (status & 0x8) !== 0, is32 = ebytes === 4;
    let off = 32 + 28 * Math.max(1, nbh);
    const np = Math.floor(npTot / 2);
    const re = new Float64Array(np), im = new Float64Array(np);
    const rd = (o: number) => isFloat ? dv.getFloat32(o, false) : is32 ? dv.getInt32(o, false) : dv.getInt16(o, false);
    for (let i = 0; i < np; i++) { re[i] = rd(off); off += ebytes; im[i] = rd(off); off += ebytes; }
    const sw = g('sw'), sfrq = g('sfrq', 400), rfl = g('rfl'), rfp = g('rfp');
    const sfo1 = sfrq + (sw / 2 + rfp - rfl) / 1e6;
    const fid: FidData = { re, im, swHz: sw, sfo1, sf: sfrq, grpdly: 0 };
    const nucleus = gs('tn') || '1H';
    const s = makeSpectrum('NMR', new Float64Array(0), new Float64Array(0), {
        title: baseName(dir).replace(/\.fid$/i, ''), format: 'Varian/Agilent FID (beta)', fid,
        nucleus, solvent: gs('solvent') || 'Unknown', sf: sfrq,
    });
    s.meta = [['Dataset', dir], ['Format', 'Varian/Agilent VnmrJ FID'], ['Sequence', gs('seqfil') || '—'], ['Nucleus', nucleus],
        ['Solvent', s.solvent || ''], ['Frequency', `${sfrq.toFixed(4)} MHz`], ['Spectral width', `${sw.toFixed(1)} Hz`],
        ['Scans', String(g('nt'))], ['Complex points', String(np)], ['Temperature', `${g('temp')} °C`], ['Date', gs('date') || '—']];
    return s;
}
