// NmrView.ts
// ```chem-nmr``` - predicted 1H / 13C NMR for a structure: interactive spectrum,
// structure <-> peak highlighting, signal table and ACS-style text for the SI.
// Fully offline: OpenChemLib reads the structure, the increment engine (NmrPredict) predicts.

import { App, MarkdownPostProcessorContext, MarkdownRenderChild, MarkdownView, Menu, Notice, TFile, normalizePath, setIcon } from 'obsidian';
import { ChemDataEngine } from './ChemDataEngine';
import { molFromOCL } from './NmrMol';
import { predictNmr, acsText, spectrumSvg, SOLVENTS, solventOf, carbonMHz, NmrPrediction, Nucleus, PredSignal, multipletRange, spectrumRange } from './NmrSpectrum';
import { setSvg, getMarkdownViewForPath } from './utils';

const MHZ = [300, 400, 500, 600];
const SVG_ID = () => `cenmr${Math.random().toString(36).slice(2, 8)}`;

// ---------------------------------------------------------------------------
// Structure input
// ---------------------------------------------------------------------------

/** SMILES (reaction SMILES -> product side) or molfile -> OpenChemLib molecule with 2D coordinates. */
export function oclMoleculeFrom(OCL: any, src: string): any {
    let s = src.trim();
    const isMolfile = /V2000|V3000|M {2}END/.test(s);
    if (!isMolfile) {
        s = s.split(' |')[0].trim();                       // drop CXSMILES extensions
        if (s.includes('>')) s = s.split('>').pop()!.trim(); // reaction -> products
        if (s.includes('.')) {                               // salts / mixtures -> largest fragment
            s = s.split('.').sort((a, b) => b.replace(/[^A-Za-z]/g, '').length - a.replace(/[^A-Za-z]/g, '').length)[0];
        }
    }
    const mol = isMolfile ? OCL.Molecule.fromMolfile(s) : OCL.Molecule.fromSmiles(s);
    if (!mol || mol.getAllAtoms() === 0) throw new Error('empty structure');
    if (!isMolfile) mol.inventCoordinates();
    return mol;
}

/** Predict both nuclei for a structure string. Requires OpenChemLib (lazy-loaded). */
export async function predictNmrFor(src: string): Promise<{ pred: NmrPrediction, mol: any }> {
    await ChemDataEngine.init();
    const OCL = ChemDataEngine.getOCL();
    if (!OCL) throw new Error('OpenChemLib is not available');
    const mol = oclMoleculeFrom(OCL, src);
    const m = molFromOCL(OCL, mol);
    if (!m.atoms.length) throw new Error('No structure');
    return { pred: predictNmr(m), mol };
}

/** ACS text for both nuclei (used by the context menu and the API). */
export async function predictNmrText(src: string, mhz = 400, solventId = 'CDCl3'): Promise<string> {
    const { pred } = await predictNmrFor(src);
    const solv = solventOf(solventId);
    return `${acsText(pred.h, '1H', mhz, solv)}\n${acsText(pred.c, '13C', mhz, solv)}`;
}

export function nmrBlock(structure: string, nucleus: '1H' | '13C' | 'both' = 'both', extra = ''): string {
    const body = /V2000|V3000/.test(structure) ? `mol: |\n${structure.split('\n').map(l => '  ' + l).join('\n')}\n` : `smiles: ${structure.trim()}\n`;
    return '```chem-nmr\n' + body + `nucleus: ${nucleus}\nmhz: 400\nsolvent: CDCl3\n` + extra + '```\n';
}

// ---------------------------------------------------------------------------
// Block options (simple "key: value" lines; "mol: |" starts an indented molfile)
// ---------------------------------------------------------------------------

