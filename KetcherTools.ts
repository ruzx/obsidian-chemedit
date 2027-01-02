// KetcherTools.ts
// Helpers around the Ketcher window: drawing check, "Line up", and a copy of unsaved drawings.
import { App, MarkdownView, Modal, Notice, TFile } from 'obsidian';
import type ChemEditPlugin from './main';
import { parseAny } from './universal/chem/index';
import { checkDrawing, type Problem } from './universal/chem/check';
import { arrange, type Arrange } from './universal/chem/align';
import { addAtom, addBond, emptyDoc, newId } from './universal/chem/model';
import { readStructureFile } from './ChemDrawFiles';

/** "SMILES | name", "SMILES # name" or "SMILES name". A # inside the SMILES is a triple bond (CC#N), not a name. */
export function splitNamedSmiles(line: string): { smiles: string; name: string } {
    const t = line.trim();
    const m = /^([^|]*?)\s*(?:\||\s#|#\s)\s*(.*)$/.exec(t);
    if (m && m[1]) return { smiles: m[1].trim(), name: m[2].trim() };
    const k = t.indexOf('#');
    if (k > 0) {
        try { parseAny(t, 'smiles'); } catch { return { smiles: t.slice(0, k).trim(), name: t.slice(k + 1).trim() }; }
    }
    // "CCO Ethanol", as in .smi files and in ChemEdit Universal
    const sp = /^(\S+)\s+([^>\s].*)$/.exec(t);
    if (sp && !sp[1].includes('[[')) { try { parseAny(sp[1], 'smiles'); return { smiles: sp[1], name: sp[2].trim() }; } catch { /* no name */ } }
    return { smiles: t, name: '' };
}

type Pt = { x: number; y: number };
/** The parts of Ketcher's own KET format that are needed to move things. */
interface KetNode { $ref?: string; type?: string; location?: number[]; data?: { pos?: Pt[]; position?: Pt; content?: string } }
interface KetMolecule { type?: string; atoms?: Array<{ label?: string; location?: number[] }>; bonds?: Array<{ type: number; atoms: number[] }>; stereoFlagPosition?: Pt }

// ---------------------------------------------------------------- line up
export const LINE_UP: Array<[Arrange, string]> = [
    ['row', 'In a row'], ['column', 'In a column'], ['left', 'Left edges'], ['right', 'Right edges'],
    ['top', 'Top edges'], ['bottom', 'Bottom edges'], ['gapX', 'Equal gaps across'], ['gapY', 'Equal gaps down'],
];
const near = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-3 && Math.abs(a.y - b.y) < 1e-3;

/**
 * Move whole structures, arrows, pluses and texts in a KET drawing. Only positions change, so everything Ketcher stores
 * stays. `picked`: KET positions of selected things (one atom is enough for its structure); null for everything.
 */
export function lineUpKet(ket: string, how: Arrange, picked: Pt[] | null): string {
    const o = JSON.parse(ket) as Record<string, unknown> & { root?: { nodes?: KetNode[] } };
    const doc = emptyDoc(), sel = new Set<number>();
    const moves = new Map<number, (dx: number, dy: number) => void>();
    const reg = (id: number, at: Pt, move: (dx: number, dy: number) => void) => { moves.set(id, move); if (!picked || picked.some((p) => near(p, at))) sel.add(id); };
    const shift = (dx: number, dy: number, ...pts: Array<Pt | undefined>) => { for (const p of new Set(pts)) if (p) { p.x += dx; p.y -= dy; } };
    for (const n of o.root?.nodes ?? []) {
        const m = n.$ref ? o[n.$ref] as KetMolecule | undefined : undefined;
        if (m?.type === 'molecule') {
            const ids = (m.atoms ?? []).map((a, i) => {
                const loc = (a.location ??= [0, 0, 0]);
                const id = addAtom(doc, a.label && /^[A-Z][a-z]?$/.test(a.label) ? a.label : '*', loc[0], -loc[1]).id;
                reg(id, { x: loc[0], y: loc[1] }, (dx, dy) => { loc[0] += dx; loc[1] -= dy; if (i === 0) shift(dx, dy, m.stereoFlagPosition); });
                return id;
            });
            for (const b of m.bonds ?? []) addBond(doc, ids[b.atoms[0]], ids[b.atoms[1]], 1, 0);
        } else if (n.type === 'arrow' && (n.data?.pos?.length ?? 0) >= 2) {
            const pos = n.data!.pos!, id = newId(doc);
            doc.arrows.push({ id, x1: pos[0].x, y1: -pos[0].y, x2: pos[1].x, y2: -pos[1].y, kind: 'forward' });
            reg(id, { ...pos[0] }, (dx, dy) => shift(dx, dy, ...pos));
        } else if (n.type === 'plus' && n.location) {
            const loc = n.location, id = newId(doc);
            doc.pluses.push({ id, x: loc[0], y: -loc[1] });
            reg(id, { x: loc[0], y: loc[1] }, (dx, dy) => { loc[0] += dx; loc[1] -= dy; });
        } else if (n.type === 'text' && n.data?.position) {
            const d = n.data, p = d.position!, id = newId(doc);
            let text = 'text';
            try { text = ((JSON.parse(d.content ?? '{}') as { blocks?: Array<{ text?: string }> }).blocks ?? []).map((b) => b.text ?? '').join('\n') || text; } catch { /* keep the stand-in */ }
            doc.texts.push({ id, x: p.x + text.length * 0.15, y: -p.y, text });
            reg(id, { ...p }, (dx, dy) => shift(dx, dy, p, ...(d.pos ?? [])));
        }
    }
    const things = () => [...doc.atoms, ...doc.pluses, ...doc.texts].map((t) => [t.id, t.x, t.y] as const).concat(doc.arrows.map((a) => [a.id, a.x1, a.y1] as const));
    const before = new Map(things().map(([id, x, y]) => [id, { x, y }]));
    arrange(doc, how, picked ? sel : null);
    for (const [id, x, y] of things()) { const b = before.get(id)!; if (Math.abs(x - b.x) > 1e-9 || Math.abs(y - b.y) > 1e-9) moves.get(id)!(x - b.x, y - b.y); }
    return JSON.stringify(o);
}

type Pool<T> = { get(id: number): T | undefined; forEach(f: (v: T, id: number) => void): void };
interface KetcherStruct { atoms: Pool<{ pp: Pt }>; rxnArrows: Pool<{ pos: Pt[] }>; rxnPluses: Pool<{ pp: Pt }>; texts: Pool<{ position: Pt }> }
export interface KetcherLike { getKet(): Promise<string>; setMolecule(s: string): Promise<void>; editor: { struct(): KetcherStruct; selection(s?: Record<string, number[]> | null): Record<string, number[]> | null } }

/** Line up the selection in an open Ketcher window, or everything when nothing is selected. */
export async function lineUpInKetcher(k: KetcherLike, how: Arrange): Promise<void> {
    const s = k.editor.struct(), sel = k.editor.selection();
    const pts: Pt[] = [];
    const take = (p: Pt | undefined) => { if (p) pts.push({ x: p.x, y: -p.y }); };
    for (const id of sel?.atoms ?? []) take(s.atoms.get(id)?.pp);
    for (const id of sel?.rxnArrows ?? []) take(s.rxnArrows.get(id)?.pos[0]);
    for (const id of sel?.rxnPluses ?? []) take(s.rxnPluses.get(id)?.pp);
    for (const id of sel?.texts ?? []) take(s.texts.get(id)?.position);
    await k.setMolecule(lineUpKet(await k.getKet(), how, pts.length ? pts : null));
}

// ---------------------------------------------------------------- check
/** Positions (KET coordinates) of the atoms in the order in which parseAny reads them. */
function ketAtomPositions(ket: string): Pt[] {
    const o = JSON.parse(ket) as Record<string, unknown> & { root?: { nodes?: KetNode[] } };
    return (o.root?.nodes ?? []).flatMap((n) => { const m = n.$ref ? o[n.$ref] as KetMolecule : null; return m?.type === 'molecule' ? (m.atoms ?? []).map((a) => ({ x: a.location?.[0] ?? 0, y: a.location?.[1] ?? 0 })) : []; });
}
export interface KetProblem extends Problem { at: Pt[] }
export function checkKet(ket: string): KetProblem[] {
    const doc = parseAny(ket, 'ket'), pos = ketAtomPositions(ket);
    const index = new Map(doc.atoms.map((a, i) => [a.id, i]));
    return checkDrawing(doc).map((p) => ({ ...p, at: p.atoms.map((id) => pos[index.get(id) ?? -1]).filter((x) => !!x) }));
}
/** Select the atoms a problem is about. */
export function showInKetcher(k: KetcherLike, at: Pt[]) {
    const ids: number[] = [];
    k.editor.struct().atoms.forEach((a, id) => { if (at.some((p) => near(p, { x: a.pp.x, y: -a.pp.y }))) ids.push(id); });
    k.editor.selection(ids.length ? { atoms: ids } : null);
}

interface Checked { name: string; line: number | null; problems: Problem[]; error?: string }
const BLOCK_FORMATS = ['smiles', 'mol', 'sdf', 'rxn', 'cdxml', 'ket'];
const check = (data: string, format: string, name: string, line: number | null): Checked => {
    try { return { name, line, problems: checkDrawing(parseAny(data, format as Parameters<typeof parseAny>[1])) }; }
    catch { return { name, line, problems: [], error: 'Could not be read' }; }
};

/** Check every structure block and embedded structure file of a note. */
export async function checkNote(plugin: ChemEditPlugin, text: string, path: string): Promise<Checked[]> {
    const out: Checked[] = [], lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
        const open = /^\s*(`{3,}|~{3,})\s*([\w-]+)\s*$/.exec(lines[i]);
        if (open) {
            let j = i + 1;
            while (j < lines.length && !lines[j].trim().startsWith(open[1])) j++;
            const fmt = open[2].toLowerCase(), body = lines.slice(i + 1, j);
            if (fmt === 'smiles') body.forEach((l, k) => { const { smiles, name } = splitNamedSmiles(l); if (smiles && !/\[\[/.test(l)) out.push(check(smiles, 'smiles', name || smiles.slice(0, 40), i + 1 + k)); });
            else if (BLOCK_FORMATS.includes(fmt) && !/^\s*!?\[\[/.test(body.join('\n'))) out.push(check(body.join('\n'), fmt, `${fmt} block`, i));
            i = j;
            continue;
        }
        for (const m of lines[i].matchAll(/!\[\[([^\]|#]+)[^\]]*\]\]/g)) {
            const f = plugin.app.metadataCache.getFirstLinkpathDest(m[1].trim(), path);
            const ext = f?.extension.toLowerCase() ?? '';
            if (f && (ext === 'cdx' || (ext !== 'smiles' && BLOCK_FORMATS.includes(ext)))) out.push(check(await readStructureFile(plugin, f), ext === 'cdx' ? 'cdxml' : ext, f.name, i));
        }
    }
    return out;
}
export async function checkFile(plugin: ChemEditPlugin, file: TFile): Promise<Checked[]> {
    const ext = file.extension.toLowerCase();
    return [check(await readStructureFile(plugin, file), ext === 'cdx' ? 'cdxml' : ext, file.name, null)];
}

export class CheckModal extends Modal {
    constructor(app: App, private results: Checked[], private goTo?: (line: number) => void) { super(app); }
    onOpen() {
        const bad = this.results.filter((r) => r.problems.length || r.error);
        this.titleEl.setText('Check structures');
        const n = this.results.length;
        this.contentEl.createEl('p', { text: !n ? 'No structures found.' : !bad.length ? `${n} structure${n === 1 ? '' : 's'} checked, nothing to report.` : `${bad.length} of ${n} structure${n === 1 ? '' : 's'} to look at.` });
        for (const r of bad) {
            const head = this.contentEl.createDiv({ cls: 'chemedit-check-name', text: r.name });
            if (r.line !== null && this.goTo) { head.addClass('is-link'); head.onclick = () => { this.close(); this.goTo!(r.line!); }; }
            const ul = this.contentEl.createEl('ul', { cls: 'chemedit-check-list' });
            if (r.error) ul.createEl('li', { cls: 'is-error', text: r.error });
            for (const p of r.problems) ul.createEl('li', { cls: p.level === 'error' ? 'is-error' : '', text: p.message });
        }
        this.contentEl.createEl('p', { cls: 'ce-lab-muted', text: 'Looks for too many bonds, forgotten wedges, unbalanced charges, unknown labels, overlaps and compound numbers. Red: wrong as drawn. The rest may be intended.' });
    }
    onClose() { this.contentEl.empty(); }
}

// ---------------------------------------------------------------- unsaved drawings
/** The last unsaved drawing, kept in Obsidian's local storage of this vault on this computer only. */
export interface Draft { ket: string; at: number; open: boolean }
const DRAFT_KEY = 'chemedit-draft';
type LocalStore = { loadLocalStorage?(k: string): unknown; saveLocalStorage?(k: string, v: unknown): void };
export function saveDraft(app: App, d: Draft | null) {
    try { (app as unknown as LocalStore).saveLocalStorage?.(DRAFT_KEY, d ? JSON.stringify(d) : null); } catch { /* storage full: drawing goes on without a copy */ }
}
export function loadDraft(app: App): Draft | null {
    try {
        const v = (app as unknown as LocalStore).loadLocalStorage?.(DRAFT_KEY);
        const d = (typeof v === 'string' ? JSON.parse(v) : v) as Draft | null;
        return d && typeof d.ket === 'string' ? d : null;
    } catch { return null; }
}
/** Tell the user once when Obsidian was closed or crashed with an unsaved drawing open. */
export function announceDraft(app: App) {
    const d = loadDraft(app);
    if (!d?.open) return;
    saveDraft(app, { ...d, open: false });
    new Notice('An unsaved drawing was kept. Run the command "Recover the last unsaved drawing" to get it back.', 12000);
}
export function activeEditor(app: App) { return app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null; }
