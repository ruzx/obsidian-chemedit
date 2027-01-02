// KetcherModal.ts
import { App, Menu, Modal, Notice, Setting } from 'obsidian';
import React from 'react';
import ReactDOM from 'react-dom';
import KetcherReact from './KetcherLazy';
import type ChemEditPlugin from './main';
import { LINE_UP, checkKet, lineUpInKetcher, loadDraft, saveDraft, showInKetcher, type KetProblem } from './KetcherTools';
import { createFile, extractDataFromSvg, embedDataInSvg, createRoot, getKetcherStyleSettings, applyCDXMLStyle } from './utils';

export class KetcherModal extends Modal {
    plugin: ChemEditPlugin; 
    initialData: string; 
    format: string; 
    onSave: (data: string, isFile: boolean, format?: string) => void; 
    ketcherInstance: any = null; 
    reactRoot: any = null; 
    isSavingAsFile: string | null = null;
    opts: { title?: string; saveLabel?: string; recovered?: boolean };
    private changed = false; private saved = false; private closedByButton = false;
    private watchTimer: number | undefined;
    private onDrawingChange: () => void = () => {};
    
    constructor(plugin: ChemEditPlugin, initialData: string, format: string, onSave: (data: string, isFile: boolean, format?: string) => void, opts: { title?: string; saveLabel?: string; recovered?: boolean } = {}) {
        super(plugin.app); 
        this.opts = opts;
        this.plugin = plugin; 
        this.initialData = initialData; 
        this.format = format; 
        this.onSave = onSave;
    }
    