function parseOptions(src: string): { opts: Record<string, string>, rest: string } {
    const opts: Record<string, string> = {};
    const lines = src.replace(/\r/g, '').split('\n');
    const rest: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        const m = /^(smiles|mol|nucleus|mhz|solvent|range|name|title)\s*:\s*(.*)$/i.exec(lines[i]);
        if (!m) { rest.push(lines[i]); continue; }
        const key = m[1].toLowerCase();
        if (key === 'mol' && /^\|/.test(m[2].trim())) {
            const block: string[] = [];
            while (i + 1 < lines.length && (/^\s{2}/.test(lines[i + 1]) || lines[i + 1] === '')) block.push(lines[++i].replace(/^ {2}/, ''));
            opts.mol = block.join('\n');
        } else opts[key] = m[2].trim();
    }
    return { opts, rest: rest.join('\n').trim() };
}

/** Rewrite option lines inside this code block in the source note. */
async function writeOptions(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, set: Record<string, string>) {
    const info = ctx.getSectionInfo(el);
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!info || !(file instanceof TFile)) return;
    await app.vault.process(file, (data) => {
        const lines = data.split('\n');
        for (const [k, v] of Object.entries(set)) {
            let done = false;
            for (let i = info.lineStart + 1; i < info.lineEnd; i++) {
                if (new RegExp(`^${k}\\s*:`, 'i').test(lines[i])) { lines[i] = `${k}: ${v}`; done = true; break; }
            }
            if (!done) { lines.splice(info.lineEnd, 0, `${k}: ${v}`); info.lineEnd++; }
        }
        return lines.join('\n');
    });
}

/** Insert text right after this code block (editor if open, otherwise the file). */
async function insertAfterBlock(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, text: string): Promise<boolean> {
    const info = ctx.getSectionInfo(el);
    if (!info) return false;
    const view: MarkdownView | null = getMarkdownViewForPath(app, ctx.sourcePath);
    if (view && view.getMode() === 'source') {
        view.editor.replaceRange(`\n${text}\n`, { line: info.lineEnd, ch: view.editor.getLine(info.lineEnd).length });
        return true;
    }
    const file = app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return false;
    await app.vault.process(file, (data) => {
        const lines = data.split('\n');
        lines.splice(info.lineEnd + 1, 0, '', text);
        return lines.join('\n');
    });
    return true;
}

// ---------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------

// Changing MHz/solvent rewrites the block, which re-renders it; keep the open tab, zoom and
// atom-number toggle across that re-render (keyed by note + structure).
const VIEW_STATE = new Map<string, { tab: Nucleus; range?: [number, number]; showNums: boolean }>();

export class NmrBlock extends MarkdownRenderChild {
    private pred!: NmrPrediction;
    private oclMol: any;
    private tab: Nucleus = '1H';
    private mhz = 400;
    private solvent = SOLVENTS[0];
    private range: [number, number] | undefined;
    private showNums = false;
    private both = true;
    private name = '';

    constructor(private plugin: any, el: HTMLElement, private src: string, private ctx: MarkdownPostProcessorContext) { super(el); }

    async onload() {
        const { opts, rest } = parseOptions(this.src);
        const struct = opts.smiles || opts.mol || rest;
        const root = this.containerEl.createDiv({ cls: 'ce-nmr' });
        if (!struct) { root.createDiv({ cls: 'ce-nmr-err', text: 'Add a structure, e.g. "smiles: CCO" (or a molfile).' }); return; }
        root.createDiv({ cls: 'ce-nmr-note', text: 'Predicting NMR…' });
        try {
            const r = await predictNmrFor(struct);
            this.pred = r.pred; this.oclMol = r.mol;
        } catch (e) {
            root.empty();
            root.createDiv({ cls: 'ce-nmr-err', text: 'Cannot read structure: ' + (e instanceof Error ? e.message : String(e)) });
            return;
        }
        const nuc = (opts.nucleus ?? 'both').toLowerCase();
        this.both = !/^(1h|h|13c|c)$/.test(nuc);
        this.tab = /13c|^c$/.test(nuc) ? '13C' : '1H';
        this.mhz = parseInt(opts.mhz ?? '') || 400;
        this.solvent = solventOf(opts.solvent);
        this.name = opts.name ?? opts.title ?? '';
        const r = /^\s*(-?[\d.]+)\s*[-–:]\s*(-?[\d.]+)\s*$/.exec(opts.range ?? '');
        if (r) this.range = [Math.min(+r[1], +r[2]), Math.max(+r[1], +r[2])];
        this.key = `${this.ctx.sourcePath}::${struct.trim()}`;
        const st = VIEW_STATE.get(this.key);
        if (st) { if (this.both) this.tab = st.tab; this.range = st.range ?? this.range; this.showNums = st.showNums; }
        this.draw(root);
    }

