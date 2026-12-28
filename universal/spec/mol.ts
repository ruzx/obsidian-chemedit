// ─────────────────────────────────────────────────────────────
//  Minimal molecular graph for prediction/assignment: SMILES / molfile reading, rings,
//  aromaticity, symmetry classes, formula, 2D fallback layout.
// ─────────────────────────────────────────────────────────────

export interface Atom { el: string; charge: number; h: number; arom: boolean; x: number; y: number; ring: boolean; iso: number; }
export interface Bond { a: number; b: number; order: number; arom: boolean; ring: boolean; }
export interface Mol {
    atoms: Atom[]; bonds: Bond[];
    adj: { n: number; b: number }[][];
    rings: number[][];
    sym: number[];
    hasCoords: boolean;
}

const VALENCE: Record<string, number[]> = { B: [3], C: [4], N: [3, 5], O: [2], P: [3, 5], S: [2, 4, 6], F: [1], Cl: [1], Br: [1], I: [1], Si: [4], Se: [2] };

function newAtom(el: string, arom = false): Atom { return { el, charge: 0, h: -1, arom, x: 0, y: 0, ring: false, iso: 0 }; }

export function parseSmiles(smi: string): Mol {
    const s = smi.trim().split(/\s+/)[0];
    if (!s) throw new Error('Empty SMILES');
    const atoms: Atom[] = [], bonds: Bond[] = [];
    const stack: number[] = []; const ringOpen = new Map<number, { a: number; order: number }>();
    let prev = -1, pendingOrder = 0, i = 0;
    const addBond = (a: number, b: number, order: number) => {
        const ar = order === 0 && atoms[a].arom && atoms[b].arom;
        bonds.push({ a, b, order: order || (ar ? 4 : 1), arom: order === 4 || ar, ring: false });
    };
    while (i < s.length) {
        const c = s[i];
        if (c === '(') { stack.push(prev); i++; continue; }
        if (c === ')') { prev = stack.pop() ?? -1; i++; continue; }
        if ('-=#$:/\\'.includes(c)) { pendingOrder = c === '=' ? 2 : c === '#' ? 3 : c === '$' ? 4 : c === ':' ? 4 : 1; if (c === '/' || c === '\\' || c === '-') pendingOrder = 1; i++; continue; }
        if (c === '.') { prev = -1; i++; continue; }
        if (/[0-9%]/.test(c)) {
            let n: number;
            if (c === '%') { n = parseInt(s.substring(i + 1, i + 3)); i += 3; } else { n = parseInt(c); i++; }
            const o = ringOpen.get(n);
            if (o) { addBond(o.a, prev, pendingOrder || o.order); ringOpen.delete(n); }
            else ringOpen.set(n, { a: prev, order: pendingOrder });
            pendingOrder = 0; continue;
        }
        let atom: Atom | null = null;
        if (c === '[') {
            const end = s.indexOf(']', i); if (end < 0) throw new Error('Unclosed [ in SMILES');
            const body = s.substring(i + 1, end);
            const m = body.match(/^(\d*)(Cl|Br|Si|Se|se|as|Na|Li|K|Mg|Zn|Cu|Pd|Pt|Fe|Sn|B|C|N|O|P|S|F|I|H|b|c|n|o|p|s|\*)(@*)(H\d*)?([+-]\d*|[+-]+)?/);
            if (!m) throw new Error(`Cannot read atom [${body}]`);
            const sym = m[2];
            atom = newAtom(sym.length === 1 || sym === 'se' || sym === 'as' ? (sym[0].toUpperCase() + sym.substring(1)) : sym, /^[a-z]/.test(sym));
            atom.iso = m[1] ? parseInt(m[1]) : 0;
            atom.h = m[4] ? (m[4].length > 1 ? parseInt(m[4].substring(1)) : 1) : 0;
            if (m[5]) { const sg = m[5][0] === '+' ? 1 : -1; const d = m[5].substring(1); atom.charge = sg * (/^\d+$/.test(d) ? parseInt(d) : m[5].length); }
            i = end + 1;
        } else {
            const two = s.substring(i, i + 2);
            if (two === 'Cl' || two === 'Br') { atom = newAtom(two); i += 2; }
            else if (/[BCNOPSFI]/.test(c)) { atom = newAtom(c); i++; }
            else if (/[bcnops]/.test(c)) { atom = newAtom(c.toUpperCase(), true); i++; }
            else if (c === '*') { atom = newAtom('C'); i++; }
            else throw new Error(`Unexpected character “${c}” in SMILES`);
        }
        atoms.push(atom);
        const idx = atoms.length - 1;
        if (prev >= 0) addBond(prev, idx, pendingOrder);
        pendingOrder = 0; prev = idx;
    }
    if (ringOpen.size) throw new Error('Unclosed ring bond in SMILES');
    return finish(atoms, bonds, false);
}

