// Mol3D.ts
// Offline 3D: OpenChemLib conformer generation (+ optional MMFF94 clean-up) and a small,
// dependency-free ball-and-stick viewer (drag to rotate, wheel to zoom).
// Also: high-resolution PNG / SVG copies of a 2D depiction.

import { App, Modal, Notice, TFile, normalizePath, setIcon } from 'obsidian';
import { ChemDataEngine } from './ChemDataEngine';
import { oclMoleculeFrom } from './NmrView';

// ---------------------------------------------------------------------------
// OpenChemLib helpers
// ---------------------------------------------------------------------------

/** OCL's conformer generator needs its static resources; ChemDataEngine.init() registers them. */
async function ensureResources(_OCL: any): Promise<void> { await ChemDataEngine.init(); }

async function getOCL(): Promise<any> {
    await ChemDataEngine.init();
    const OCL = ChemDataEngine.getOCL();
    if (!OCL) throw new Error('OpenChemLib is not available');
    return OCL;
}

function hasRealZ(mol: any): boolean {
    for (let i = 0; i < mol.getAllAtoms(); i++) if (Math.abs(mol.getAtomZ(i)) > 0.01) return true;
    return false;
}

/** Structure string -> OCL molecule with explicit H and 3D coordinates. */
export async function generate3D(src: string, minimise = true): Promise<any> {
    const OCL = await getOCL();
    const mol = oclMoleculeFrom(OCL, src);
    if (hasRealZ(mol)) { mol.addImplicitHydrogens(); return mol; }   // keep coordinates from a 3D molfile/SDF
    await ensureResources(OCL);
    const conf = new OCL.ConformerGenerator(42).getOneConformerAsMolecule(mol);
    if (!conf) throw new Error('Could not generate a 3D conformer for this structure');
    if (minimise && OCL.ForceFieldMMFF94) {
        try { new OCL.ForceFieldMMFF94(conf, OCL.ForceFieldMMFF94.MMFF94SPLUS ?? 'MMFF94s+').minimise({ maxIts: 2000 }); }
        catch (e) { /* unsupported atom types: keep the raw conformer */ }
    }
    return conf;
}

// ---------------------------------------------------------------------------
// High-resolution 2D images (context menu)
// ---------------------------------------------------------------------------

/** Publication-style 2D SVG (black on white) from SMILES/molfile via OpenChemLib. */
export async function depictionSvg(src: string, width = 500, height = 380): Promise<string> {
    const OCL = await getOCL();
    const mol = oclMoleculeFrom(OCL, src);
    const id = `cepng${Math.random().toString(36).slice(2, 8)}`;
    let svg: string = mol.toSVG(width, height, id, { autoCrop: true, autoCropMargin: 20, suppressChiralText: true, noStereoProblem: true });
    // white background so the PNG/SVG looks right everywhere (documents, slides, dark apps)
    svg = svg.replace(/(<svg[^>]*>)/, '$1<rect x="-10000" y="-10000" width="20000" height="20000" fill="#ffffff"/>');
    return svg;
}

