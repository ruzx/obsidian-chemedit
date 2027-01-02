// ChemFileView.ts
import { TextFileView, WorkspaceLeaf, Notice } from 'obsidian';
import type ChemEditPlugin from './main';
import { saveStructureFile } from './ChemDrawFiles';
import { KetcherModal } from './KetcherModal';
import { createErrorCard, setHtml } from './utils';

export const CHEM_FILE_VIEW_TYPE = "chem-file-view";

export class ChemFileView extends TextFileView {
    plugin: ChemEditPlugin; 
    constructor(leaf: WorkspaceLeaf, plugin: ChemEditPlugin) { super(leaf); this.plugin = plugin; }
    getViewType() { return CHEM_FILE_VIEW_TYPE; } 
    getDisplayText() { return this.file ? this.file.name : "Molecule View"; } 
    getIcon() { return "hexagon"; } 
    getViewData() { return this.data; }
    
    async setViewData(data: string, clear: boolean) {
        this.data = data; const container = this.contentEl; container.empty();
        const wrapper = container.createDiv(); wrapper.setCssStyles({ display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%", cursor: "pointer" }); wrapper.title = "Double-click to edit"; setHtml(wrapper, `<div class="color-text-muted">Loading preview...</div>`);
        const ext = this.file?.extension.toLowerCase() ?? '';
        // formats that Ketcher can also write are saved as what they are (before, a .ket file was saved as MOL)
        const format = ['cdxml', 'ket', 'rxn', 'sdf', 'inchi', 'smarts', 'fasta', 'sequence', 'idt', 'helm'].includes(ext) ? ext : 'mol';
        
        window.requestAnimationFrame(() => { void (async () => { 
            const previewEl = await this.plugin.renderMoleculeToPreview(data, format); 
            wrapper.empty(); 
            if (previewEl) { wrapper.appendChild(previewEl); } 
            else { wrapper.appendChild(createErrorCard("Failed to load view")); } 
        })(); });
        
        wrapper.ondblclick = () => {
            new KetcherModal(this.plugin, this.data, format, (newData, isFile, newFormat) => { void (async () => {
                if (isFile) { new Notice(`Saved as new file: ${newData}`); return; }
                if (this.file && (newFormat || format) !== ext) { if (!(await saveStructureFile(this.plugin, this.file, newData, newFormat || format))) return; }
                this.data = newData; this.requestSave(); void this.setViewData(newData, false); 
            })(); }).open();
        };
    }
    clear() { this.data = ""; this.contentEl.empty(); }
}