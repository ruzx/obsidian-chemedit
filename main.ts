// main.ts
import { markFrame } from './universal/plugin/frame';
import { Plugin, Command, MarkdownView, Editor, Notice, TFile, addIcon, parseYaml, ItemView, WorkspaceLeaf, debounce, normalizePath } from 'obsidian';
import { initExcalidrawBridge } from './ExcalidrawBridge';
import { initCanvasBridge } from './CanvasBridge';

import { obsidianLanguage, setLanguage } from './universal/i18n/i18n';

// Modular Imports 
import { ChemEditSettings, DEFAULT_SETTINGS, ChemEditSettingTab } from './Settings';
import { ChemEditAPI, buildChemEditAPI } from './ChemEditAPI';
import { CHEM_NAVIGATOR_VIEW_TYPE, ChemNavigatorView } from './ChemNavigator';
import { ChemRenderer } from './ChemRenderer';
import { KetcherModal } from './KetcherModal';
import { CHEM_FILE_VIEW_TYPE, ChemFileView } from './ChemFileView';
import { buildLivePreviewPlugin } from './LivePreview';

// Dashboards & Processors
import { LabView, LAB_VIEW, PageId } from './universal/plugin/lab';
import { PlanView, PLAN_VIEW, SynthesisPlanBlock } from './universal/plugin/synthplan';
import { SynthesisMapBlock } from './universal/plugin/synthmap';
import { LabEmbedBlock } from './universal/plugin/embeds';
import { CalcRenderer, calcBlock, insertCalc } from './universal/plugin/calcview';
import { registerMyCalcs } from './universal/plugin/mycalcs';
import { CALCS } from './universal/chem/calcs';
import { looksLikeSmiles } from './universal/chem/index';
import { BlockPicker } from './universal/plugin/inserts';
import { createUniHost, migrateOldDashboardSettings } from './universal/host';
import { openFeedback, captureErrors } from './universal/plugin/feedback';
import { AttachBlock, AnnotateModal, upgradeEmbeds, fileInbox, PhotoToExperimentModal } from './universal/plugin/attachments';
import { SiProjectModal } from './universal/plugin/sinote';
import { LabPhotoModal } from './universal/plugin/photocode';
import { pasteStructure as pasteChem, registerChemPaste } from './universal/plugin/chempaste';
import type { ChemPaste } from './universal/plugin/clipboard';
import { PhotoModal as UniPhotoModal, elnCtxForFile as uniElnCtx } from './universal/plugin/labbook';
import { setJournalStyle } from './universal/chem/journals';
import { inlineAt, inlineText } from './universal/chem/inline';
import type UniPlugin from './universal/plugin/main';

import { ElnRenderer, readEln, hasExperiment, toggleLock, redrawNotes } from './universal/plugin/eln';
import { RecordModal, checkRecords } from './universal/plugin/record';
import { setupOnline, SentModal } from './universal/plugin/net';
import { explainFile } from './universal/plugin/explainview';
import { exportEln, exportAll } from './universal/plugin/openexport';
import { backupIfDue, backupNow } from './universal/plugin/backup';
import { isLocked } from './universal/chem/elnlock';
import { STOCK_VIEW, StockFileView, stockMenu } from './universal/plugin/stockview';
import { elnGuard } from './universal/plugin/elnguard';
import { invalidateSharedSynthesis } from './universal/plugin/synthmap';
import { SharedElnRenderer, getCompoundLibrary, CompoundSuggestModal } from './SharedEln';
import { PolymerElnRenderer } from './PolymerEln';
import { BioElnRenderer } from './BioEln';
import { AnalyticalElnRenderer } from './AnalyticalEln';
import { OrganicHelpersRenderer } from './OrganicHelpers';
import { MatrixElnRenderer } from './MatrixEln';
import { takeStandardPhoto, saveMediaFile, TlcModal } from './SharedMedia';
import { ChemDataEngine } from './ChemDataEngine';
import { populateChemicalMenu } from './SharedContextMenu';

// Re-export utils so ExcalidrawBridge / CanvasBridge don't break
export { embedDataInSvg, extractDataFromSvg } from './utils';
import { EXTS_3D, extractDataFromSvg, applyCDXMLStyle, namespaceSvgIds, setHtml, setSvg, drawingClass } from './utils';
import type { ElnData } from './elntypes';
import { simpleCommand } from './universal/plugin/simple';
import { headerButtons, noteWith, StartModal } from './universal/plugin/start';
import { NmrBlock, nmrBlock } from './NmrView';
import { registerStructureTools, structureAt } from './universal/plugin/structcommands';
import { look3D, Model3DFileView, MODEL_VIEW_TYPE } from './universal/plugin/show3d';
import { Structure3DModal } from './universal/plugin/view3d';
import { docToSmiles, parseAny } from './universal/chem/index';
import { CDX_VIEW_TYPE, CdxFileView, editCdxCopy, isOfficeFile, openOffice, pickOfficeFile, readStructureFile, saveStructureFile } from './ChemDrawFiles';
import { CheckModal, activeEditor, announceDraft, checkFile, checkNote, loadDraft, splitNamedSmiles } from './KetcherTools';
import { UNITS_BLOCK, renderUnits } from './universal/units/block';
import { fileStamp, isoDate } from './universal/plugin/dates';

/** file types ChemEdit's own reader understands */
const parseExts = new Set(['mol', 'sdf', 'cdxml', 'cdx', 'ket', 'rxn', 'smi', 'cml', 'chemedit']);

export default class ChemEditPlugin extends Plugin {
    settings: ChemEditSettings;
    public api: ChemEditAPI; 
    public renderer: ChemRenderer;

    // DELEGATE RENDERER VARIABLES FOR BACKWARD COMPATIBILITY
    get headlessKetcher() { return this.renderer?.headlessKetcher; }
    get headlessQueue() { return this.renderer?.headlessQueue; }
    get isProcessingHeadless() { return this.renderer?.isProcessingHeadless; }
    set isProcessingHeadless(val) { if(this.renderer) this.renderer.isProcessingHeadless = val; }

    /** Adapter that gives the vendored Universal lab / plan modules their plugin object (settings, Ketcher editor, ...). */
    uni!: UniPlugin;

    cameraRibbonEl: HTMLElement | null = null;
    tlcRibbonEl: HTMLElement | null = null;
    elnRibbonEl: HTMLElement | null = null;
    dashboardRibbonEl: HTMLElement | null = null;
    navigatorRibbonEl: HTMLElement | null = null;

    getSupportedExts(): string[] { return [...new Set([...this.settings.supportedEmbedExtensions.split(',').map(s => s.trim().toLowerCase()).filter(s => s.length > 0), 'cdx'])]; }

    /** The 3D window for a structure text (SMILES, Molfile …). */
    show3D(data: string) {
        try { new Structure3DModal(this.app, parseAny(data), look3D(this.uni)).open(); }
        catch (e) { new Notice('3D view: ' + (e instanceof Error ? e.message : String(e))); }
    }

    /** Text of a structure file; binary .cdx files come as CDXML. */
    readStructureFile(file: TFile): Promise<string> { return readStructureFile(this, file); }

    async onload() {
        await this.loadSettings();
        setLanguage(this.settings.language, obsidianLanguage());
        this.register(captureErrors());
        this.renderer = new ChemRenderer(this);
        this.uni = createUniHost(this);
        setupOnline(this.app, () => this.settings.onlineLookup);
        setJournalStyle(this.settings.drawingStyle);
        this.api = buildChemEditAPI(this);
        // Obsidian 1.13 and later read all settings at once here, so everything they use must exist already
        this.addSettingTab(new ChemEditSettingTab(this.app, this));

        this.setupIcons();
        this.refreshRibbonIcons();
        this.registerViewsAndProcessors();
        this.registerCommands();
        this.registerContextMenus();
        this.updateHeaderButtons = headerButtons(this);
        this.addCommand({ id: 'simple-mode', name: 'Simple mode on or off', callback: async () => { await this.setSimple(!this.settings.simpleMode); new Notice(this.settings.simpleMode ? 'Simple mode is on: only the everyday commands and settings are shown.' : 'Simple mode is off: all commands and settings are shown.'); } });
        if (this.settings.enableEln) this.addCommand({ id: 'new-experiment', name: 'New experiment (ELN)', callback: () => this.uni.newExperiment() });
        this.addCommand({ id: 'open-start', name: 'Start: what would you like to do?', callback: () => this.openStart() });

        if (this.settings.enableExcalidrawBridge) initExcalidrawBridge(this);
        if (this.settings.enableCanvasBridge) initCanvasBridge(this);

        this.app.workspace.onLayoutReady(async () => {
            window.setTimeout(() => { void ChemDataEngine.init(); }, 2000); // whoever needs it earlier calls init() too
            announceDraft(this.app);
            if (this.firstRun) { void this.saveSettings(); this.openStart(); }
        });
    }