export function svgSize(svg: string): { w: number, h: number } {
    const w = parseFloat(/\swidth="([\d.]+)/.exec(svg)?.[1] ?? '400');
    const h = parseFloat(/\sheight="([\d.]+)/.exec(svg)?.[1] ?? '300');
    return { w, h };
}

export function rasterizeSvg(svg: string, scale: number): Promise<Blob> {
    const { w, h } = svgSize(svg);
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        const img = new Image();
        img.onload = () => {
            const c = document.createElement('canvas');
            c.width = Math.round(w * scale); c.height = Math.round(h * scale);
            const g = c.getContext('2d'); if (!g) { URL.revokeObjectURL(url); reject(new Error('no canvas')); return; }
            g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
            g.drawImage(img, 0, 0, c.width, c.height);
            URL.revokeObjectURL(url);
            c.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png');
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')); };
        img.src = url;
    });
}

export async function copyStructurePng(src: string, scale = 4) {
    try {
        const blob = await rasterizeSvg(await depictionSvg(src), scale);
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        new Notice(`Structure copied as PNG (${scale}×)`);
    } catch (e) { new Notice('Could not copy the image: ' + (e instanceof Error ? e.message : String(e))); }
}

export async function copyStructureSvg(src: string) {
    try { await navigator.clipboard.writeText(await depictionSvg(src)); new Notice('Structure copied as SVG text'); }
    catch (e) { new Notice('Could not create the SVG: ' + (e instanceof Error ? e.message : String(e))); }
}

// ---------------------------------------------------------------------------
// 3D viewer
// ---------------------------------------------------------------------------

const CPK: Record<string, string> = {
    H: '#e8e8e8', C: '#7a7a7a', N: '#3050f8', O: '#ff0d0d', F: '#90e050', Cl: '#1ff01f', Br: '#a62929', I: '#940094',
    S: '#e6c619', P: '#ff8000', B: '#ffb5b5', Si: '#f0c8a0', Na: '#ab5cf2', K: '#8f40d4', Li: '#cc80ff', Mg: '#8aff00',
    Fe: '#e06633', Cu: '#c88033', Zn: '#7d80b0', Pd: '#006985', Pt: '#d0d0e0', Se: '#ffa100', Sn: '#668080',
};
const RADIUS: Record<string, number> = { H: 0.25, C: 0.38, N: 0.36, O: 0.35, F: 0.33, Cl: 0.45, Br: 0.5, I: 0.56, S: 0.48, P: 0.48 };

interface A3 { el: string; x: number; y: number; z: number; }
interface B3 { a: number; b: number; order: number; }

export class Mol3DModal extends Modal {
    private atoms: A3[] = [];
    private bonds: B3[] = [];
    private mol3d: any = null;
    private rot = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    private zoom = 1;
    private showH = true;
    private showLabels = false;
    private spin = false;
    private canvas!: HTMLCanvasElement;
    private frame = 0;

    constructor(app: App, private src: string, private title = '', private sourcePath = '') { super(app); }

    async onOpen() {
        this.modalEl.addClass('chemedit-3d-modal');
        this.setTitle(this.title ? `3D · ${this.title}` : '3D structure');
        const { contentEl } = this;
        const status = contentEl.createDiv({ cls: 'chemedit-3d-status', text: 'Generating 3D coordinates…' });
        // let the modal paint before the (synchronous) conformer search
        await new Promise((r) => window.setTimeout(r, 30));
        try {
            this.mol3d = await generate3D(this.src);
        } catch (e) {
            status.setText('Could not create a 3D structure: ' + (e instanceof Error ? e.message : String(e)));
            status.addClass('mod-error');
            return;
        }
        status.remove();
        this.readMolecule();
        this.build();
    }

    onClose() {
        if (this.frame) window.cancelAnimationFrame(this.frame);
        this.contentEl.empty();
    }

    private readMolecule() {
        const m = this.mol3d;
        const n = m.getAllAtoms();
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < n; i++) { cx += m.getAtomX(i); cy += m.getAtomY(i); cz += m.getAtomZ(i); }
        cx /= n; cy /= n; cz /= n;
        for (let i = 0; i < n; i++) {
            this.atoms.push({ el: m.getAtomLabel(i), x: m.getAtomX(i) - cx, y: m.getAtomY(i) - cy, z: m.getAtomZ(i) - cz });
        }
        for (let b = 0; b < m.getAllBonds(); b++) {
            this.bonds.push({ a: m.getBondAtom(0, b), b: m.getBondAtom(1, b), order: m.isAromaticBond(b) ? 1.5 : m.getBondOrder(b) });
        }
    }

    private build() {
        const { contentEl } = this;
        const bar = contentEl.createDiv({ cls: 'chemedit-3d-bar' });
        const btn = (icon: string, label: string, on: () => void, active = false) => {
            const b = bar.createEl('button', { cls: 'clickable-icon' + (active ? ' is-active' : ''), attr: { 'aria-label': label } });
            setIcon(b, icon);
            b.onclick = () => { on(); b.toggleClass('is-active', !b.hasClass('is-active')); };
            return b;
        };
        btn('atom', 'Show hydrogens', () => { this.showH = !this.showH; this.draw(); }, true);
        btn('type', 'Show element labels', () => { this.showLabels = !this.showLabels; this.draw(); });
        btn('rotate-3d', 'Auto-rotate', () => { this.spin = !this.spin; if (this.spin) this.loop(); });
        const reset = bar.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Reset view' } });
        setIcon(reset, 'refresh-ccw');
        reset.onclick = () => { this.rot = [1, 0, 0, 0, 1, 0, 0, 0, 1]; this.zoom = 1; this.draw(); };
        bar.createDiv({ cls: 'chemedit-3d-spacer' });
        const copyMol = bar.createEl('button', { text: 'Copy 3D molfile' });
        copyMol.onclick = async () => { await navigator.clipboard.writeText(this.mol3d.toMolfile()); new Notice('3D molfile copied'); };
        const saveSdf = bar.createEl('button', { text: 'Save as .sdf' });
        saveSdf.onclick = () => this.saveSdf();
        const png = bar.createEl('button', { text: 'Copy PNG' });
        png.onclick = () => this.copyPng();

        this.canvas = contentEl.createEl('canvas', { cls: 'chemedit-3d-canvas' });
        contentEl.createDiv({ cls: 'chemedit-3d-hint', text: 'Drag to rotate · scroll to zoom · generated offline (OpenChemLib conformer, MMFF94s+ minimised)' });
        this.wire();
        new ResizeObserver(() => this.draw()).observe(this.canvas);
        this.draw();
    }

    private wire() {
        const c = this.canvas;
        let last: { x: number, y: number } | null = null;
        c.addEventListener('pointerdown', (e) => { last = { x: e.clientX, y: e.clientY }; c.setPointerCapture(e.pointerId); });
        c.addEventListener('pointermove', (e) => {
            if (!last) return;
            const dx = e.clientX - last.x, dy = e.clientY - last.y;
            last = { x: e.clientX, y: e.clientY };
            this.rotate(dy * 0.01, dx * 0.01);
            this.draw();
        });
        const end = () => { last = null; };
        c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
        c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom = Math.min(6, Math.max(0.3, this.zoom * (e.deltaY < 0 ? 1.1 : 0.9))); this.draw(); }, { passive: false });
    }

    /** Apply rotation about screen X (ax) then screen Y (ay). */
    private rotate(ax: number, ay: number) {
        const mul = (a: number[], b: number[]) => [0, 1, 2].flatMap((r) => [0, 1, 2].map((col) => a[r * 3] * b[col] + a[r * 3 + 1] * b[3 + col] + a[r * 3 + 2] * b[6 + col]));
        const cx = Math.cos(ax), sx = Math.sin(ax), cy = Math.cos(ay), sy = Math.sin(ay);
        const rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
        const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
        this.rot = mul(ry, mul(rx, this.rot));
    }

    private loop() {
        if (!this.spin) return;
        this.rotate(0, 0.012); this.draw();
        this.frame = window.requestAnimationFrame(() => this.loop());
    }

    private draw(target?: HTMLCanvasElement, forExport = false) {
        const c = target ?? this.canvas; if (!c) return;
        const dpr = forExport ? 1 : (window.devicePixelRatio || 1);
        const W = forExport ? c.width : c.clientWidth, H = forExport ? c.height : c.clientHeight;
        if (!W || !H) return;
        if (!forExport) { c.width = W * dpr; c.height = H * dpr; }
        const g = c.getContext('2d'); if (!g) return;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, W, H);
        if (forExport) { g.fillStyle = '#ffffff'; g.fillRect(0, 0, W, H); }

        const R = this.rot;
        const vis = this.atoms.map((a, i) => ({ i, a, show: this.showH || a.el !== 'H' }));
        const P = this.atoms.map((a) => ({ x: R[0] * a.x + R[1] * a.y + R[2] * a.z, y: R[3] * a.x + R[4] * a.y + R[5] * a.z, z: R[6] * a.x + R[7] * a.y + R[8] * a.z }));
        const ext = Math.max(1, ...P.map((p) => Math.hypot(p.x, p.y)));
        const scale = (Math.min(W, H) / 2 - 24) / ext * this.zoom;
        const persp = (z: number) => 1 / (1 - z / (ext * 6));
        const S = P.map((p) => ({ x: W / 2 + p.x * scale * persp(p.z), y: H / 2 - p.y * scale * persp(p.z), z: p.z, f: persp(p.z) }));
        const zMin = Math.min(...P.map((p) => p.z)), zMax = Math.max(...P.map((p) => p.z));
        const fog = (z: number) => 0.45 + 0.55 * ((z - zMin) / ((zMax - zMin) || 1));

        type Item = { z: number, draw: () => void };
        const items: Item[] = [];
        for (const b of this.bonds) {
            if (!vis[b.a].show || !vis[b.b].show) continue;
            const p = S[b.a], q = S[b.b];
            items.push({ z: (p.z + q.z) / 2 - 0.01, draw: () => {
                const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy) || 1;
                const nx = -dy / len, ny = dx / len;
                const lines = b.order >= 3 ? [-1, 0, 1] : b.order >= 2 ? [-0.5, 0.5] : b.order === 1.5 ? [0, 1] : [0];
                g.globalAlpha = fog((p.z + q.z) / 2);
                const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
                for (const k of lines) {
                    const off = k * 4.2 * p.f;
                    for (const [from, to, el] of [[p, { x: mx, y: my }, this.atoms[b.a].el], [{ x: mx, y: my }, q, this.atoms[b.b].el]] as const) {
                        g.strokeStyle = CPK[el as string] ?? '#c080ff';
                        g.lineWidth = (b.order === 1.5 && k !== 0 ? 2 : 4.2) * p.f;
                        g.beginPath(); g.moveTo(from.x + nx * off, from.y + ny * off); g.lineTo(to.x + nx * off, to.y + ny * off); g.stroke();
                    }
                }
                g.globalAlpha = 1;
            } });
        }
        for (const v of vis) {
            if (!v.show) continue;
            const s = S[v.i], el = v.a.el;
            const r = (RADIUS[el] ?? 0.45) * scale * 0.8 * s.f;
            items.push({ z: s.z, draw: () => {
                const col = CPK[el] ?? '#c080ff';
                const grad = g.createRadialGradient(s.x - r * 0.35, s.y - r * 0.35, r * 0.1, s.x, s.y, r);
                grad.addColorStop(0, '#ffffff'); grad.addColorStop(0.35, col); grad.addColorStop(1, shade(col, 0.55));
                g.globalAlpha = fog(s.z);
                g.fillStyle = grad;
                g.beginPath(); g.arc(s.x, s.y, Math.max(2, r), 0, Math.PI * 2); g.fill();
                if (this.showLabels && el !== 'H') {
                    g.font = `600 ${Math.max(10, r * 0.95)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
                    g.lineWidth = 3; g.strokeStyle = 'rgba(0,0,0,0.55)'; g.strokeText(el, s.x, s.y);
                    g.fillStyle = '#ffffff'; g.fillText(el, s.x, s.y);
                }
                g.globalAlpha = 1;
            } });
        }
        items.sort((a, b) => a.z - b.z).forEach((it) => it.draw());
    }

    private async copyPng() {
        const c = document.createElement('canvas');
        c.width = 1600; c.height = 1200;
        this.draw(c, true);
        c.toBlob(async (b) => {
            if (!b) { new Notice('Could not render the image'); return; }
            try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); new Notice('3D view copied as PNG'); }
            catch { new Notice('Clipboard images are not supported here.'); }
        }, 'image/png');
    }

    private async saveSdf() {
        const name = (this.title || 'structure').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
        const sdf = this.mol3d.toMolfile().replace(/\s*$/, '\n') + '$$$$\n';
        const src = this.sourcePath ? this.app.vault.getAbstractFileByPath(this.sourcePath) : this.app.workspace.getActiveFile();
        const folder = src instanceof TFile && src.parent ? src.parent.path : '';
        let path = normalizePath(`${folder}/${name}_3D.sdf`); let n = 1;
        while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder}/${name}_3D_${n++}.sdf`);
        await this.app.vault.create(path, sdf);
        new Notice(`Saved ${path}`);
    }
}

function shade(hex: string, f: number): string {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * f), g = Math.round(((n >> 8) & 255) * f), b = Math.round((n & 255) * f);
    return `rgb(${r},${g},${b})`;
}