export function parseMolfile(text: string): Mol {
    const L = text.replace(/\r/g, '').split('\n');
    const atoms: Atom[] = [], bonds: Bond[] = [];
    const ci = L.findIndex((l) => /V2000|V3000/.test(l));
    if (ci < 0) throw new Error('Not a molfile');
    if (/V3000/.test(L[ci])) {
        let mode = '';
        for (const l of L) {
            const t = l.replace(/^M {2}V30 /, '').trim();
            if (/^BEGIN ATOM/.test(t)) { mode = 'a'; continue; } if (/^BEGIN BOND/.test(t)) { mode = 'b'; continue; }
            if (/^END/.test(t)) { mode = ''; continue; }
            if (!l.startsWith('M  V30')) continue;
            const p = t.split(/\s+/);
            if (mode === 'a') { const a = newAtom(p[1]); a.x = +p[2]; a.y = +p[3]; const ch = t.match(/CHG=(-?\d+)/); if (ch) a.charge = +ch[1]; atoms.push(a); }
            if (mode === 'b') { const o = +p[1]; bonds.push({ a: +p[2] - 1, b: +p[3] - 1, order: o, arom: o === 4, ring: false }); }
        }
    } else {
        const na = parseInt(L[ci].substring(0, 3)), nb = parseInt(L[ci].substring(3, 6));
        for (let k = 0; k < na; k++) {
            const l = L[ci + 1 + k];
            const a = newAtom(l.substring(31, 34).trim());
            a.x = parseFloat(l.substring(0, 10)); a.y = parseFloat(l.substring(10, 20));
            const cc = parseInt(l.substring(36, 39)) || 0; if (cc) a.charge = 4 - cc;
            atoms.push(a);
        }
        for (let k = 0; k < nb; k++) {
            const l = L[ci + 1 + na + k];
            const o = parseInt(l.substring(6, 9));
            bonds.push({ a: parseInt(l.substring(0, 3)) - 1, b: parseInt(l.substring(3, 6)) - 1, order: o, arom: o === 4, ring: false });
        }
        for (const l of L) if (l.startsWith('M  CHG')) {
            const p = l.substring(6).trim().split(/\s+/).map(Number);
            for (let k = 1; k + 1 < p.length; k += 2) atoms[p[k] - 1].charge = p[k + 1];
        }
    }
    const keep = atoms.map((a, k) => a.el !== 'H' || !bonds.some((b) => b.a === k || b.b === k));
    const map: number[] = []; const out: Atom[] = [];
    atoms.forEach((a, k) => { if (keep[k]) { map[k] = out.length; out.push(a); } });
    const extraH = new Array<number>(out.length).fill(0);
    const ob: Bond[] = [];
    for (const b of bonds) {
        if (!keep[b.a]) { extraH[map[b.b]]++; continue; }
        if (!keep[b.b]) { extraH[map[b.a]]++; continue; }
        ob.push({ ...b, a: map[b.a], b: map[b.b] });
    }
    return finish(out, ob, true, extraH);
}

export function parseAnyStructure(text: string): Mol {
    const t = text.trim();
    if (/V2000|V3000/.test(t)) return parseMolfile(t);
    const smi = t.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) || '';
    return parseSmiles(smi);
}