    onOpen() {
        this.plugin.destroyHeadlessKetcher(); 
        const { contentEl } = this; 
        contentEl.empty();
        
        if (this.format === 'svg') { 
            const ex = extractDataFromSvg(this.initialData); 
            if (ex) { 
                this.initialData = ex.data; 
            } 
        }
        
        this.modalEl.setCssStyles({ width: "85vw", height: "85vh" }); 
        contentEl.setCssStyles({ height: this.opts.title ? "calc(100% - 48px)" : "100%", display: "flex", flexDirection: "column" });
        
        const reactContainer = contentEl.createDiv({ cls: 'chemedit-ketcher' });
        reactContainer.toggleClass('is-dark', this.plugin.settings.darkEditor && activeDocument.body.hasClass('theme-dark'));
        reactContainer.setCssStyles({ flex: "1 1 auto", width: "100%", minHeight: "400px", position: "relative" });
        
        const element = React.createElement(KetcherReact, {
            data: this.initialData, 
            onInit: async (ketcher: any) => { 
                this.ketcherInstance = ketcher; 
                
                // --- Apply custom publication styles (ACS 1996, RSC, Wiley, etc.) ---
                const styleSettings = getKetcherStyleSettings(this.plugin.settings.drawingStyle);
                if (Object.keys(styleSettings).length > 0) {
                    try { 
                        await ketcher.setSettings(styleSettings); 
                    } catch (e) {
                        console.warn("ChemEdit: Failed to apply Ketcher style settings.", e);
                    } 
                } 
            }, 
            onChange: () => this.onDrawingChange()
        });
        
        if (createRoot) { 
            this.reactRoot = createRoot(reactContainer); 
            this.reactRoot.render(element); 
        } else { 
            ReactDOM.render(element, reactContainer); 
        }

        const btnContainer = contentEl.createDiv(); 
        btnContainer.setCssStyles({ display: "flex", justifyContent: "flex-end", marginTop: "10px", paddingTop: "10px", gap: "10px" });
        
        if (this.opts.title) this.setTitle(this.opts.title);
        this.addTools(btnContainer, reactContainer);
        const saveBtn = btnContainer.createEl("button", { text: this.opts.saveLabel || "Save", cls: "mod-cta" }); 
        const saveFileBtn = btnContainer.createEl("button", { text: "Save as File..." }); 
        const cancelBtn = btnContainer.createEl("button", { text: "Cancel" });

        const doSave = async (formatToGet: string) => {
            if (!this.ketcherInstance || (!this.ketcherInstance.editor && !this.ketcherInstance.server)) { 
                new Notice("Ketcher is still initializing..."); 
                return; 
            }
            try {
                let resultData = ""; 
                let finalFormat = formatToGet.toLowerCase(); 
                const isPolyglotSvg = finalFormat === 'svg' || finalFormat === 'ketcher.svg';
                
                try {
                    if (isPolyglotSvg) {
                        const ket = await this.ketcherInstance.getKet(); 
                        let svgText = ""; 
                        const img = await this.ketcherInstance.generateImage(ket, { outputFormat: 'svg' });
                        
                        if (typeof img === 'string') { 
                            if (img.startsWith('data:image/svg+xml;base64,')) svgText = atob(img.split(',')[1]); 
                            else if (img.startsWith('data:image/svg+xml;utf8,')) svgText = decodeURIComponent(img.split(',')[1]); 
                            else svgText = img; 
                        } else if (img instanceof Blob) { 
                            svgText = await img.text(); 
                        }
                        
                        resultData = embedDataInSvg(svgText, ket, 'ket'); 
                        finalFormat = 'svg'; 
                    } else {
                        const k = this.ketcherInstance;
                        
                        // Handle strict fallbacks so we don't save MOL text inside a .cdxml extension
                        switch(finalFormat) {
                            case 'smiles': 
                            case 'smi':
                                resultData = await k.getSmiles(); 
                                finalFormat = 'smiles';
                                break;
                            case 'ket': 
                                resultData = await k.getKet(); 
                                break;
                            case 'cdxml': 
                                try {
                                    resultData = typeof k.getCDXml === 'function' ? await k.getCDXml() : await k.getCdxml();
                                    // Inject our custom Publication style measurements directly into the raw XML string
                                    resultData = applyCDXMLStyle(resultData, this.plugin.settings.drawingStyle);
                                } catch  {
                                    new Notice("CDXML export failed (likely complex reaction). Saving as .mol instead.");
                                    resultData = await k.getMolfile();
                                    finalFormat = "mol";
                                    if (this.isSavingAsFile) {
                                        this.isSavingAsFile = this.isSavingAsFile.replace(/\.cdxml$/i, '.mol');
                                    }
                                }
                                break;
                            case 'rxn': 
                                try {
                                    resultData = typeof k.getRxn === 'function' ? await k.getRxn() : await k.getRxnfile();
                                } catch  {
                                    new Notice("RXN export failed. Saving as .mol instead.");
                                    resultData = await k.getMolfile();
                                    finalFormat = "mol";
                                    if (this.isSavingAsFile) {
                                        this.isSavingAsFile = this.isSavingAsFile.replace(/\.rxn$/i, '.mol');
                                    }
                                }
                                break;
                            case 'sdf':
                            case 'rdf':
                            case 'cml': {
                                // Use Ketcher's real writers (previously these silently wrote MOL data)
                                const getter = finalFormat === 'sdf' ? k.getSdf : finalFormat === 'rdf' ? k.getRdf : k.getCml;
                                if (typeof getter === 'function') { resultData = await getter.call(k); break; }
                                new Notice(`${finalFormat.toUpperCase()} export is not available in this Ketcher build. Saving as .mol instead.`);
                                resultData = await k.getMolfile();
                                finalFormat = "mol";
                                if (this.isSavingAsFile) this.isSavingAsFile = this.isSavingAsFile.replace(/\.(sdf|rdf|cml)$/i, '.mol');
                                break;
                            }
                            case 'inchi': case 'smarts': case 'fasta': case 'sequence': case 'idt': case 'helm': case 'biln': {
                                const getter = { inchi: 'getInchi', smarts: 'getSmarts', fasta: 'getFasta', sequence: 'getSequence', idt: 'getIdt' }[finalFormat];
                                // never put MOL data into a file or block of another format
                                if (!getter || typeof k[getter] !== 'function') { new Notice(`Ketcher cannot write ${finalFormat.toUpperCase()}. Nothing was changed; use "Save as File..." to keep this drawing in another format.`, 8000); return; }
                                resultData = await k[getter]();
                                break;
                            }
                            default: 
                                resultData = await k.getMolfile(); 
                                finalFormat = 'mol'; // say what it is, so it never replaces a file of another format
                                break;
                        }
                    }
                } catch  {
                    resultData = await this.ketcherInstance.getKet(); 
                    finalFormat = "ket"; 
                    new Notice(`Standard export failed. Saved as fallback Ketcher Native (.ket) format.`);
                    if (this.isSavingAsFile) { 
                        this.isSavingAsFile = this.isSavingAsFile.replace(/\.[a-zA-Z0-9]+$/i, '.ket'); 
                    }
                }

                if (this.isSavingAsFile) { 
                    let finalFileName = this.isSavingAsFile; 
                    let counter = 1;
                    while (this.plugin.app.vault.getAbstractFileByPath(finalFileName)) {
                        finalFileName = this.isSavingAsFile.replace(/\.([a-zA-Z0-9]+)$/, `-${counter}.$1`); 
                        counter++;
                    }
                    await createFile(this.plugin.app, finalFileName, resultData); 
                    this.onSave(`[[${finalFileName}]]`, true, finalFormat); 
                } else { 
                    this.onSave(resultData, false, finalFormat); 
                }
                this.saved = true;
                this.close();
            } catch  { 
                new Notice("Error saving from Ketcher."); 
            }
        };

        saveBtn.onclick = () => doSave(this.format);
        saveFileBtn.onclick = () => {
            new SaveFileModal(this.plugin.app, (filename, selectedFormat) => {
                let safeName = filename.trim(); 
                safeName = safeName.replace(/\.(mol|cdxml|ket|sdf|rxn|svg|smi|smiles)$/i, '');
                
                // Map the dropdown format string to the actual file extension
                let ext = selectedFormat;
                if (selectedFormat === 'ketcher.svg') ext = 'svg';
                if (selectedFormat === 'smiles') ext = 'smi'; // standardized file extension for smiles
                
                safeName += '.' + ext;
                this.isSavingAsFile = safeName; 
                void doSave(selectedFormat);
            }).open();
        };
        cancelBtn.onclick = () => { this.closedByButton = true; this.close(); };
    }

