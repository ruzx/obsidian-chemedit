// ChemDrawFiles.ts
// ChemDraw's binary .cdx files (shown, never overwritten) and ChemDraw drawings inside Word, PowerPoint and Excel files.
import { FileView, MarkdownView, Modal, Notice, Setting, TFile, WorkspaceLeaf, normalizePath } from 'obsidian';
import type { Editor } from 'obsidian';
import type ChemEditPlugin from './main';
import { parseCdx } from './universal/chem/cdx';
import { writeCdxml, parseAny, serialize } from './universal/chem/index';
import type { ChemDoc } from './universal/chem/model';
import { drawingsInOffice, OFFICE_EXT, type OfficeDrawing } from './universal/chem/office';
import { createErrorCard, namespaceSvgIds, setSvg } from './utils';

export const CDX_VIEW_TYPE = 'chemedit-cdx-view';
export const isOfficeFile = (name: string) => OFFICE_EXT.includes((name.split('.').pop() ?? '').toLowerCase());

/** Draw with ChemEdit's own renderer, which keeps ChemDraw's arrows, colours, captions and text styles. */
export function drawOwn(plugin: ChemEditPlugin, doc: ChemDoc, maxHeight?: number): HTMLElement {
    const box = createDiv();
    box.className = 'chemedit-own-drawing';
    setSvg(box, namespaceSvgIds(plugin.uni.svgFor(doc, maxHeight ? { maxHeight } : {})));
    return box;
}

/** Text of a structure file. A binary .cdx file is read as the CDXML it stands for; '' when it cannot be read. */
export async function readStructureFile(plugin: ChemEditPlugin, file: TFile): Promise<string> {
    if (file.extension.toLowerCase() !== 'cdx') return plugin.app.vault.read(file);
    try { return writeCdxml(parseCdx(await plugin.app.vault.readBinary(file))); }
    catch (e) { console.error('ChemEdit: could not read a .cdx file', e); return ''; }
}