    private key = '';
    private remember() {
        if (VIEW_STATE.size > 200) VIEW_STATE.delete(VIEW_STATE.keys().next().value as string);
        VIEW_STATE.set(this.key, { tab: this.tab, range: this.range, showNums: this.showNums });
    }

    private sigs(): PredSignal[] { return this.tab === '13C' ? this.pred.c : this.pred.h; }
    private text(n: Nucleus = this.tab) { return acsText(n === '13C' ? this.pred.c : this.pred.h, n, this.mhz, this.solvent); }

    private draw(root: HTMLElement) {
        this.remember();
        root.empty();
        const head = root.createDiv({ cls: 'ce-nmr-head' });
        const t = head.createDiv({ cls: 'ce-nmr-title' });
        setIcon(t.createSpan({ cls: 'ce-nmr-ico' }), 'activity');
        t.createSpan({ text: 'Predicted NMR' + (this.name ? ' · ' + this.name : '') });
        const tabs = head.createDiv({ cls: 'ce-nmr-tabs' });
        for (const n of ['1H', '13C'] as Nucleus[]) {
            if (!this.both && n !== this.tab) continue;
            const b = tabs.createEl('button', { cls: 'ce-nmr-tab' + (n === this.tab ? ' is-on' : ''), text: n === '1H' ? '¹H' : '¹³C' });
            b.onclick = () => { this.tab = n; this.range = undefined; this.draw(root); };
        }
        const right = head.createDiv({ cls: 'ce-nmr-ctrls' });
        const ms = right.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Spectrometer frequency' } });
        for (const m of MHZ) ms.createEl('option', { value: String(m), text: this.tab === '13C' ? `${carbonMHz(m)} MHz` : `${m} MHz` });
        ms.value = String(this.mhz);
        ms.onchange = () => { this.mhz = +ms.value; this.draw(root); this.persist({ mhz: ms.value }); };
        const ss = right.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Solvent' } });
        for (const s of SOLVENTS) ss.createEl('option', { value: s.id, text: s.label });
        ss.value = this.solvent.id;
        ss.onchange = () => { this.solvent = solventOf(ss.value); this.draw(root); this.persist({ solvent: ss.value }); };
        const nb = right.createEl('button', { cls: 'clickable-icon' + (this.showNums ? ' is-active' : ''), attr: { 'aria-label': 'Show atom numbers' } });
        setIcon(nb, 'hash');
        nb.onclick = () => { this.showNums = !this.showNums; this.draw(root); };
        const more = right.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Copy / export' } });
        setIcon(more, 'more-horizontal');
        more.onclick = (e) => this.menu(e, root);

        const body = root.createDiv({ cls: 'ce-nmr-body' });
        const st = body.createDiv({ cls: 'ce-nmr-struct' });
        this.drawStructure(st);
        const sp = body.createDiv({ cls: 'ce-nmr-spec' });
        const sigs = this.sigs();
        setSvg(sp, spectrumSvg(sigs, { nucleus: this.tab, mhz: this.tab === '13C' ? carbonMHz(this.mhz) : this.mhz, solvent: this.solvent, range: this.range }));
        this.zoom(sp, root);

        const tw = root.createDiv({ cls: 'ce-nmr-tablewrap' });
        const tb = tw.createEl('table', { cls: 'ce-nmr-table' });
        const hr = tb.createEl('thead').createEl('tr');
        for (const h of this.tab === '13C' ? ['δ (ppm)', 'C', 'Atoms'] : ['δ (ppm)', 'Mult.', 'J (Hz)', 'Int.', 'Atoms']) hr.createEl('th', { text: h });
        const tbody = tb.createEl('tbody');
        sigs.forEach((s, k) => {
            const tr = tbody.createEl('tr', { attr: { 'data-i': String(k) } });
            let d = this.tab === '13C' ? s.shift.toFixed(1) : s.shift.toFixed(2);
            if (s.mult === 'm') { const [lo, hi] = multipletRange(s, this.mhz); d = `${hi.toFixed(2)}–${lo.toFixed(2)}`; }
            tr.createEl('td', { cls: 'ce-nmr-num', text: d });
            if (this.tab === '13C') tr.createEl('td', { text: String(s.n) });
            else {
                tr.createEl('td', { text: s.mult });
                tr.createEl('td', { text: s.J.map((j) => j.toFixed(1)).join(', ') || '–' });
                tr.createEl('td', { text: `${s.n}H` });
            }
            tr.createEl('td', { cls: 'ce-nmr-muted', text: s.label + (s.exch ? ' (exch.)' : '') });
        });

        const tx = root.createDiv({ cls: 'ce-nmr-text' });
        tx.createDiv({ cls: 'ce-nmr-acs', text: this.text() });
        const acts = tx.createDiv({ cls: 'ce-nmr-acts' });
        const cp = acts.createEl('button', { text: 'Copy' });
        cp.onclick = async () => { await navigator.clipboard.writeText(this.text()); new Notice('NMR text copied'); };
        const ins = acts.createEl('button', { text: 'Insert below' });
        ins.onclick = async () => {
            const txt = this.both ? `${this.text('1H')}\n${this.text('13C')}` : this.text();
            const ok = await insertAfterBlock(this.plugin.app, this.containerEl, this.ctx, txt);
            if (!ok) { await navigator.clipboard.writeText(txt); new Notice('Could not locate the block, so the text was copied instead'); }
        };
        root.createDiv({ cls: 'ce-nmr-note', text: 'Increment-based estimate (≈ ±0.2 ppm ¹H, ±3–5 ppm ¹³C; first-order multiplets). Use it for assignment and planning, and always confirm experimentally.' });

        this.wireHover(root);
    }