    /** Check and Line up buttons, and a copy of the drawing while it is unsaved. */
    private addTools(bar: HTMLElement, canvas: HTMLElement) {
        const ready = () => !!this.ketcherInstance?.editor;
        const checkBtn = bar.createEl("button", { text: "Check", cls: "chemedit-check-btn" });
        const lineBtn = bar.createEl("button", { text: "Line up" });
        lineBtn.title = "Line up the selected structures, arrows and texts, or everything if nothing is selected";
        bar.createDiv({ cls: "chemedit-bar-space" });

        let problems: KetProblem[] = [];
        const showCheck = (ket: string) => {
            try { problems = checkKet(ket); } catch { problems = []; checkBtn.setText("Check"); return; }
            checkBtn.setText(problems.length ? `⚠ ${problems.length} to check` : "✓ Checked");
            checkBtn.toggleClass("is-error", problems.some((p) => p.level === "error"));
            checkBtn.title = problems.map((p) => p.message).join("\n") || "Nothing to report";
        };
        checkBtn.onclick = async (e) => {
            if (!ready()) return;
            try { showCheck(await this.ketcherInstance.getKet()); } catch { return; }
            if (!problems.length) { new Notice("Nothing to report in this drawing"); return; }
            const menu = new Menu();
            for (const p of problems.slice(0, 15)) menu.addItem((i) => i.setTitle(p.message).setIcon(p.level === "error" ? "circle-x" : "info").onClick(() => showInKetcher(this.ketcherInstance, p.at)));
            menu.showAtMouseEvent(e);
        };
        lineBtn.onclick = (e) => {
            if (!ready()) return;
            const menu = new Menu();
            for (const [how, label] of LINE_UP) menu.addItem((i) => i.setTitle(label).onClick(async () => {
                try { await lineUpInKetcher(this.ketcherInstance, how); } catch (err) { console.error("ChemEdit: line up failed", err); new Notice("Could not line up this drawing"); }
            }));
            menu.showAtMouseEvent(e);
        };

        // changes made while the drawing loads are not the user's
        let touched = false;
        for (const ev of ["pointerdown", "keydown", "paste", "drop"]) this.modalEl.addEventListener(ev, () => { touched = true; }, true);
        this.onDrawingChange = () => {
            if (touched) this.changed = true;
            window.clearTimeout(this.watchTimer);
            this.watchTimer = window.setTimeout(() => { void (async () => {
                if (!ready() || !canvas.isConnected) return;
                try {
                    const ket: string = await this.ketcherInstance.getKet();
                    if (!canvas.isConnected || this.saved) return;
                    showCheck(ket);
                    if (this.changed) saveDraft(this.app, { ket, at: Date.now(), open: true });
                } catch { /* half-drawn: the next change tries again */ }
            })(); }, 1200);
        };
    }
    