/** A path that does not exist yet: "a.cdxml", "a 2.cdxml", … */
function freePath(plugin: ChemEditPlugin, folder: string, stem: string, ext: string): string {
    const base = (folder && folder !== '/' ? folder.replace(/\/+$/, '') + '/' : '') + stem;
    let path = normalizePath(`${base}.${ext}`);
    for (let n = 2; plugin.app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${base} ${n}.${ext}`);
    return path;
}

/**
 * Save an edited drawing into its file, but only when the data is in the file's own format. Otherwise (Ketcher could
 * not write that format) the file stays as it is and the drawing goes into a new file next to it.
 * Returns true when the file itself was changed.
 */
export async function saveStructureFile(plugin: ChemEditPlugin, file: TFile, data: string, format: string): Promise<boolean> {
    const ext = file.extension.toLowerCase(), got = format.toLowerCase();
    if (ext === got || (ext === 'smi' && got === 'smiles')) { await plugin.app.vault.modify(file, data); return true; }
    const other = await plugin.app.vault.create(freePath(plugin, file.parent?.path ?? '', file.basename, got === 'smiles' ? 'smi' : got), data);
    new Notice(`This drawing could not be saved as .${ext}. It is in the new file ${other.name}; ${file.name} is unchanged.`, 10000);
    return false;
}

/** .cdx files are only read: editing makes a .cdxml copy next to the file and opens that. */
export async function editCdxCopy(plugin: ChemEditPlugin, file: TFile): Promise<void> {
    const text = await readStructureFile(plugin, file);
    if (!text) { new Notice(`Could not read ${file.name}`); return; }
    const copy = await plugin.app.vault.create(freePath(plugin, file.parent?.path ?? '', file.basename, 'cdxml'), text);
    new Notice(`Saved an editable copy as ${copy.name}. ${file.name} is unchanged.`);
    await plugin.app.workspace.getLeaf('tab').openFile(copy);
}

/** A flat copy to edit, for files that a flat drawing must not replace (3D coordinates). */
export async function editStructureCopy(plugin: ChemEditPlugin, file: TFile): Promise<void> {
    try {
        const text = serialize(parseAny(await readStructureFile(plugin, file), file.extension.toLowerCase() as never), 'cdxml');
        const copy = await plugin.app.vault.create(freePath(plugin, file.parent?.path ?? '', file.basename, 'cdxml'), text);
        new Notice(`Saved an editable copy as ${copy.name}. ${file.name} is unchanged.`);
        await plugin.app.workspace.getLeaf('tab').openFile(copy);
    } catch { new Notice(`Could not read ${file.name}`); }
}

export class CdxFileView extends FileView {
    constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); }
    getViewType() { return CDX_VIEW_TYPE; }
    getDisplayText() { return this.file ? this.file.name : 'ChemDraw file'; }
    getIcon() { return 'hexagon'; }
    canAcceptExtension(ext: string) { return ext.toLowerCase() === 'cdx'; }

    async onLoadFile(file: TFile) {
        const el = this.contentEl;
        el.empty();
        const bar = el.createDiv({ cls: 'chemedit-cdx-bar' });
        bar.createSpan({ cls: 'ce-lab-muted', text: 'ChemDraw .cdx files are shown here and never changed.' });
        const edit = bar.createEl('button', { text: 'Edit a copy (.cdxml)' });
        edit.onclick = () => { void editCdxCopy(this.plugin, file); };
        const body = el.createDiv({ cls: 'chemedit-cdx-body' });
        const text = await readStructureFile(this.plugin, file);
        if (this.file !== file) return;
        try {
            if (!text) throw new Error('unreadable');
            body.appendChild(drawOwn(this.plugin, parseAny(text, 'cdxml'), 2000));
        } catch { body.appendChild(createErrorCard(`Could not read ${file.name}`)); edit.disabled = true; }
    }
    async onUnloadFile() { this.contentEl.empty(); }
}

// ---------------------------------------------------------------- Word, PowerPoint, Excel
/** Choose an Office file on this computer. It is only read. */
export function pickOfficeFile(plugin: ChemEditPlugin): void {
    const editor = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null;
    const inp = createEl('input', { type: 'file', attr: { accept: OFFICE_EXT.map((e) => '.' + e).join(',') } });
    inp.onchange = async () => {
        const f = inp.files?.[0];
        if (f) await openOffice(plugin, f.name, await f.arrayBuffer(), plugin.settings.mediaSavePath || '', editor);
    };
    inp.click();
}

/** Show the drawings of an Office file; `folder` is where chosen drawings are saved, `editor` where they are embedded. */
export async function openOffice(plugin: ChemEditPlugin, name: string, data: ArrayBuffer, folder: string, editor: Editor | null): Promise<void> {
    try {
        const { drawings, failed } = await drawingsInOffice(new Uint8Array(data));
        if (!drawings.length) {
            new Notice(failed ? `${name} contains ChemDraw data, but it could not be read.` : `${name} has no editable ChemDraw drawing. Drawings pasted as pictures cannot be opened.`, 8000);
            return;
        }
        new OfficeModal(plugin, name, drawings, failed, folder, editor).open();
    } catch (e) { new Notice(`Could not open ${name}: ${e instanceof Error ? e.message : String(e)}`, 8000); }
}

/** "Slide 3", "Slide 3, drawing 2", "Drawing 1" */
export function drawingLabels(drawings: Array<{ place: string }>): string[] {
    const total = new Map<string, number>(), seen = new Map<string, number>();
    for (const d of drawings) total.set(d.place, (total.get(d.place) ?? 0) + 1);
    return drawings.map((d) => {
        const n = (seen.get(d.place) ?? 0) + 1;
        seen.set(d.place, n);
        return !d.place ? `Drawing ${n}` : total.get(d.place)! > 1 ? `${d.place}, drawing ${n}` : d.place;
    });
}

class OfficeModal extends Modal {
    constructor(private plugin: ChemEditPlugin, private name: string, private drawings: OfficeDrawing[], private failed: number, private folder: string, private editor: Editor | null) { super(plugin.app); }

    onOpen() {
        this.modalEl.addClass('chemedit-office-modal');
        const n = this.drawings.length, labels = drawingLabels(this.drawings);
        this.titleEl.setText(`${n} ChemDraw drawing${n === 1 ? '' : 's'} in ${this.name}`);
        this.contentEl.createDiv({ cls: 'ce-lab-muted', text: `Click a drawing to save it as .cdxml${this.editor ? ' and show it in your note' : ' and open it'}. The Office file is not changed.${this.failed ? ` ${this.failed} more could not be read.` : ''}` });
        const grid = this.contentEl.createDiv({ cls: 'chemedit-office-grid' });
        this.drawings.forEach((d, i) => {
            const b = grid.createEl('button', { cls: 'chemedit-office-item' });
            try { b.appendChild(drawOwn(this.plugin, d.doc, 150)); } catch { /* the label is enough */ }
            b.createDiv({ text: labels[i] });
            b.onclick = () => { void this.take([i], labels); };
        });
        if (n > 1) new Setting(this.contentEl).addButton((b) => b.setButtonText(`Save all ${n}`).onClick(() => { void this.take(this.drawings.map((_, i) => i), labels); }));
    }
    onClose() { this.contentEl.empty(); }

    private async take(which: number[], labels: string[]) {
        this.close();
        const { vault, workspace, fileManager } = this.plugin.app;
        const dir = normalizePath(this.folder || '/');
        try {
            if (dir !== '/' && !vault.getAbstractFileByPath(dir)) await vault.createFolder(dir);
            const stem = this.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|#^[\]]+/g, '-');
            const files: TFile[] = [];
            for (const i of which) {
                const part = labels[i].replace(',', '').replace(/[\\/:*?"<>|#^[\]]+/g, '-').toLowerCase();
                files.push(await vault.create(freePath(this.plugin, dir, `${stem} ${part}`, 'cdxml'), writeCdxml(this.drawings[i].doc)));
            }
            if (this.editor) {
                const note = workspace.getActiveFile()?.path ?? '';
                this.editor.replaceSelection(files.map((f) => '\n!' + fileManager.generateMarkdownLink(f, note).replace(/^!/, '') + '\n').join(''));
            } else if (files.length === 1) await workspace.getLeaf('tab').openFile(files[0]);
            new Notice(files.length === 1 ? `Saved ${files[0].path}` : `Saved ${files.length} drawings in ${dir}`);
        } catch (e) { new Notice(`Could not save: ${e instanceof Error ? e.message : String(e)}`, 8000); }
    }
}