    /** OpenChemLib depiction + one highlight circle per heavy atom (matched via OCL's atom event circles). */
    private drawStructure(st: HTMLElement) {
        const id = SVG_ID();
        let svgText: string = this.oclMol.toSVG(260, 200, id, { autoCrop: true, autoCropMargin: 14, suppressChiralText: true, noStereoProblem: true });
        // theme-aware: black bonds/labels follow the text colour
        svgText = svgText.replace(/rgb\(0,0,0\)/g, 'currentColor');
        const svg = setSvg(st, svgText);
        if (!svg) return;
        svg.removeAttribute('width'); svg.removeAttribute('height');
        const byOclIndex = new Map(this.pred.mol.atoms.map((a, k) => [a.id, k] as [number, number]));
        const marks = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        marks.setAttribute('class', 'ce-nmr-marks');
        svg.querySelectorAll('circle').forEach((c) => {
            const m = /:Atom:(\d+)$/.exec(c.getAttribute('id') || '');
            if (!m) return;
            const k = byOclIndex.get(+m[1]);
            c.remove();
            if (k === undefined) return;
            const a = this.pred.mol.atoms[k];
            const cx = c.getAttribute('cx') || '0', cy = c.getAttribute('cy') || '0';
            const mark = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            mark.setAttribute('class', 'ce-nmr-atom');
            mark.setAttribute('data-a', String(k));
            mark.setAttribute('cx', cx); mark.setAttribute('cy', cy); mark.setAttribute('r', '9');
            marks.appendChild(mark);
            const relevant = this.tab === '13C' ? a.el === 'C' : a.h > 0;
            if (this.showNums && relevant) {
                const tnum = document.createElementNS('http://www.w3.org/2000/svg', 'text');
                tnum.setAttribute('class', 'ce-nmr-anum');
                tnum.setAttribute('x', String(+cx + 7)); tnum.setAttribute('y', String(+cy - 6));
                tnum.textContent = String(k + 1);
                marks.appendChild(tnum);
            }
        });
        svg.appendChild(marks);
    }