    onClose() {
        window.clearTimeout(this.watchTimer);
        this.onDrawingChange = () => {};
        if (this.changed || (this.saved && this.opts.recovered)) {
            const d = this.saved ? null : loadDraft(this.app);
            saveDraft(this.app, d ? { ...d, open: false } : null);
            if (d && !this.closedByButton) new Notice('Closed without saving. The command "Recover the last unsaved drawing" brings it back.', 8000);
        }
        try { 
            const editor = this.ketcherInstance?.editor; 
            if (editor) { 
                if (editor.events) { 
                    editor.events = { on: () => {}, off: () => {}, emit: () => {} }; 
                } 
                if (editor.shortcuts && typeof editor.shortcuts.disable === 'function') { 
                    editor.shortcuts.disable(); 
                } 
            } 
        } catch  { /* not needed here */ }
        
        const container = this.contentEl.querySelector("div");
        if (container) { 
            if (this.reactRoot) { 
                this.reactRoot.unmount(); 
                this.reactRoot = null; 
            } else { 
                ReactDOM.unmountComponentAtNode(container); 
            } 
        }
        this.contentEl.empty(); 
        
        // Reboot the headless engine now that the modal is closed to handle future rendering requests
        this.plugin.bootHeadlessKetcher(); 
    }
}

export class SaveFileModal extends Modal {
    onSubmit: (filename: string, format: string) => void; 
    filename: string = ""; 
    format: string = "cdxml";
    
    constructor(app: App, onSubmit: (filename: string, format: string) => void) { 
        super(app); 
        this.onSubmit = onSubmit; 
    }
    
    onOpen() {
        const { contentEl } = this; 
        contentEl.createEl("h3", { text: "Save as File..." });
        
        new Setting(contentEl)
            .setName("Filename")
            .addText(text => text
                .setPlaceholder("molecule")
                .onChange(value => { this.filename = value; })
                .inputEl.addEventListener("keypress", (e) => { 
                    if (e.key === "Enter" && this.filename) { this.submit(); } 
                })
            );
            
        new Setting(contentEl)
            .setName("Format")
            .addDropdown(drop => drop
                .addOption("cdxml", ".cdxml")
                .addOption("mol", ".mol")
                .addOption("ket", ".ket")
                .addOption("rxn", ".rxn")
                .addOption("ketcher.svg", ".svg")
                .addOption("smiles", ".smi")
                .setValue("cdxml")
                .onChange(value => { this.format = value; })
            );
            
        new Setting(contentEl)
            .addButton(btn => btn
                .setButtonText("Save File")
                .setCta()
                .onClick(() => this.submit())
            );
            
        window.setTimeout(() => { 
            const input = contentEl.querySelector('input[type="text"]') as HTMLInputElement; 
            if (input) input.focus(); 
        }, 50);
    }
    
    submit() { 
        if (this.filename.trim()) { 
            this.onSubmit(this.filename, this.format); 
            this.close(); 
        } else { 
            new Notice("Please enter a filename."); 
        } 
    }
    
    onClose() { 
        this.contentEl.empty(); 
    }
}