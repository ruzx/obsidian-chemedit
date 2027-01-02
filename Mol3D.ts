// Mol3D.ts
// High-resolution PNG / SVG copies of a structure. The 3D view itself is universal/plugin/view3d.ts.

import { Notice } from 'obsidian';
import { ChemDataEngine, type Ocl } from './ChemDataEngine';
import { oclMoleculeFrom } from './NmrView';

// ---------------------------------------------------------------------------
// OpenChemLib helpers
// ---------------------------------------------------------------------------

async function getOCL(): Promise<Ocl> {
    await ChemDataEngine.init();
    const OCL = ChemDataEngine.getOCL();
    if (!OCL) throw new Error('OpenChemLib is not available');
    return OCL;
}

// ---------------------------------------------------------------------------
// High-resolution 2D images (context menu)
// ---------------------------------------------------------------------------

/** Publication-style 2D SVG (black on white) from SMILES/molfile via OpenChemLib. */
export async function depictionSvg(src: string, width = 500, height = 380): Promise<string> {
    const OCL = await getOCL();
    const mol = oclMoleculeFrom(OCL, src);
    const id = `cepng${Math.random().toString(36).slice(2, 8)}`;
    let svg = mol.toSVG(width, height, id, { autoCrop: true, autoCropMargin: 20, suppressChiralText: true, noStereoProblem: true });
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
            const c = createEl('canvas');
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