export function looksLikeSmiles(s: string): boolean {
    const t = s.trim();
    return t.length > 0 && t.length < 400 && !/\s/.test(t) && /^[A-Za-z0-9@+\-[\]()=#$%.:/\\*]+$/.test(t) && /[CcNnOoSs]/.test(t) && !/^\d+$/.test(t);
}

function finish(atoms: Atom[], bonds: Bond[], hasCoords: boolean, extraH?: number[]): Mol {
    const adj = atoms.map(() => [] as { n: number; b: number }[]);
    bonds.forEach((b, k) => { adj[b.a].push({ n: b.b, b: k }); adj[b.b].push({ n: b.a, b: k }); });
    const mol: Mol = { atoms, bonds, adj, rings: [], sym: [], hasCoords };
    mol.rings = findRings(mol);
    for (const r of mol.rings) for (let k = 0; k < r.length; k++) {
        atoms[r[k]].ring = true;
        const bi = bondBetween(mol, r[k], r[(k + 1) % r.length]); if (bi >= 0) bonds[bi].ring = true;
    }
    perceiveAromaticity(mol);
    atoms.forEach((a, k) => { if (a.h < 0) a.h = Math.max(implicitH(mol, k), extraH ? extraH[k] : 0); else if (extraH) a.h += extraH[k]; });
    mol.sym = symmetryClasses(mol);
    if (!hasCoords || atoms.every((a) => a.x === 0 && a.y === 0)) { layout2D(mol); mol.hasCoords = false; }
    return mol;
}

export function bondBetween(m: Mol, a: number, b: number) { const e = m.adj[a].find((q) => q.n === b); return e ? e.b : -1; }

function implicitH(m: Mol, k: number): number {
    const a = m.atoms[k]; const vals = VALENCE[a.el]; if (!vals) return 0;
    let sum = 0, nAr = 0;
    for (const e of m.adj[k]) { const b = m.bonds[e.b]; if (b.arom) nAr++; else sum += b.order; }
    sum += nAr ? nAr + 1 : 0;
    const chg = a.el === 'N' || a.el === 'P' ? a.charge : a.el === 'O' || a.el === 'S' ? a.charge : -Math.abs(a.charge);
    for (const v of vals) { const h = v + chg - sum; if (h >= 0) return h; }
    return 0;
}

function findRings(m: Mol): number[][] {
    const rings: number[][] = []; const seen = new Set<string>();
    m.bonds.forEach((bd, bi) => {
        const prev = new Map<number, number>([[bd.a, -1]]); const q = [bd.a];
        while (q.length) {
            const u = q.shift() as number; if (u === bd.b) break;
            for (const e of m.adj[u]) { if (e.b === bi || prev.has(e.n)) continue; prev.set(e.n, u); q.push(e.n); }
        }
        if (!prev.has(bd.b)) return;
        const path: number[] = []; let c = bd.b; while (c !== -1) { path.push(c); c = prev.get(c) as number; }
        if (path.length > 8) return;
        const key = [...path].sort((x, y) => x - y).join(',');
        if (!seen.has(key)) { seen.add(key); rings.push(path); }
    });
    return rings.sort((a, b) => a.length - b.length);
}

function perceiveAromaticity(m: Mol) {
    const A = m.atoms, B = m.bonds;
    const ringBonds = (r: number[]) => r.map((x, k) => bondBetween(m, x, r[(k + 1) % r.length]));
    const isAr = new Set<number>();
    for (let pass = 0; pass < 3; pass++) for (const r of m.rings) {
        const rb = ringBonds(r); if (rb.some((b) => b < 0)) continue;
        if (rb.every((b) => B[b].arom)) { r.forEach((x) => isAr.add(x)); continue; }
        if (r.length === 6) {
            const ok = r.every((x) => (A[x].el === 'C' || A[x].el === 'N') && (isAr.has(x) || m.adj[x].some((e) => B[e.b].order === 2 && r.includes(e.n))));
            if (ok) { r.forEach((x) => isAr.add(x)); rb.forEach((b) => { B[b].arom = true; }); }
        } else if (r.length === 5) {
            const dbl = rb.filter((b) => B[b].order === 2 || B[b].arom).length;
            const het = r.filter((x) => ['N', 'O', 'S'].includes(A[x].el) && !m.adj[x].some((e) => B[e.b].order === 2));
            if (dbl >= 2 && het.length >= 1) { r.forEach((x) => isAr.add(x)); rb.forEach((b) => { B[b].arom = true; }); }
        }
    }
    isAr.forEach((x) => { A[x].arom = true; });
}

function symmetryClasses(m: Mol): number[] {
    let cls = m.atoms.map((a, k) => `${a.el}|${a.charge}|${a.h}|${a.arom ? 1 : 0}|${m.adj[k].length}|${a.ring ? 1 : 0}`);
    let nCls = new Set(cls).size;
    for (let it = 0; it < m.atoms.length; it++) {
        const next = cls.map((c, k) => c + '[' + m.adj[k].map((e) => `${m.bonds[e.b].arom ? 4 : m.bonds[e.b].order}${cls[e.n]}`).sort().join(',') + ']');
        const uniq = [...new Set(next)].sort(); const relabel = new Map(uniq.map((u, i) => [u, String(i)]));
        const nc = next.map((x) => relabel.get(x) as string);
        const n2 = new Set(nc).size; cls = nc;
        if (n2 === nCls) break; nCls = n2;
    }
    const ids = [...new Set(cls)];
    return cls.map((c) => ids.indexOf(c));
}

export const MONO: Record<string, number> = { H: 1.0078250319, C: 12, N: 14.0030740052, O: 15.9949146221, F: 18.99840320, Na: 22.98976966, Si: 27.9769265, P: 30.97376151, S: 31.97207069, Cl: 34.96885271, K: 38.9637069, Br: 78.9183376, I: 126.904468, B: 11.0093055, Se: 79.9165218, Li: 7.016004, Mg: 23.985042, Zn: 63.929147, Cu: 62.929601, Fe: 55.934942, Sn: 119.902197, Pd: 105.903486, Pt: 194.964774 };
export const AVG: Record<string, number> = { H: 1.008, C: 12.011, N: 14.007, O: 15.999, F: 18.998, Na: 22.990, Si: 28.085, P: 30.974, S: 32.06, Cl: 35.45, K: 39.098, Br: 79.904, I: 126.904, B: 10.81, Se: 78.971, Li: 6.94, Mg: 24.305, Zn: 65.38, Cu: 63.546, Fe: 55.845, Sn: 118.71, Pd: 106.42, Pt: 195.08 };

export function composition(m: Mol): Record<string, number> {
    const c: Record<string, number> = {};
    for (const a of m.atoms) { c[a.el] = (c[a.el] || 0) + 1; if (a.h) c.H = (c.H || 0) + a.h; }
    return c;
}
export function hillFormula(c: Record<string, number>): string {
    const keys = Object.keys(c).filter((k) => c[k] > 0);
    const order = c.C ? ['C', 'H', ...keys.filter((k) => k !== 'C' && k !== 'H').sort()] : keys.sort();
    return order.filter((k) => c[k]).map((k) => k + (c[k] > 1 ? c[k] : '')).join('');
}
export function parseFormula(f: string): Record<string, number> {
    const out: Record<string, number> = {}; const re = /([A-Z][a-z]?)(\d*)/g; let m: RegExpExecArray | null;
    const clean = f.replace(/[\s·]/g, '');
    if (!/^([A-Z][a-z]?\d*)+$/.test(clean)) throw new Error(`Cannot read formula “${f}”`);
    while ((m = re.exec(clean)) !== null) { if (!m[1]) continue; out[m[1]] = (out[m[1]] || 0) + (m[2] ? parseInt(m[2]) : 1); }
    return out;
}
export const exactMass = (c: Record<string, number>) => Object.entries(c).reduce((s, [e, n]) => { const w = MONO[e]; if (w === undefined) throw new Error(`Unknown element ${e}`); return s + w * n; }, 0);
export const avgMass = (c: Record<string, number>) => Object.entries(c).reduce((s, [e, n]) => s + (AVG[e] || 0) * n, 0);
export function dbe(c: Record<string, number>) { const X = (c.F || 0) + (c.Cl || 0) + (c.Br || 0) + (c.I || 0) + (c.H || 0); return (2 * ((c.C || 0) + (c.Si || 0)) + 2 + (c.N || 0) + (c.P || 0) - X) / 2; }

/** 2D fallback layout (used only when no coordinates are available). */
export function layout2D(m: Mol) {
    const n = m.atoms.length; if (!n) return;
    const placed = new Array<boolean>(n).fill(false);
    const P = m.atoms;
    const ringsOf = (a: number) => m.rings.filter((r) => r.includes(a));
    const placeRing = (r: number[], cx: number, cy: number, startAtom: number, startAng: number) => {
        const N = r.length; const R = 1 / (2 * Math.sin(Math.PI / N));
        const k0 = r.indexOf(startAtom);
        for (let k = 0; k < N; k++) { const a = r[(k0 + k) % N]; if (placed[a]) continue; const ang = startAng + (2 * Math.PI * k) / N; P[a].x = cx + R * Math.cos(ang); P[a].y = cy + R * Math.sin(ang); placed[a] = true; }
    };
    const fuse = () => {
        let changed = true;
        while (changed) {
            changed = false;
            for (const r of m.rings) {
                const pl = r.filter((a) => placed[a]); if (pl.length === r.length || pl.length < 2) continue;
                let u = -1, v = -1;
                for (let k = 0; k < r.length; k++) { const a = r[k], b = r[(k + 1) % r.length]; if (placed[a] && placed[b]) { u = a; v = b; break; } }
                if (u < 0) continue;
                const N = r.length; const R = 1 / (2 * Math.sin(Math.PI / N)); const hh = R * Math.cos(Math.PI / N);
                const mx = (P[u].x + P[v].x) / 2, my = (P[u].y + P[v].y) / 2;
                let nx = -(P[v].y - P[u].y), ny = P[v].x - P[u].x; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
                let sx = 0, sy = 0, c = 0; for (let a = 0; a < n; a++) if (placed[a] && a !== u && a !== v && Math.hypot(P[a].x - mx, P[a].y - my) < 2.2) { sx += P[a].x - mx; sy += P[a].y - my; c++; }
                if (c && sx * nx + sy * ny > 0) { nx = -nx; ny = -ny; }
                const cx = mx + nx * hh, cy = my + ny * hh;
                const iu = r.indexOf(u), iv = r.indexOf(v);
                const dir = (iv - iu + N) % N === 1 ? 1 : -1;
                const a0 = Math.atan2(P[u].y - cy, P[u].x - cx), a1 = Math.atan2(P[v].y - cy, P[v].x - cx);
                let step = (2 * Math.PI) / N; let d = a1 - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
                if (d < 0) step = -step;
                for (let k = 1; k < N; k++) { const a = r[(iu + dir * k + N * 2) % N]; if (placed[a]) continue; const ang = a0 + step * k; P[a].x = cx + R * Math.cos(ang); P[a].y = cy + R * Math.sin(ang); placed[a] = true; }
                changed = true;
            }
        }
    };
    const zig = new Array<number>(n).fill(1);
    const grow = (a: number, from: number) => {
        const kids = m.adj[a].filter((e) => !placed[e.n]);
        if (!kids.length) return;
        let dx: number, dy: number;
        const rs = ringsOf(a);
        if (rs.length) {
            let cx = 0, cy = 0; for (const r of rs) for (const x of r) { cx += P[x].x; cy += P[x].y; }
            const cnt = rs.reduce((s, r) => s + r.length, 0); cx /= cnt; cy /= cnt;
            dx = P[a].x - cx; dy = P[a].y - cy;
        } else if (from >= 0) { dx = P[a].x - P[from].x; dy = P[a].y - P[from].y; }
        else { dx = 1; dy = 0; }
        const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        const base = Math.atan2(dy, dx);
        const lin = m.adj[a].some((e) => m.bonds[e.b].order === 3) || (m.adj[a].length === 2 && m.adj[a].every((e) => m.bonds[e.b].order === 2));
        let angs: number[];
        if (rs.length) angs = kids.length === 1 ? [0] : kids.map((_, k) => (k - (kids.length - 1) / 2) * (Math.PI / 3));
        else if (from < 0) angs = kids.map((_, k) => (2 * Math.PI * k) / kids.length);
        else if (lin && kids.length === 1) angs = [0];
        else if (kids.length === 1) angs = [zig[a] * Math.PI / 3];
        else if (kids.length === 2) angs = [Math.PI / 3, -Math.PI / 3];
        else angs = kids.map((_, k) => (k - (kids.length - 1) / 2) * (Math.PI / 2.5));
        kids.forEach((e, k) => {
            const c = e.n; if (placed[c]) return;
            const ang = base + angs[k];
            P[c].x = P[a].x + Math.cos(ang); P[c].y = P[a].y + Math.sin(ang); placed[c] = true;
            zig[c] = -zig[a] * (kids.length === 1 ? 1 : (angs[k] > 0 ? -1 : 1));
            const r = ringsOf(c).find((q) => q.some((x) => !placed[x]));
            if (r) {
                const N = r.length; const R = 1 / (2 * Math.sin(Math.PI / N));
                const cx = P[c].x + Math.cos(ang) * R, cy = P[c].y + Math.sin(ang) * R;
                placeRing(r, cx, cy, c, ang + Math.PI);
                fuse();
                const sys = m.atoms.map((_, x) => x).filter((x) => placed[x] && ringsOf(x).some((q) => q.every((y) => placed[y])) && m.adj[x].some((f) => !placed[f.n]));
                for (const x of sys) grow(x, -1);
            } else grow(c, a);
        });
    };
    const start = m.rings.length ? m.rings[0][0] : 0;
    if (m.rings.length) { placeRing(m.rings[0], 0, 0, start, Math.PI / 2 + Math.PI / m.rings[0].length); fuse(); for (const x of m.atoms.keys()) if (placed[x]) grow(x, -1); }
    else { P[0].x = 0; P[0].y = 0; placed[0] = true; grow(0, -1); }
    for (let a = 0; a < n; a++) if (!placed[a]) {
        const mx = Math.max(...P.filter((_, k) => placed[k]).map((p) => p.x)) + 2;
        P[a].x = mx; P[a].y = 0; placed[a] = true;
        if (ringsOf(a).length) { const r = ringsOf(a)[0]; placed[a] = false; placeRing(r, mx + 1, 0, a, Math.PI); fuse(); for (const x of r) grow(x, -1); }
        else grow(a, -1);
    }
}

export const atomNo = (k: number) => String(k + 1);