    onunload() {
        this.renderer?.destroy();
    }

    bootHeadlessKetcher() { this.renderer?.bootHeadlessKetcher(); }
    destroyHeadlessKetcher() { this.renderer?.destroyHeadlessKetcher(); }
    processHeadlessQueue() { void this.renderer?.processHeadlessQueue(); }
    
    renderMoleculeToPreview(data: string, format: string, isInline: boolean = false, overrideW?: number, overrideH?: number) {
        return this.renderer.renderMoleculeToPreview(data, format, isInline, overrideW, overrideH);
    }

    openKetcherModal(initialData: string, format: string, onSave: (data: string, isFile: boolean, newFormat?: string) => void) {
        new KetcherModal(this, initialData, format, onSave).open();
    }

    public openKetcherForFile(file: TFile, data: string, format: string, wrapper: HTMLElement) {
        let openData = data; let openFormat = format;
        if (format === 'svg') {
            const ex = extractDataFromSvg(data);
            if (ex) { openData = ex.data; openFormat = 'svg'; } 
            else { new Notice("Not a Ketcher SVG"); return; }
        }
        new KetcherModal(this, openData, openFormat, (newData: string, isFile: boolean, newFormat?: string) => { void (async () => {
            if (isFile) { new Notice(`Saved as new file: ${newData}. Please update the link.`); return; }
            if (!(await saveStructureFile(this, file, newData, newFormat || format))) return;
            setHtml(wrapper, `<span class="color-text-muted">Updating...</span>`);
            if ((newFormat || format) === 'svg') {
                wrapper.empty(); 
                const svgContainer = createDiv(); 
                setSvg(svgContainer, namespaceSvgIds(newData)); 
                const svgNode = svgContainer.querySelector('svg'); 
                if (svgNode) { svgNode.addClass("ce-k-svg-node"); } 
                wrapper.appendChild(svgContainer);
            } else {
                const updatedEl = await this.renderMoleculeToPreview(newData, newFormat || format, false);
                if (updatedEl) { wrapper.empty(); wrapper.appendChild(updatedEl); }
            }
        })(); }).open();
    }