    private wireHover(root: HTMLElement) {
        const sigs = this.sigs();
        const set = (i: number | null) => {
            root.querySelectorAll('.is-hl').forEach((e) => e.classList.remove('is-hl'));
            root.toggleClass('has-hl', i !== null);
            if (i === null) return;
            root.querySelectorAll(`[data-i="${i}"]`).forEach((e) => e.classList.add('is-hl'));
            const as = new Set(sigs[i]?.atoms ?? []);
            root.querySelectorAll<SVGElement>('.ce-nmr-atom').forEach((c) => { if (as.has(+(c.dataset.a ?? -1))) c.classList.add('is-hl'); });
        };
        root.querySelectorAll<HTMLElement>('[data-i]').forEach((e) => {
            e.addEventListener('mouseenter', () => set(+e.dataset.i!));
            e.addEventListener('mouseleave', () => set(null));
            e.addEventListener('click', () => set(+e.dataset.i!));
        });
        root.querySelectorAll<SVGElement>('.ce-nmr-atom').forEach((c) => {
            const a = +(c.dataset.a ?? -1);
            const i = sigs.findIndex((s) => s.atoms.includes(a));
            if (i < 0) return;
            c.classList.add('is-active');
            c.addEventListener('mouseenter', () => set(i));
            c.addEventListener('mouseleave', () => set(null));
            c.addEventListener('click', () => set(i));
        });
    }