    private registerViewsAndProcessors() {
        this.registerView(CHEM_FILE_VIEW_TYPE, (leaf) => new ChemFileView(leaf, this));
        this.registerExtensions(this.getSupportedExts().filter(ext => !['svg', 'md', 'canvas', 'png', 'jpg', 'jpeg', 'pdf', 'cdx'].includes(ext)), CHEM_FILE_VIEW_TYPE);
        this.registerView(CDX_VIEW_TYPE, (leaf) => new CdxFileView(leaf, this));
        try { this.registerExtensions(['cdx'], CDX_VIEW_TYPE); } catch { /* another plugin already opens .cdx files */ }
        this.registerEditorExtension(buildLivePreviewPlugin(this));

        if (this.settings.enableEln) {
            this.registerView(LAB_VIEW, (leaf) => new LabView(leaf, this.uni));
            this.registerView(PLAN_VIEW, (leaf) => new PlanView(leaf, this.uni));
            this.registerView(STOCK_VIEW, (leaf) => new StockFileView(leaf, this.uni));
            try { this.registerExtensions(['dwar'], STOCK_VIEW); } catch { /* another plugin already opens .dwar files */ }
            // Old dashboard views: kept registered so saved workspaces still open; each turns into the matching Lab page.
            for (const [type, page] of Object.entries(LEGACY_DASHBOARD_PAGES)) this.registerView(type, (leaf) => new LegacyDashboardView(leaf, this, page));

            for (const k of ["chem-db", "chem-gallery", "eln-gallery", "eln-board"] as const) this.registerMarkdownCodeBlockProcessor(k, (src, el, ctx) => { ctx.addChild(new LabEmbedBlock(this.uni, el, src, ctx, k)); });
            this.registerMarkdownCodeBlockProcessor("chem-attach", (src, el, ctx) => { ctx.addChild(new AttachBlock(this.uni, el, src, ctx)); });
            this.registerMarkdownPostProcessor((el, ctx) => upgradeEmbeds(this.uni, el, ctx));
            this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
                stockMenu(this.uni, menu, file);
                if (file instanceof TFile && /^(png|jpe?g|webp|gif|bmp)$/i.test(file.extension)) menu.addItem((i) => i.setTitle('Annotate a copy (arrows, circles, labels)').setIcon('pencil').onClick(() => new AnnotateModal(this.app, file, this.app.workspace.getActiveFile()?.path).open()));
            }));
            const calc = new CalcRenderer(this.uni);
            registerMyCalcs(this.uni);
            this.registerMarkdownCodeBlockProcessor("chem-calc", (src, el, ctx) => calc.render("chem-calc", src, el, ctx));
            this.registerMarkdownCodeBlockProcessor("chem-units", (src, el) => renderUnits(el, src));
            // The same experiment table as ChemEdit Universal; the 1.x table stays available in the settings.
            const elnTable = new ElnRenderer(this.uni);
            this.registerMarkdownCodeBlockProcessor("eln", async (source, el, ctx) => {
                if (this.settings.elnTable !== 'classic') { elnTable.render(source, el, ctx); return; }
                await new SharedElnRenderer(this).renderElnBlock(source, el, ctx);
            });
            this.registerEditorExtension(elnGuard());
            this.registerEvent(this.app.metadataCache.on('changed', () => invalidateSharedSynthesis()));
            this.registerEvent(this.app.vault.on('delete', () => invalidateSharedSynthesis()));
            this.registerEvent(this.app.vault.on('rename', () => invalidateSharedSynthesis()));
            this.registerMarkdownCodeBlockProcessor("polymer-eln", async (source, el, ctx) => { const r = new PolymerElnRenderer(this); await r.renderPolymerBlock(source, el, ctx); });
            this.registerMarkdownCodeBlockProcessor("bio-eln", async (source, el, ctx) => { const r = new BioElnRenderer(this); await r.renderBioBlock(source, el, ctx); });
            this.registerMarkdownCodeBlockProcessor("analytical-eln", async (source, el, ctx) => { const r = new AnalyticalElnRenderer(this); await r.renderAnalyticalBlock(source, el, ctx); });
            this.registerMarkdownCodeBlockProcessor("org-helpers", async (source, el, ctx) => { const r = new OrganicHelpersRenderer(this); await r.renderBlock(source, el, ctx); });
            this.registerMarkdownCodeBlockProcessor("matrix-eln", async (source, el, ctx) => { const r = new MatrixElnRenderer(this); await r.renderBlock(source, el, ctx); });
        }

        if (this.settings.enablePathways) {
            this.registerMarkdownCodeBlockProcessor("synthesis-map", (src, el, ctx) => { ctx.addChild(new SynthesisMapBlock(this.uni, el, src, ctx.sourcePath)); });
            this.registerMarkdownCodeBlockProcessor("synthesis-plan", (src, el, ctx) => { ctx.addChild(new SynthesisPlanBlock(this.uni, el, src, ctx)); });
        }

        if (this.settings.enableNavigator) {
            this.registerView(CHEM_NAVIGATOR_VIEW_TYPE, (leaf) => new ChemNavigatorView(leaf, this));
        }

        this.registerMarkdownPostProcessor(async (el, ctx) => {
            const walker = activeDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT, null); 
            const nodes: Text[] = []; let node;
            while ((node = walker.nextNode())) nodes.push(node as Text);
            
            for (const n of nodes) {
                const text = n.nodeValue || "";
                if (this.settings.inlineSmilesPrefix && text.includes(this.settings.inlineSmilesPrefix)) { 
                    void this.renderer.processInlineString(n, text, this.settings.inlineSmilesPrefix, 'smiles', ctx.sourcePath); 
                }
                else if (this.settings.inlineMolPrefix && text.includes(this.settings.inlineMolPrefix)) { 
                    void this.renderer.processInlineString(n, text, this.settings.inlineMolPrefix, 'file', ctx.sourcePath); 
                }
            }
            
            const embeds = Array.from(el.querySelectorAll('.internal-embed'));
            if (el.classList?.contains('internal-embed')) embeds.push(el);
            const activeExts = [...this.getSupportedExts(), ...EXTS_3D];
            for (const embed of embeds) {
                const src = embed.getAttribute('src'); if (!src) continue; 
                const lowerSrc = src.toLowerCase(); 
                const hasExt = activeExts.some(ext => lowerSrc.endsWith(`.${ext}`));
                if (hasExt) { 
                    if (embed.hasAttribute('data-chem-preview-done')) continue; 
                    embed.setAttribute('data-chem-preview-done', 'true'); 
                    void this.renderer.injectNativeEmbed(embed as HTMLElement, src, ctx.sourcePath, ctx); 
                }
            }
        });

        const reservedBlocks = new Set(['svg', 'smiles', 'chem-nmr', 'eln', 'md', 'chem-db', 'chem-gallery', 'eln-gallery', 'polymer-eln', 'bio-eln', 'analytical-eln', 'org-helpers', 'matrix-eln', 'synthesis-map', 'synthesis-plan', 'chem-calc', 'eln-board', 'chem-attach', 'chem-units', 'chem3d', 'medchem', 'sar']);
        const allCodeblocks = [...new Set(["mol", "cdxml", "ket", "sdf", "rxn", "inchi", "smarts", "fasta", "sequence", "idt", "helm", "biln", ...this.getSupportedExts()])];
        allCodeblocks.forEach(fmt => { if (!reservedBlocks.has(fmt)) { this.registerMarkdownCodeBlockProcessor(fmt, (s, e, c) => this.renderer.processFileCodeblock(s, e, c, fmt)); } });

        // 3D view, 3D files, mass cuts, medicinal-chemistry properties, analogue table (shared with ChemEdit Universal)
        registerStructureTools(this, this.uni, {
            langs: [...allCodeblocks, 'smiles'], files: [...this.getSupportedExts().filter(ext => parseExts.has(ext)), 'xyz', 'pdb', 'mol2', 'cml'], skip: ['structure-3d'],
            chem3d: (menu, doc) => populateChemicalMenu(menu, this, docToSmiles(doc)),
        });
        this.registerView(MODEL_VIEW_TYPE, (leaf) => new Model3DFileView(leaf, this.uni));
        for (const ext of EXTS_3D) if (!this.getSupportedExts().includes(ext)) try { this.registerExtensions([ext], MODEL_VIEW_TYPE); } catch { /* another plugin opens them */ }

        // Offline NMR prediction block
        this.registerMarkdownCodeBlockProcessor("chem-nmr", (source, el, ctx) => { ctx.addChild(new NmrBlock(this, el, source, ctx)); });

        this.registerMarkdownCodeBlockProcessor("smiles", (source, el, ctx) => {
            const cleanSmiles = source.trim(); 
            const lines = cleanSmiles.split(/[\r\n]+/).map(l => l.trim()).filter(l => l.length > 0);
            
            if (lines.length > 1) {
                const grid = el.createDiv(); 
                grid.addClass("ce-k-grid");
                
                for (const line of lines) {
                    const { smiles, name } = splitNamedSmiles(line);
                    
                    const cell = grid.createDiv(); 
                    cell.addClass("ce-k-cell");
                    
                    this.renderer.renderSmilesBlock(smiles, cell, ctx, true, 140, 140); 
                    
                    if (name) {
                        cell.createDiv({ text: name, attr: { style: "font-size: 12px; font-weight: 600; margin-top: 4px; color: var(--text-normal);" }});
                    }
                }
            } else { 
                const { smiles, name } = splitNamedSmiles(cleanSmiles);
                
                const wrap = el.createDiv({ attr: { style: "display: flex; flex-direction: column;" }, cls: drawingClass(this.settings.drawingPosition) });
                markFrame(wrap, this.settings.drawingPosition !== 'center');
                this.renderer.renderSmilesBlock(smiles, wrap, ctx, false, this.settings.width, this.settings.height); 
                
                if (name) {
                    wrap.createDiv({ text: name, attr: { style: "font-size: 14px; font-weight: bold; margin-top: 8px; color: var(--text-normal);" }});
                }
            }
        });
    }

    private registerCommands() {
        this.addCommand({
            id: 'insert-new-molecule', name: 'Draw new SMILES molecule',
            editorCallback: (editor: Editor) => {
                this.drawInto(editor);
            }
        });

        this.addCommand({
            id: 'insert-inline-molecule', name: 'Draw new inline molecule',
            editorCallback: (editor: Editor) => {
                new KetcherModal(this, "", "smiles", (newData, isFile, newFormat) => {
                    if (!newData) return;
                    const at = editor.getCursor();
                    if (!isFile && newFormat && newFormat !== "smiles") {
                        new Notice("Only SMILES fit into a line of text. Inserted as a block.");
                        const text = `\n\`\`\`${newFormat}\n${newData}\n\`\`\`\n`;
                        editor.replaceRange(text, at); editor.setCursor({ line: at.line + text.split("\n").length - 1, ch: 0 });
                        return;
                    }
                    const text = isFile ? `!${newData} ` : inlineText(editor.getLine(at.line), at.ch, this.settings.inlineSmilesPrefix, newData);
                    editor.replaceRange(text, at); editor.setCursor({ line: at.line, ch: at.ch + text.length });
                }).open();
            }
        });

        this.addCommand({
            id: 'edit-inline-molecule-at-cursor', name: 'Edit inline molecule under cursor',
            editorCallback: (editor: Editor) => {
                const line = editor.getCursor().line;
                const hit = inlineAt(editor.getLine(line), editor.getCursor().ch, this.settings.inlineSmilesPrefix, true);
                if (!hit) { new Notice("Place the cursor inside an inline structure ($smiles=…) first."); return; }
                new KetcherModal(this, hit.smiles, "smiles", (newData, isFile, newFormat) => {
                    if (!newData) return;
                    if (editor.getLine(line).slice(hit.from, hit.to) !== hit.smiles) { new Notice("The note changed at the same time, so nothing was written. Please try again."); return; }
                    if (isFile) { editor.replaceRange(`!${newData}`, { line, ch: hit.start }, { line, ch: hit.to }); return; }
                    if (newFormat && newFormat !== "smiles") { new Notice("Only SMILES fit into a line of text. Inserted as a block."); editor.replaceRange(`\n\`\`\`${newFormat}\n${newData}\n\`\`\`\n`, { line, ch: hit.start }, { line, ch: hit.to }); return; }
                    editor.replaceRange(newData, { line, ch: hit.from }, { line, ch: hit.to });
                }).open();
            }
        });

        this.addCommand({
            id: 'view-3d', name: 'View structure in 3D (at cursor, selected SMILES, or draw)',
            editorCallback: (editor: Editor) => {
                const doc = structureAt(this.uni, editor, ['smiles', 'mol', 'sdf', 'cdxml', 'ket', 'rxn']);
                if (doc) { new Structure3DModal(this.app, doc, look3D(this.uni)).open(); return; }
                new KetcherModal(this, "", "smiles", (newData, isFile) => {
                    if (isFile || !newData) { new Notice("Draw a structure (not a file embed) to view it in 3D."); return; }
                    this.show3D(newData);
                }).open();
            }
        });

        this.addCommand({
            id: 'insert-nmr-prediction', name: 'Insert NMR prediction (selected SMILES or draw)',
            editorCallback: (editor: Editor) => {
                const sel = editor.getSelection().trim();
                if (sel && !/\s/.test(sel)) { editor.replaceSelection(nmrBlock(sel)); return; }
                new KetcherModal(this, "", "smiles", (newData, isFile) => {
                    if (isFile || !newData) { new Notice("Draw a structure (not a file embed) to predict its NMR."); return; }
                    editor.replaceSelection(nmrBlock(newData));
                }).open();
            }
        });

        this.addCommand({
            id: 'export-note-to-cdxml',
            name: 'Export note to ChemDraw (.cdxml)',
            editorCallback: async (editor: Editor, view) => {
                const text = editor.getValue();
                const structures: { smiles: string, name: string }[] = [];
                
                // Parse SMILES block line by line (supports inline grid names)
                const smilesRegex = /```smiles\s*\n([\s\S]*?)\n```/g;
                let match;
                while ((match = smilesRegex.exec(text)) !== null) {
                    const lines = match[1].trim().split(/[\r\n]+/);
                    for (const line of lines) {
                        if (!line.trim()) continue;
                        structures.push(splitNamedSmiles(line));
                    }
                }
                
                // Parse MOL blocks
                const molRegex = /```mol\s*\n([\s\S]*?)\n```/g;
                while ((match = molRegex.exec(text)) !== null) {
                    structures.push({ smiles: match[1].trim(), name: "Structure" });
                }
                
                // Parse ELN blocks
                const elnRegex = /```eln\s*\n([\s\S]*?)\n```/g;
                while ((match = elnRegex.exec(text)) !== null) {
                    try {
                        const parsed = parseYaml(match[1]) as ElnData;
                        if (parsed.reactants) parsed.reactants.forEach((r) => { if(r.smiles) structures.push({ smiles: r.smiles, name: r.name || "" }); });
                        if (parsed.products) parsed.products.forEach((p) => { if(p.smiles) structures.push({ smiles: p.smiles, name: p.name || "" }); });
                    } catch { /* not needed here */ }
                }
                
                if (structures.length === 0) {
                    new Notice("No structures found in this note. Example format:\n```smiles\nC1=CC=CC=C1 | Benzene\n```");
                    return;
                }

                new Notice(`Exporting ${structures.length} structures to ChemDraw grid...`);
                const ketcher = await this.api.ketcher.getHeadless();
                
                let masterFragments = "";
                
                const parser = new DOMParser();
                const serializer = new XMLSerializer();
                let maxId = 10000;
                
                const cols = 3;
                const cellWidth = 300;
                const cellHeight = 300;

                for (let i = 0; i < structures.length; i++) {
                    const struct = structures[i];
                    try {
                        await ketcher.setMolecule(struct.smiles);
                        let cdxml = await ketcher.getCDXml();
                        
                        const doc = parser.parseFromString(cdxml, "text/xml");
                        
                        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                        
                        const nodesWithP = Array.from(doc.querySelectorAll("[p]"));
                        nodesWithP.forEach(n => {
                            const p = n.getAttribute("p");
                            if (p) {
                                const [x, y] = p.split(" ").map(Number);
                                if (!isNaN(x) && !isNaN(y)) {
                                    if (x < minX) minX = x;
                                    if (x > maxX) maxX = x;
                                    if (y < minY) minY = y;
                                    if (y > maxY) maxY = y;
                                }
                            }
                        });
                        
                        const nodesWithBB = Array.from(doc.querySelectorAll("[BoundingBox]"));
                        nodesWithBB.forEach(n => {
                            const bb = n.getAttribute("BoundingBox");
                            if (bb) {
                                const [x1, y1, x2, y2] = bb.split(" ").map(Number);
                                if (!isNaN(x1) && !isNaN(y1)) {
                                    if (x1 < minX) minX = x1;
                                    if (x2 > maxX) maxX = x2;
                                    if (y1 < minY) minY = y1;
                                    if (y2 > maxY) maxY = y2;
                                }
                            }
                        });
                        
                        if (minX === Infinity) { minX = 0; maxX = 100; minY = 0; maxY = 100; }
                        
                        const currentCenterX = (minX + maxX) / 2;
                        const currentCenterY = (minY + maxY) / 2;
                        const structWidth = maxX - minX;
                        const structHeight = maxY - minY;
                        
                        const col = i % cols;
                        const row = Math.floor(i / cols);
                        
                        const targetCenterX = col * cellWidth + cellWidth / 2;
                        const targetCenterY = row * cellHeight + cellHeight / 2 - 20; // Leave room for label
                        
                        const margin = 20;
                        const maxW = cellWidth - margin * 2;
                        const maxH = cellHeight - margin * 2 - 40; 
                        
                        let scale = 1.0;
                        if (structWidth > maxW || structHeight > maxH) {
                            scale = Math.min(maxW / (structWidth || 1), maxH / (structHeight || 1));
                        }
                        
                        // Translate and scale all p attributes
                        nodesWithP.forEach(n => {
                            const [x, y] = n.getAttribute("p")!.split(" ").map(Number);
                            const newX = (x - currentCenterX) * scale + targetCenterX;
                            const newY = (y - currentCenterY) * scale + targetCenterY;
                            n.setAttribute("p", `${newX.toFixed(2)} ${newY.toFixed(2)}`);
                        });
                        
                        // Translate and scale all BoundingBox attributes
                        nodesWithBB.forEach(n => {
                            const [x1, y1, x2, y2] = n.getAttribute("BoundingBox")!.split(" ").map(Number);
                            const nx1 = (x1 - currentCenterX) * scale + targetCenterX;
                            const ny1 = (y1 - currentCenterY) * scale + targetCenterY;
                            const nx2 = (x2 - currentCenterX) * scale + targetCenterX;
                            const ny2 = (y2 - currentCenterY) * scale + targetCenterY;
                            n.setAttribute("BoundingBox", `${nx1.toFixed(2)} ${ny1.toFixed(2)} ${nx2.toFixed(2)} ${ny2.toFixed(2)}`);
                        });
                        
                        // Scale Text Sizes if scaling was applied
                        if (scale !== 1.0) {
                            const textNodes = Array.from(doc.querySelectorAll("s[size]"));
                            textNodes.forEach(s => {
                                const currentSize = parseFloat(s.getAttribute("size") || "10");
                                if (!isNaN(currentSize)) {
                                    s.setAttribute("size", (currentSize * scale).toFixed(2));
                                }
                            });
                        }

                        // Create encompassing group node
                        const groupNode = doc.createElementNS(null, "group");
                        groupNode.setAttribute("id", (maxId++).toString());

                        const pageNode = doc.querySelector("page");
                        if (pageNode) {
                            while (pageNode.firstChild) {
                                groupNode.appendChild(pageNode.firstChild);
                            }
                            
                            // Inject Text Label at the bottom
                            if (struct.name) {
                                const labelY = (maxY - currentCenterY) * scale + targetCenterY + 25;
                                
                                const tNode = doc.createElementNS(null, "t");
                                tNode.setAttribute("id", (maxId++).toString());
                                tNode.setAttribute("p", `${targetCenterX.toFixed(2)} ${labelY.toFixed(2)}`);
                                tNode.setAttribute("LabelAlignment", "Center");
                                tNode.setAttribute("LabelJustification", "Center");
                                
                                const sNode = doc.createElementNS(null, "s");
                                sNode.setAttribute("font", "3");
                                sNode.setAttribute("size", "14"); // Standard ~14pt sizing for visual clarity
                                sNode.setAttribute("color", "0");
                                sNode.setAttribute("face", "1"); // Bold
                                sNode.textContent = struct.name;
                                
                                tNode.appendChild(sNode);
                                groupNode.appendChild(tNode);
                            }
                            
                            let xmlStr = serializer.serializeToString(groupNode);
                            xmlStr = xmlStr.replace(/ xmlns="[^"]*"/g, ""); // Strip DOM namespace safely for CDXML output
                            masterFragments += xmlStr + "\n";
                        }
                    } catch(e) {
                        console.error("Failed to export structure", struct, e);
                    }
                }

                let finalCdxml = `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd" >
<CDXML>
<colortable>
<color r="1" g="1" b="1"/>
<color r="0" g="0" b="0"/>
<color r="1" g="0" b="0"/>
<color r="1" g="1" b="0"/>
<color r="0" g="1" b="0"/>
<color r="0" g="1" b="1"/>
<color r="0" g="0" b="1"/>
<color r="1" g="0" b="1"/>
<color r="0.5" g="0.5" b="0.5"/>
</colortable>
<fonttable>
<font id="3" charset="utf-8" name="Arial"/>
</fonttable>
<page id="1">
${masterFragments}
</page>
</CDXML>`;
                
                finalCdxml = applyCDXMLStyle(finalCdxml, this.settings.drawingStyle);

                let savePath = view.file?.parent?.path || "";
                if (savePath === "/") savePath = "";
                
                const baseName = view.file?.basename || "Export";
                const outName = `${savePath ? savePath + '/' : ''}${baseName}_Export.cdxml`;
                
                let counter = 1;
                let finalName = outName;
                while (this.app.vault.getAbstractFileByPath(finalName)) {
                    finalName = `${savePath ? savePath + '/' : ''}${baseName}_Export_${counter}.cdxml`;
                    counter++;
                }

                await this.app.vault.create(finalName, finalCdxml);
                new Notice(`Saved nicely organized grid as ${finalName}`);
            }
        });

        this.addCommand({ id: 'open-office-drawings', name: 'Open ChemDraw drawings from a Word, PowerPoint or Excel file', callback: () => pickOfficeFile(this) });
        this.addCommand({ id: 'check-structures', name: 'Check structures (this note or file)', checkCallback: (checking) => {
            const view = this.app.workspace.getActiveViewOfType(MarkdownView), file = this.app.workspace.getActiveFile();
            const chem = !view && file && (file.extension.toLowerCase() === 'cdx' || ['mol', 'sdf', 'rxn', 'cdxml', 'ket'].includes(file.extension.toLowerCase()));
            if (!view && !chem) return false;
            if (!checking) void (async () => {
                if (view) new CheckModal(this.app, await checkNote(this, view.editor.getValue(), view.file?.path ?? ''), (line) => { view.editor.setCursor({ line, ch: 0 }); view.editor.focus(); }).open();
                else if (file) new CheckModal(this.app, await checkFile(this, file)).open();
            })();
            return true;
        } });
        this.addCommand({ id: 'recover-drawing', name: 'Recover the last unsaved drawing', callback: () => this.recoverDrawing() });
        this.addCommand({ id: 'insert-units', name: 'Insert units and uncertainty calculator', editorCallback: (editor: Editor) => editor.replaceSelection(UNITS_BLOCK) });
        this.addCommand({ id: 'insert-calculator', name: 'Insert lab calculator…', editorCallback: (editor: Editor) => insertCalc(this.app, editor, this.uni) });
        this.addCommand({ id: 'insert-optimizer', name: 'Insert optimisation (suggest the next experiments)', editorCallback: (editor: Editor) => editor.replaceSelection(calcBlock('optimize')) });
        this.addCommand({ id: 'calc-custom', name: 'Insert calculator: my own formulas', editorCallback: (editor: Editor) => editor.replaceSelection(calcBlock('custom')) });
        for (const c of [...CALCS.map((x) => ({ id: x.id, title: x.title })), { id: 'hte', title: 'HTE planner' }])
            this.addCommand({ id: `calc-${c.id}`, name: `Insert calculator: ${c.title}`, editorCallback: (editor: Editor) => editor.replaceSelection(calcBlock(c.id)) });
        this.addCommand({ id: 'selection-to-structure', name: 'Convert selected SMILES / name to structure', editorCallback: (editor: Editor) => this.selectionToStructure(editor) });
        this.addCommand({ id: 'sent-online', name: 'Show what was sent online', icon: 'globe', callback: () => new SentModal(this.app).open() });
        this.addCommand({ id: 'report-problem', name: 'Report a problem or suggestion', callback: () => openFeedback(this.uni) });
        if (this.settings.enableEln) {
            this.addCommand({ id: 'open-lab', name: 'Open lab workspace (overview)', callback: () => { void this.openLab('overview'); } });
            this.addCommand({ id: 'open-eln-dashboard', name: 'Open experiments (ELN dashboard)', callback: () => { void this.openLab('experiments'); } });
            for (const [id, nm] of [['compounds', 'compounds library'], ['inventory', 'inventory'], ['orders', 'orders'], ['equipment', 'equipment'], ['protocols', 'protocols'], ['analytics', 'analytics / characterisation'], ['gallery', 'structure gallery'], ['calculators', 'calculators']] as const)
                this.addCommand({ id: `open-lab-${id}`, name: `Open ${nm}`, callback: () => { void this.openLab(id); } });
            this.addCommand({ id: 'open-lab-board', name: 'Open status board', callback: () => { void this.openLab('board'); } });
            this.addCommand({ id: 'eln-photo-to-experiment', name: 'Photo to experiment… (pick the experiment, then take the photo)', callback: () => new PhotoToExperimentModal(this.uni, (f) => { void uniElnCtx(this.uni, f).then((c) => new UniPhotoModal(c).open()); }).open() });
            this.addCommand({ id: 'lab-photo', name: 'Lab photo (goes to the experiment whose code is in the picture)', icon: 'camera', callback: () => new LabPhotoModal(this.uni, 'photo').open() });
            this.addCommand({ id: 'lab-photo-tlc', name: 'TLC photo (goes to the experiment whose code is in the picture)', icon: 'scan-line', callback: () => new LabPhotoModal(this.uni, 'tlc').open() });
            this.addCommand({ id: 'search-inventory-structure', name: 'Search the inventory by structure (draw a substructure)', icon: 'search', callback: () => { void this.openLab('inventory', 'structure'); } });
            const withExperiment = (run: (f: TFile, locked: boolean) => void) => (checking: boolean) => {
                const f = this.app.workspace.getActiveFile();
                if (!f || f.extension !== 'md' || !hasExperiment(this.app, f)) return false;
                if (!checking) void readEln(this.app, f).then((d) => { if (d) run(f, isLocked(d)); else new Notice('This note has no experiment table'); });
                return true;
            };
            this.addCommand({ id: 'eln-final-record', name: 'Make the final record (PDF) of this experiment', icon: 'file-check', checkCallback: withExperiment((f) => new RecordModal(this.uni, f).open()) });
            this.addCommand({ id: 'eln-check-record', name: 'Check the final records of this experiment against their checksums', icon: 'shield-check', checkCallback: withExperiment((f) => { void checkRecords(this.uni, f).then((t) => { new Notice(t, 12000); }); }) });
            this.addCommand({ id: 'eln-explain', name: 'Show how the numbers of this experiment were calculated', icon: 'calculator', checkCallback: withExperiment((f) => { void explainFile(this.app, f); }) });
            this.addCommand({ id: 'eln-open-export', name: 'Open export of this experiment (.eln)', icon: 'package-open', checkCallback: withExperiment((f) => { void exportEln(this.uni, [f]); }) });
            this.addCommand({ id: 'eln-backup', name: 'Back up all experiments now', icon: 'archive', callback: () => { void backupNow(this.uni); } });
            this.app.workspace.onLayoutReady(() => {
              const t = window.setTimeout(() => { void backupIfDue(this.uni); }, 90000);
              this.register(() => window.clearTimeout(t));
              this.registerInterval(window.setInterval(() => { void backupIfDue(this.uni); }, 36e5));
            });
            this.addCommand({ id: 'eln-open-export-all', name: 'Open export of all experiments (.eln)', icon: 'package-open', callback: () => { void exportAll(this.uni); } });
            this.addCommand({ id: 'eln-lock', name: 'Lock or unlock this experiment', icon: 'lock', checkCallback: withExperiment((f, locked) => { toggleLock(this.app, f, locked); }) });
            this.addCommand({ id: 'eln-simple', name: 'Switch the simple ELN view on or off', icon: 'minimize-2', callback: async () => { const u = this.uni.settings; u.elnSimple = !u.elnSimple; await this.saveSettings(); redrawNotes(this.app); new Notice(`Simple ELN view ${u.elnSimple ? 'on' : 'off'}`); } });
            this.addCommand({ id: 'eln-supporting-info', name: "Supporting Information draft from a project's experiments", callback: () => { void new SiProjectModal(this.uni).load(); } });
            this.addCommand({ id: 'eln-file-inbox', name: 'File the ELN inbox now (files named with an experiment code)', callback: () => { void fileInbox(this.uni, false); } });
            // inbox: file new arrivals by the experiment code in their name
            this.app.workspace.onLayoutReady(() => {
                const run = debounce(() => { if (this.uni.settings.elnInboxAuto) void fileInbox(this.uni, true); }, 4000, true);
                run();
                this.registerEvent(this.app.vault.on('create', (f) => { const d = String(this.uni.settings.elnInboxFolder || '').replace(/^\/|\/$/g, ''); if (d && f.path.startsWith(d + '/')) run(); }));
            });
            this.addCommand({ id: 'insert-block', name: 'Insert lab block (gallery, inventory, plan, NMR…)', editorCallback: (editor: Editor) => new BlockPicker(this.app, this.uni, editor).open() });
        }

        // Ctrl+V of a ChemDraw drawing into a note
        const pastedSvg = async (doc: Parameters<typeof this.uni.svgFor>[0]) => {
            const dir = normalizePath(this.settings.mediaSavePath || '/');
            if (dir !== '/' && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir).catch(() => {});
            return this.app.vault.create(normalizePath(`${dir === '/' ? '' : dir + '/'}Structure_${fileStamp()}.svg`), this.uni.svgFor(doc, { forFile: true }));
        };
        registerChemPaste(this, () => this.uni.settings.chemPaste as ChemPaste, pastedSvg);
        this.addCommand({ id: 'paste-structure', name: 'Paste structure from clipboard (ChemDraw, Molfile, SMILES)', editorCallback: (editor: Editor) => { void pasteChem(editor, pastedSvg); } });

        if (this.settings.enableNavigator) {
            this.addCommand({ id: 'open-chem-navigator', name: 'Open Chem Navigator', callback: () => this.activateDashboard(CHEM_NAVIGATOR_VIEW_TYPE) });
        }

        this.addCommand({ id: 'db-insert-library', name: 'Database: insert compound library', editorCallback: (editor: Editor) => editor.replaceSelection(`\`\`\`chem-db\ntype: library\npath: Library/\nlayout: table\n\`\`\`\n`) });
        this.addCommand({ id: 'db-insert-inventory', name: 'Database: insert chemical inventory', editorCallback: (editor: Editor) => editor.replaceSelection(`\`\`\`chem-db\ntype: inventory\npath: Inventory/\nlayout: table\n\`\`\`\n`) });
        this.addCommand({ id: 'db-insert-equipment', name: 'Database: insert lab equipment tracker', editorCallback: (editor: Editor) => editor.replaceSelection(`\`\`\`chem-db\ntype: equipment\npath: Equipment/\nlayout: table\n\`\`\`\n`) });
        this.addCommand({ id: 'insert-eln-gallery', name: 'Insert ELN experiment gallery', editorCallback: (editor: Editor) => editor.replaceSelection(`\`\`\`eln-gallery\npath: Experiments/\n\`\`\`\n`) });
        this.addCommand({
            id: 'insert-from-library', name: 'Insert SMILES from library',
            editorCallback: async (editor: Editor) => {
                const lib = await getCompoundLibrary(this);
                new CompoundSuggestModal(this.app, lib, (selected) => { editor.replaceSelection(selected.smiles); }).open();
            }
        });

        if (this.settings.enablePathways) {
            this.addCommand({ id: 'insert-synthesis-map', name: 'Insert synthesis map', editorCallback: (editor: Editor) => { editor.replaceSelection("```synthesis-map\nview: sequences\nheight: 520\n```\n"); }});
            this.addCommand({ id: 'insert-synthesis-plan', name: 'Insert synthesis plan (mind map)', editorCallback: (editor: Editor) => { editor.replaceSelection("```synthesis-plan\npath: " + (this.uni.settings.elnFolder || "ELN") + "\n[[EXP-001]] -> [[EXP-002]]\n```\n"); }});
            this.addCommand({ id: 'open-lab-synthesis', name: 'Open synthesis map', callback: () => { void this.openLab('synthesis'); } });
        }

        this.addCommand({
            id: 'bio-insert-pcr', name: 'Bio: insert PCR master mix template', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`bio-eln\ntype: pcr\ntitle: Genotyping PCR\nreactions: 10\noverage_percent: 10\ntotal_volume_ul: 25\n\ncomponents:\n  - name: 2X Taq Master Mix\n    stock: 2X\n    final: 1X\n  - name: Forward Primer\n    stock: 10 uM\n    final: 0.5 uM\n  - name: Reverse Primer\n    stock: 10 uM\n    final: 0.5 uM\n  - name: Template DNA\n    volume_ul: 1.0\n    add_to_mm_separately: true\n  - name: Nuclease-Free Water\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'bio-insert-ligation', name: 'Bio: insert ligation / cloning calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`bio-eln\ntype: ligation\ntitle: pET28a + Insert Ligation\n\nvector_kb: 5.3\nvector_ng: 50\ninsert_kb: 1.2\nratio: 3\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'bio-insert-protocol', name: 'Bio: insert interactive protocol checklist', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`bio-eln\ntype: protocol\ntitle: Plasmid Miniprep\ndate: ${isoDate()}\n\nsteps:\n  - text: "Pellet 1-5 mL bacterial overnight culture at 10,000 x g for 3 min."\n    done: false\n  - text: "Resuspend pelleted bacterial cells in 250 uL Buffer P1."\n    done: false\n  - text: "Add 250 uL Buffer P2 and mix thoroughly by inverting the tube 4-6 times."\n    done: false\n  - text: "Add 350 uL Buffer N3 and mix immediately and thoroughly by inverting."\n    done: false\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'bio-insert-oligo', name: 'Bio: insert oligo analyzer', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`bio-eln\ntype: oligo_analyzer\ntitle: T7 Promoter Primer\nsequence: "TAATACGACTCACTATAGGG"\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'bio-insert-cell-seeding', name: 'Bio: insert cell seeding calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`bio-eln\ntype: cell_seeding\ntitle: 96-well Plate Seeding\n\ncurrent_cells_per_ml: 1.5e6\ntarget_cells_per_well: 50000\nwells: 96\nvol_per_well_ml: 0.1\noverage_percent: 10\n\`\`\`\n`); }
        });

        this.addCommand({
            id: 'polymer-insert-raft', name: 'Polymer: insert synthesis template (RAFT, ATRP)', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`polymer-eln\ncode: POLY-001\ntype: polymerization\ntitle: RAFT Polymerization of Styrene\n\ntarget_mass_g: 5\ntarget_dp: 100\n\nmonomers:\n  - name: Styrene\n    smiles: C=CC1=CC=CC=C1\n    mol_ratio: 1.0\n\ninitiators:\n  - name: AIBN\n    smiles: CC(C)(C#N)/N=N/C(C)(C)C#N\n    ratio_to_monomer: 0.1\n\nagents:\n  - name: CPDB (RAFT Agent)\n    ratio_to_monomer: 0.01\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'polymer-insert-formulation', name: 'Polymer: insert resin formulation (PHR)', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`polymer-eln\ncode: FORM-001\ntype: formulation\ntitle: Epoxy Resin Blend\n\ntarget_mass_g: 10\n\ncomponents:\n  - name: Bisphenol A Diglycidyl Ether\n    smiles: CC(C)(C1=CC=C(OCC2CO2)C=C1)C3=CC=C(OCC4CO4)C=C3\n    phr: 100\n  - name: Amine Hardener\n    phr: 25\n\`\`\`\n`); }
        });

        this.addCommand({
            id: 'analytical-insert-calibration', name: 'Analytics: insert calibration curve (linear regression)', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`analytical-eln\ntype: calibration\ntitle: HPLC Quantification of Caffeine\nsmiles: CN1C=NC2=C1C(=O)N(C(=O)N2C)C\nunits: "µg/mL"\n\nstandards:\n  - name: Std 1\n    conc: 5\n    area: 12500\n  - name: Std 2\n    conc: 10\n    area: 25400\n  - name: Std 3\n    conc: 50\n    area: 126000\n  - name: Std 4\n    conc: 100\n    area: 258000\n\nsamples:\n  - name: Energy Drink A\n    dilution_factor: 10\n    area: 45000\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'analytical-insert-acid-base', name: 'Analytics: insert acid & base prep calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`analytical-eln\ntype: acid_base_prep\ntitle: 1M HCl Preparation\nreagent: Hydrochloric Acid (HCl)\n\ndensity: 1.19\nmw: 36.46\nw_w_percent: 37\n\ntarget_volume_ml: 1000\ntarget_molarity: 1.0\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'analytical-insert-std-addition', name: 'Analytics: insert standard addition calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`analytical-eln\ntype: standard_addition\ntitle: Lead (Pb) in Water via AAS\nunits: "ppb"\nunknown_volume_ml: 10\n\nstandards:\n  - added_conc: 0\n    area: 0.150\n  - added_conc: 5\n    area: 0.280\n  - added_conc: 10\n    area: 0.410\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'analytical-insert-dilution', name: 'Analytics: insert serial dilution calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`analytical-eln\ntype: serial_dilution\ntitle: Standard Prep\nstock_conc: 1000\nstock_units: "mg/L"\ndiluent: "Methanol"\n\ntargets:\n  - target_conc: 100\n    target_vol: 1000\n  - target_conc: 50\n    target_vol: 1000\n  - target_conc: 10\n    target_vol: 1000\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'analytical-insert-hplc-method', name: 'Analytics: insert HPLC/GC method parameters', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`analytical-eln\ntype: hplc_method\ntitle: Method A (Purity)\ninstrument: Agilent 1260\ncolumn: "C18, 50x2.1mm, 1.8µm"\nflow_rate: "0.5 mL/min"\ntemp: "40 °C"\ndetection: "UV 254 nm"\nsolvent_a: "Water + 0.1% FA"\nsolvent_b: "Acetonitrile + 0.1% FA"\n\ngradient:\n  - time: 0.0\n    b_percent: 5\n  - time: 5.0\n    b_percent: 95\n  - time: 6.0\n    b_percent: 95\n  - time: 6.1\n    b_percent: 5\n\`\`\`\n`); }
        });

        this.addCommand({
            id: 'org-insert-faradaic', name: 'Org: insert Faradaic efficiency calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: faradaic_efficiency\ntitle: Ni-Catalyzed CD3-Methylation\n\nproduct_mmol: 0.376\nelectrons_z: 2\ncurrent_mA: 10\ntime_hours: 5\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-catalyst', name: 'Org: insert catalyst TON/TOF metrics', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: catalyst_metrics\ntitle: Catalyst Performance\n\nproduct_mmol: 0.376\ncatalyst_mmol: 0.04\ntime_hours: 5\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-nmr-yield', name: 'Org: insert NMR yield calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: nmr_yield\ntitle: NMR Yield (vs Mesitylene)\n\ntheory_mmol: 0.2\nproduct_mw: 250.2\nproduct_protons: 2\nproduct_integral: 1.0\n\nstandard_name: Mesitylene\nstandard_mw: 120.19\nstandard_mass_mg: 12.0\nstandard_protons: 3\nstandard_integral: 0.85\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-titration', name: 'Org: insert organometallic titration calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: titration\ntitle: n-BuLi Titration\n\nstandard_name: Diphenylacetic Acid\nstandard_mw: 212.25\nstandard_mass_mg: 200\n\ntitrant_name: n-BuLi\ntitrant_vol_ml: 0.65\nstoichiometry_ratio: 1\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-chromatography', name: 'Org: insert chromatography (column) calculator', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: chromatography\ntitle: Column Separation Planning\n\nrf_product: 0.35\nrf_impurity: 0.45\n\ncolumn_diameter_cm: 2.0\nsilica_height_cm: 15.0\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-green-metrics', name: 'Org: insert green chemistry metrics (PMI / E-factor)', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: green_metrics\ntitle: Sustainability Metrics\n\ntotal_reagents_mass_g: 1.5\ntotal_solvent_mass_g: 25.0\nproduct_mass_g: 0.8\n\ntarget_product_mw: 250.0\ntotal_reactants_mw: 320.0\n\`\`\`\n`); }
        });
        this.addCommand({
            id: 'org-insert-recrystallization', name: 'Org: insert recrystallization recovery', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`org-helpers\ntype: recrystallization\ntitle: Product Purification\n\ncrude_mass_mg: 1500\nsolvent_name: "EtOH / H2O"\nsolvent_vol_ml: 15.0\n\nrecovered_mass_mg: 1150\n\`\`\`\n`); }
        });

        this.addCommand({
            id: 'org-insert-matrix', name: 'Org: insert high-throughput experimentation matrix', 
            editorCallback: (editor: Editor) => { editor.replaceSelection(`\`\`\`matrix-eln\ntitle: Ni-Catalyzed Deaminative Cross-Coupling Screen\nstrategy: Catalyst & Ligand Screen\nscale_mmol: 0.1\nvol_per_vial_ul: 500\noverage_percent: 10\n\nfixed_components:\n  - name: Katritzky Salt\n    mw: 350.2\n    eq: 1.0\n  - name: Aryl Bromide\n    mw: 157.01\n    eq: 1.5\n\nvariables:\n  Catalyst:\n    - name: NiCl2(dme)\n      mw: 219.66\n      eq: 0.1\n    - name: NiBr2(diglyme)\n      mw: 351.6\n      eq: 0.1\n  Ligand:\n    - name: dtbbpy\n      mw: 268.4\n      eq: 0.12\n    - name: terpy\n      mw: 233.3\n      eq: 0.12\n  Reductant:\n    - name: Mn dust\n      mw: 54.9\n      eq: 2.0\n    - name: Zn dust\n      mw: 65.4\n      eq: 2.0\n  Solvent:\n    - DMA\n    - NMP\n\`\`\`\n`); }
        });
    }

    /** Open the drawing that was not saved; saving puts it in the current note, or in a new .ket file. */
    private recoverDrawing() {
        const d = loadDraft(this.app);
        if (!d) { new Notice('There is no unsaved drawing.'); return; }
        const editor = activeEditor(this.app);
        new KetcherModal(this, d.ket, 'ket', (data, isFile, format) => { void (async () => {
            if (editor) { editor.replaceSelection(isFile ? `!${data}\n` : `\`\`\`${format || 'ket'}\n${data}\n\`\`\`\n`); return; }
            if (!isFile) await this.uni.saveExport('Recovered drawing.ket', data);
        })(); }, { title: `Unsaved drawing from ${new Date(d.at).toLocaleString()}`, recovered: true }).open();
    }

    private registerContextMenus() {
        if (this.settings.enableContextMenu) {
            this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
                if (file instanceof TFile) {
                    const ext = file.extension.toLowerCase();
                    if (isOfficeFile(file.name)) {
                        menu.addItem((item) => item.setTitle('Open ChemDraw drawings inside').setIcon('hexagon').onClick(async () => {
                            await openOffice(this, file.name, await this.app.vault.readBinary(file), file.parent?.path ?? '', activeEditor(this.app));
                        }));
                    }
                    if (ext === 'cdx') menu.addItem((item) => item.setTitle('Edit a copy (.cdxml)').setIcon('hexagon').onClick(() => { void editCdxCopy(this, file); }));
                    if (ext === 'svg') {
                        menu.addItem((item) => {
                            item.setTitle("Edit SVG in Ketcher").setIcon("hexagon").onClick(async () => {
                                const data = await this.app.vault.read(file);
                                const extracted = extractDataFromSvg(data);
                                if (extracted) {
                                    new KetcherModal(this, data, "svg", (newData, isFile, newFormat) => { void (async () => { if (!isFile && await saveStructureFile(this, file, newData, newFormat || "svg")) new Notice(`Saved ${file.name}`); })(); }).open();
                                } else { new Notice("This SVG does not contain editable Ketcher metadata."); }
                            });
                        });
                    }
                }
            }));
            
            this.registerEvent(this.app.workspace.on('editor-menu', (menu, editor) => {
                menu.addItem(i => i.setTitle('Insert chemical structure').setIcon('hexagon').onClick(() => this.drawInto(editor)));
                const selection = editor.getSelection().trim();
                if (selection && selection.length < 500 && !selection.includes('\n')) {
                    menu.addSeparator();
                    populateChemicalMenu(menu, this, selection);
                }
            }));
        }
    }

    private setupIcons() {
        addIcon('flask-round', `<polygon fill="none" stroke="currentColor" stroke-width="6" points="50,5 89,27.5 89,72.5 50,95 11,72.5 11,27.5" stroke-linejoin="round"/><path fill="none" stroke="currentColor" stroke-width="5" d="M 42 35 L 42 55 A 18 18 0 1 0 58 55 L 58 35 Z" stroke-linejoin="round"/><line x1="36" y1="35" x2="64" y2="35" stroke="currentColor" stroke-width="5" stroke-linecap="round"/><line x1="32" y1="65" x2="68" y2="65" stroke="currentColor" stroke-width="4" stroke-dasharray="4 4"/>`);
        const compassIcon = `<polygon fill="none" stroke="currentColor" stroke-width="6" points="50,5 89,27.5 89,72.5 50,95 11,72.5 11,27.5" stroke-linejoin="round"/><polygon points="50,18 64,50 50,82 36,50" fill="none" stroke="currentColor" stroke-width="5" stroke-linejoin="round"/><polygon points="50,18 64,50 50,50" fill="currentColor"/><polygon points="50,82 36,50 50,50" fill="currentColor"/>`;
        addIcon('chem-navigator', compassIcon); addIcon('flask-conical', compassIcon); 
        addIcon('chem-dashboard', `<path fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round" d="M 20 85 A 10 10 0 0 1 30 75 L 85 75" /><path fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round" d="M 30 15 L 85 15 L 85 85 L 30 85 A 10 10 0 0 1 20 75 L 20 25 A 10 10 0 0 1 30 15 Z" /><polygon fill="none" stroke="currentColor" stroke-width="6" stroke-linejoin="round" points="57,32 72,40 72,58 57,66 42,58 42,40" />`);
    }

    drawRibbonEl: HTMLElement | null = null;
    updateHeaderButtons: () => void = () => {};
    private firstRun = false;

    /** A selected SMILES or chemical name becomes a structure block. */
    private async selectionToStructure(editor: Editor) {
        const sel = editor.getSelection().trim();
        if (!sel) { new Notice('Select a SMILES string or a chemical name first.'); return; }
        let smi: string | null = looksLikeSmiles(sel) ? sel : null;
        if (!smi && this.settings.onlineLookup) { new Notice('Looking up name…'); smi = await this.uni.resolveName(sel); }
        if (!smi) { new Notice(`Could not resolve “${sel}”.`); return; }
        editor.replaceSelection(`\`\`\`smiles\n${smi}\n\`\`\`\n`);
    }

    /** Draw a structure for the open note; without one, the drawing gets a new note. */
    drawNew() { this.drawInto(this.app.workspace.getActiveViewOfType(MarkdownView)?.editor ?? null); }

    private drawInto(editor: Editor | null) {
        new KetcherModal(this, "", "smiles", (newData, isFile, newFormat) => {
            if (!newData.trim()) { new Notice('Nothing was drawn.'); return; }
            const text = isFile ? `!${newData}\n` : `\`\`\`${newFormat || "smiles"}\n${newData}\n\`\`\`\n`;
            if (!editor) { void noteWith(this.app, text); return; }
            const cursor = editor.getCursor();
            const before = !isFile && cursor.ch > 0 ? '\n' : ''; // a code block starts on its own line
            editor.replaceRange(before + text, cursor);
            editor.setCursor({ line: cursor.line + (before + text).split('\n').length - 1, ch: 0 });
        }).open();
    }

    addCommand(c: Command): Command { return super.addCommand(simpleCommand(this, c)); }

    /** One switch: commands, menus, lab pages, settings and the experiment view. */
    async setSimple(on: boolean) {
      this.settings.simpleMode = on; this.uni.settings.elnSimple = on;
      await this.saveSettings();
      this.app.workspace.getLeavesOfType(LAB_VIEW).forEach((l) => { if (l.view instanceof LabView) l.view.core.refreshAll(); });
      redrawNotes(this.app);
    }

    openStart() {
        const eln = this.settings.enableEln;
        new StartModal(this, [
            { icon: 'hexagon', title: 'Draw a structure', text: 'It goes into the open note, or into a new one. Double-click it later to change it.', run: () => this.drawNew() },
            ...(eln ? [
                { icon: 'flask-round', title: 'New experiment', text: 'A note with a reaction table that calculates amounts and yield.', run: () => this.uni.newExperiment() },
                { icon: 'chem-dashboard', title: 'Open the lab', text: 'All experiments, chemicals, orders and protocols in one place.', run: () => { void this.openLab('overview'); } },
            ] : []),
        ]).open();
    }

    /** Drawings in open notes follow a changed setting. */
    refreshNotes() {
        this.renderer?.clearCache();
        this.app.workspace.iterateAllLeaves((leaf) => { if (leaf.view instanceof MarkdownView) leaf.view.previewMode.rerender(true); });
        activeDocument.querySelectorAll('.chemedit-drawing-left, .chemedit-drawing-center').forEach((el) => { el.removeClasses(['chemedit-drawing-left', 'chemedit-drawing-center']); el.addClass(drawingClass(this.settings.drawingPosition)); markFrame(el as HTMLElement, this.settings.drawingPosition !== 'center'); });
    }

    refreshRibbonIcons() {
        if (!this.drawRibbonEl) this.drawRibbonEl = this.addRibbonIcon('hexagon', 'Draw new molecule', () => {
            this.drawNew();
        });

        if (this.settings.showMediaRibbonIcons) {
            if (!this.cameraRibbonEl) {
                this.cameraRibbonEl = this.addRibbonIcon('camera', 'Take lab photo', () => {
                    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
                    if (!view) { new LabPhotoModal(this.uni, 'photo').open(); return; }
                    takeStandardPhoto((buffer, ext) => { void (async () => {
                        const link = await saveMediaFile(this.app, buffer, this.settings.mediaSavePath, `Photo_${fileStamp()}.${ext}`);
                        view.editor.replaceSelection(`\n![[${link}]]\n`);
                    })(); });
                });
            } else { this.cameraRibbonEl.removeClass('chemedit-hidden'); }
            
            if (!this.tlcRibbonEl) {
                this.tlcRibbonEl = this.addRibbonIcon('image-file', 'Add TLC plate', () => {
                    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
                    if (!view) { new LabPhotoModal(this.uni, 'tlc').open(); return; }
                    new TlcModal(this.app, (pngData, rfData) => { void (async () => {
                        const link = await saveMediaFile(this.app, pngData, this.settings.mediaSavePath, `TLC_${fileStamp()}.png`);
                        let md = `\n![[${link}]]\n\n| Spot | $R_f$ |\n|---|---|\n`;
                        rfData.forEach((s, i) => md += `| ${i+1} | **${s.rf.toFixed(2)}** |\n`);
                        view.editor.replaceSelection(md);
                    })(); }).open();
                });
            } else { this.tlcRibbonEl.removeClass('chemedit-hidden'); }
        } else {
            if (this.cameraRibbonEl) this.cameraRibbonEl.addClass('chemedit-hidden');
            if (this.tlcRibbonEl) this.tlcRibbonEl.addClass('chemedit-hidden');
        }

        if (this.settings.showElnRibbonIcon && this.settings.enableEln) {
            if (!this.elnRibbonEl) {
                this.elnRibbonEl = this.addRibbonIcon('flask-round', 'Create blank ELN experiment', () => {
                    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
                    const currentFolder = this.settings.elnDirectory ? this.settings.elnDirectory : (view?.file?.parent?.path || "");
                    this.uni.newExperiment(currentFolder.replace(/\/+$/, ''));
                });
            } else { this.elnRibbonEl.removeClass('chemedit-hidden'); }
        } else {
            if (this.elnRibbonEl) this.elnRibbonEl.addClass('chemedit-hidden');
        }

        if (this.settings.showDashboardRibbonIcon && this.settings.enableEln) {
            if (!this.dashboardRibbonEl) {
                this.dashboardRibbonEl = this.addRibbonIcon('chem-dashboard', 'Open LIMS dashboard', () => {
                    void this.openLab('overview');
                });
            } else { this.dashboardRibbonEl.removeClass('chemedit-hidden'); }
        } else {
            if (this.dashboardRibbonEl) this.dashboardRibbonEl.addClass('chemedit-hidden');
        }

        if (this.settings.enableNavigator && this.settings.showNavigatorRibbonIcon) {
            if (!this.navigatorRibbonEl) {
                this.navigatorRibbonEl = this.addRibbonIcon('chem-navigator', 'Open Chem Navigator', () => { void this.activateDashboard(CHEM_NAVIGATOR_VIEW_TYPE); });
            } else { this.navigatorRibbonEl.removeClass('chemedit-hidden'); }
        } else {
            if (this.navigatorRibbonEl) this.navigatorRibbonEl.addClass('chemedit-hidden');
        }
    }

    async activateDashboard(viewType: string) {
        const page = LEGACY_DASHBOARD_PAGES[viewType];
        if (page) { await this.openLab(page); return; }
        const { workspace } = this.app;
        let leaf = workspace.getLeavesOfType(viewType)[0];
        if (!leaf) { 
            const newLeaf = workspace.getLeaf(viewType === CHEM_NAVIGATOR_VIEW_TYPE ? false : true); 
            await newLeaf.setViewState({ type: viewType, active: true }); 
            leaf = newLeaf; 
        }
        await workspace.revealLeaf(leaf);
    }

    /** Open the lab workspace (the same view as in the Universal version) on a page. */
    async openLab(page: PageId = "overview", focus?: string) {
        const ex = this.app.workspace.getLeavesOfType(LAB_VIEW)[0];
        const leaf = ex ?? this.app.workspace.getLeaf("tab");
        if (ex) await ex.loadIfDeferred();
        const v = leaf.view as unknown;
        if (ex && v instanceof LabView) v.go(page, focus);
        else await leaf.setViewState({ type: LAB_VIEW, active: true, state: { page, focus } });
        await this.app.workspace.revealLeaf(leaf);
    }

    activateNavigator() { void this.activateDashboard(CHEM_NAVIGATOR_VIEW_TYPE); }
    activateElnDashboard() { void this.openLab('experiments'); }
    activateOrdersDashboard() { void this.openLab('orders'); }
    activateInventoryDashboard() { void this.openLab('inventory'); }
    activateEquipmentDashboard() { void this.openLab('equipment'); }
    activateProtocolsDashboard() { void this.openLab('protocols'); }
    activateLibraryDashboard() { void this.openLab('compounds'); }
    activateGalleryDashboard() { void this.openLab('gallery'); }
    activateCharacterizationDashboard() { void this.openLab('analytics'); }

    async loadSettings() { 
        const saved = await this.loadData() as Partial<ChemEditSettings> | null; this.firstRun = !saved;
        this.settings = Object.assign({}, DEFAULT_SETTINGS, saved ?? { simpleMode: true, elnSimple: true }); 
        this.settings.labFolders = { ...(this.settings.labFolders ?? {}) };
        if (migrateOldDashboardSettings(this.settings as unknown as Record<string, unknown>)) await this.saveSettings();
        const old = this.settings as ChemEditSettings & { useAcsSettings?: boolean };
        if (old.useAcsSettings !== undefined) {
            if (old.useAcsSettings && this.settings.drawingStyle === 'default') {
                this.settings.drawingStyle = 'acs1996';
            }
            delete old.useAcsSettings;
            await this.saveSettings();
        }
    }
    
    async saveSettings() { await this.saveData(this.settings); }
}

/** Old dashboard view ids -> Lab page. */
export const LEGACY_DASHBOARD_PAGES: Record<string, PageId> = {
    'chem-eln-dashboard': 'experiments',
    'chem-inventory-dashboard': 'inventory',
    'chem-orders-dashboard': 'orders',
    'chem-equipment-dashboard': 'equipment',
    'chem-protocols-dashboard': 'protocols',
    'chem-library-dashboard': 'compounds',
    'chem-gallery-dashboard': 'gallery',
    'chem-characterization-dashboard': 'analytics',
};

/** Thin stand-in for a removed dashboard view: turns its own tab into the Lab on the matching page. */
class LegacyDashboardView extends ItemView {
    constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin, private page: PageId) { super(leaf); }
    getViewType() { return Object.keys(LEGACY_DASHBOARD_PAGES).find((k) => LEGACY_DASHBOARD_PAGES[k] === this.page) ?? 'chem-eln-dashboard'; }
    getDisplayText() { return 'ChemEdit Lab'; }
    getIcon() { return 'flask-conical'; }
    async onOpen() {
        const leaf = this.leaf;
        window.setTimeout(() => { void leaf.setViewState({ type: LAB_VIEW, active: true, state: { page: this.page } }); }, 0);
    }
}