    /** Drag across the spectrum to zoom; double-click to reset. */
    private zoom(sp: HTMLElement, root: HTMLElement) {
        const svg = sp.querySelector('svg'); if (!svg) return;
        let x0: number | null = null;
        const box = sp.createDiv({ cls: 'ce-nmr-brush' });
        const rel = (e: PointerEvent) => { const r = svg.getBoundingClientRect(); return (e.clientX - r.left) / r.width; };
        svg.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; x0 = rel(e); box.setCssStyles({ display: 'none' }); });
        svg.addEventListener('pointermove', (e) => {
            if (x0 === null) return;
            const x1 = rel(e); if (Math.abs(x1 - x0) < 0.01) return;
            box.setCssStyles({ display: 'block', left: Math.min(x0, x1) * 100 + '%', width: Math.abs(x1 - x0) * 100 + '%' });
        });
        svg.addEventListener('pointerup', (e) => {
            if (x0 === null) return;
            const x1 = rel(e); const a = x0; x0 = null; box.setCssStyles({ display: 'none' });
            if (Math.abs(x1 - a) < 0.02) return;
            const W = 760, L = 18, R = 18;
            const [lo, hi] = this.range ?? spectrumRange(this.sigs(), this.tab);
            const ppm = (f: number) => hi - ((f * W - L) / (W - L - R)) * (hi - lo);
            const p1 = ppm(Math.min(a, x1)), p2 = ppm(Math.max(a, x1));
            this.range = [Math.min(p1, p2), Math.max(p1, p2)];
            this.draw(root);
        });
        svg.addEventListener('dblclick', () => { this.range = undefined; this.draw(root); });
        if (this.range) { const r = sp.createEl('button', { cls: 'ce-nmr-reset', text: 'Reset zoom' }); r.onclick = () => { this.range = undefined; this.draw(root); }; }
    }

    private menu(e: MouseEvent, root: HTMLElement) {
        const m = new Menu();
        m.addItem((i) => i.setTitle('Copy ¹H text').setIcon('copy').onClick(async () => { await navigator.clipboard.writeText(this.text('1H')); new Notice('Copied'); }));
        m.addItem((i) => i.setTitle('Copy ¹³C text').setIcon('copy').onClick(async () => { await navigator.clipboard.writeText(this.text('13C')); new Notice('Copied'); }));
        m.addItem((i) => i.setTitle('Copy peak list (CSV)').setIcon('sheet').onClick(async () => {
            const rows = ['nucleus,shift_ppm,multiplicity,J_Hz,n,atoms', ...[...this.pred.h, ...this.pred.c].map((s) => [s.nucleus, s.shift, s.mult, s.J.join(' '), s.n, `"${s.label}"`].join(','))];
            await navigator.clipboard.writeText(rows.join('\n')); new Notice('Peak list copied');
        }));
        m.addSeparator();
        m.addItem((i) => i.setTitle('Copy spectrum as PNG').setIcon('image').onClick(async () => {
            const svg = this.exportSvg(root); if (!svg) return;
            try { const blob = await svgToPngBlob(svg, 1520, 540); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); new Notice('PNG copied'); }
            catch { new Notice('Clipboard images are not supported here, so use "Save spectrum as SVG" instead.'); }
        }));
        m.addItem((i) => i.setTitle('Save spectrum as SVG').setIcon('download').onClick(async () => {
            const svg = this.exportSvg(root); if (!svg) return;
            const file = this.plugin.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
            const folder = file instanceof TFile && file.parent ? file.parent.path : '';
            const base = (this.name || (file instanceof TFile ? file.basename : 'spectrum')).replace(/[\\/:*?"<>|]/g, '_');
            let path = normalizePath(`${folder}/${base}_NMR_${this.tab}.svg`); let n = 1;
            while (this.plugin.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder}/${base}_NMR_${this.tab}_${n++}.svg`);
            await this.plugin.app.vault.create(path, svg);
            new Notice(`Saved ${path}`);
        }));
        m.showAtMouseEvent(e);
    }

    /** Standalone SVG with resolved colours (black on white) for export. */
    private exportSvg(root: HTMLElement): string | null {
        const s = root.querySelector('.ce-nmr-spec svg'); if (!s) return null;
        const css = `.ce-nmr-line,.ce-nmr-stick{fill:none;stroke:#1f4fbf;stroke-width:1.2}.ce-nmr-axis{stroke:#333;stroke-width:1}.ce-nmr-tick,.ce-nmr-int,.ce-nmr-lab,.ce-nmr-solvt{font:10px Arial,sans-serif;fill:#222}.ce-nmr-lead{fill:none;stroke:#777;stroke-width:.6}.ce-nmr-solv{stroke:#aaa;stroke-dasharray:3 3}.ce-nmr-hit,.ce-nmr-sigpath{fill:none;stroke:none}`;
        return new XMLSerializer().serializeToString(s)
            .replace(/width="100%" preserveAspectRatio="xMidYMid meet"/, '')
            .replace(/^<svg([^>]*)>/, `<svg$1 width="1520" height="540"><style>${css}</style><rect width="100%" height="100%" fill="#fff"/>`);
    }

    private persist(set: Record<string, string>) { writeOptions(this.plugin.app, this.containerEl, this.ctx, set).catch(() => { /* read-only or moved */ }); }
}

function svgToPngBlob(svg: string, w: number, h: number): Promise<Blob> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        const img = new Image();
        img.onload = () => {
            const c = document.createElement('canvas'); c.width = w; c.height = h;
            const g = c.getContext('2d'); if (!g) { URL.revokeObjectURL(url); reject(new Error('no canvas')); return; }
            g.drawImage(img, 0, 0, w, h); URL.revokeObjectURL(url);
            c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')); };
        img.src = url;
    });
}
