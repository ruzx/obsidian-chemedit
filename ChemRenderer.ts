// ChemRenderer.ts
import { markFrame } from './universal/plugin/frame';
import React from 'react';
import ReactDOM from 'react-dom';
import SmilesDrawer from 'smiles-drawer';
import KetcherReact from './KetcherLazy';
import type ChemEditPlugin from './main';
import { KetcherModal } from './KetcherModal';
import { drawOwn, editCdxCopy, saveStructureFile } from './ChemDrawFiles';
import { parseAny } from './universal/chem/index';
import { JOURNAL_STYLES, journalStyle } from './universal/chem/journals';
import { parseEmbedSize } from './universal/attach/inbox';
import { kind3D, fileModels, type FileModels } from './universal/chem/coords3d';
import { look3D, parseEmbedWords } from './universal/plugin/show3d';
import { Model3DView } from './universal/plugin/view3d';
import { EXTS_3D, inkOfNote, drawingClass, readableTheme, namespaceSvgIds, createErrorCard, createRoot, extractDataFromSvg, getKetcherStyleSettings, parseSvg, setHtml, setSvg, uniqueIds, makeSvgThemeAware, getMarkdownViewForPath, sameBlock } from './utils';
import { MarkdownRenderChild, MarkdownView, TFile, Notice, type MarkdownPostProcessorContext } from 'obsidian';

// ============================================================================
// LRU CACHE (Eliminates scrolling lag & prevents redundant CPU work)
// ============================================================================
class LRUCache<K, V> {
    private max: number;
    private cache: Map<K, V>;

    constructor(max = 200) {
        this.max = max;
        this.cache = new Map();
    }

    get(key: K): V | undefined {
        const item = this.cache.get(key);
        if (item) {
            // Refresh position to keep it from being evicted
            this.cache.delete(key);
            this.cache.set(key, item);
        }
        return item;
    }

    set(key: K, val: V) {
        if (this.cache.has(key)) this.cache.delete(key);
        else if (this.cache.size >= this.max) { const oldest = this.cache.keys().next().value; if (oldest !== undefined) this.cache.delete(oldest); }
        this.cache.set(key, val);
    }
    
    clear() {
        this.cache.clear();
    }
}

// ============================================================================
// MAIN RENDERER
// ============================================================================
/** Size of a drawing asked for with ![[file|WIDTHxHEIGHT]]: it fills this box, never wider than the note. */
function fitEmbed(card: HTMLElement, w?: number, h?: number) {
    const svg = card.querySelector('svg');
    if (!svg || (!w && !h)) return;
    if (!svg.getAttribute('viewBox')) { const sw = parseFloat(svg.getAttribute('width') ?? ''), sh = parseFloat(svg.getAttribute('height') ?? ''); if (sw && sh) svg.setAttribute('viewBox', `0 0 ${sw} ${sh}`); }
    svg.removeAttribute('width'); svg.removeAttribute('height');
    card.addClass('chem-embed-sized');
    card.setCssStyles({ boxSizing: 'border-box', maxWidth: '100%', width: w ? `${w}px` : 'fit-content', ...(h ? { height: `${h}px` } : {}) });
    svg.setCssStyles({ display: 'block', margin: '0 auto', maxWidth: '100%', maxHeight: '100%', width: w ? '100%' : 'auto', height: h ? '100%' : 'auto' });
}

export class ChemRenderer {
    plugin: ChemEditPlugin;
    
    hiddenKetcherContainer: HTMLDivElement;
    headlessKetcher: any = null;
    headlessRoot: any = null; 
    isProcessingHeadless = false;
    headlessQueue: { data: string, format: string, isInline: boolean, resolve: (el: HTMLElement | null) => void, w?: number, h?: number }[] = [];
    headlessTimeout: any = null;

    // Cache stores detached DOM templates. Callers always receive a deep clone, which
    // prevents the "teleportation" bug where appending an existing node moves it from its old location.
    public renderCache = new LRUCache<string, HTMLElement | SVGElement>(300);

    private shownTheme = '';
    clearCache() { this.renderCache.clear(); }

    constructor(plugin: ChemEditPlugin) {
        this.plugin = plugin;
        this.hiddenKetcherContainer = createDiv();
        this.hiddenKetcherContainer.className = 'chemedit-headless-ketcher';
        (this.hiddenKetcherContainer).setCssStyles({ position: 'absolute', top: '-10000px', left: '-10000px', width: '800px', height: '600px', opacity: '0', pointerEvents: 'none', zIndex: '-1' });
        document.body.appendChild(this.hiddenKetcherContainer);
        
        // Clear cache if theme changes so SVGs redraw with correct colors
        this.plugin.registerEvent(this.plugin.app.workspace.on('css-change', () => {
            const theme = readableTheme(this.plugin.settings); this.renderCache.clear();
            if (theme !== this.shownTheme) { this.shownTheme = theme; this.plugin.refreshNotes(); } // light <-> dark: white bonds on a white page
        }));
        this.shownTheme = readableTheme(this.plugin.settings);
    }

    destroy() {
        this.destroyHeadlessKetcher();
        if (this.hiddenKetcherContainer) this.hiddenKetcherContainer.remove();
        this.renderCache.clear();
    }

    // Completely destroys Ketcher (Used on plugin unload)
    destroyHeadlessKetcher() {
        this.isProcessingHeadless = false;
        if (this.hiddenKetcherContainer) {
            if (this.headlessRoot) { this.headlessRoot.unmount(); this.headlessRoot = null; } 
            else { ReactDOM.unmountComponentAtNode(this.hiddenKetcherContainer); }
            this.headlessKetcher = null;
        }
    }

    // POOLING/SLEEP MODE: Clears memory but keeps React mounted to avoid boot lag
    sleepHeadlessKetcher() {
        if (this.headlessKetcher) {
            try {
                this.headlessKetcher.setMolecule(""); // Wipe internal Ketcher memory
            } catch  { /* not needed here */ }
        }
    }

    bootHeadlessKetcher() {
        if (this.headlessKetcher || this.headlessRoot) return;
        // Ketcher could not start: ChemEdit draws what is waiting, so no note stays at "Loading…"
        window.setTimeout(() => {
            if (this.headlessKetcher) return;
            for (const t of this.headlessQueue.splice(0)) { try { t.resolve(drawOwn(this.plugin, parseAny(t.data, t.format as never), t.isInline ? t.h : undefined)); } catch { t.resolve(createErrorCard('Ketcher did not start')); } }
        }, 25000);
        const element = React.createElement(KetcherReact, {
            data: "", 
            onInit: async (ketcher: any) => { 
                this.headlessKetcher = ketcher; 
                const styleSettings = getKetcherStyleSettings(this.plugin.settings.drawingStyle);
                if (Object.keys(styleSettings).length > 0) { 
                    try { await ketcher.setSettings(styleSettings); } catch  { /* older Ketcher builds */ } 
                } 
                window.setTimeout(() => void this.processHeadlessQueue(), 500); 
            }, 
            onChange: () => {}
        });
        if (createRoot) { this.headlessRoot = createRoot(this.hiddenKetcherContainer); this.headlessRoot.render(element); } 
        else { ReactDOM.render(element, this.hiddenKetcherContainer); }
    }

    rebootHeadlessKetcher() { 
        this.destroyHeadlessKetcher(); 
        window.setTimeout(() => this.bootHeadlessKetcher(), 100); 
    }

    async processHeadlessQueue() {
        if (this.headlessTimeout) { window.clearTimeout(this.headlessTimeout); this.headlessTimeout = null; }
        
        if (!this.headlessKetcher) { this.bootHeadlessKetcher(); return; }
        
        if (this.headlessQueue.length === 0) {
            // Memory Optimization: Sleep after 15 seconds of inactivity instead of destroying
            this.headlessTimeout = window.setTimeout(() => { this.sleepHeadlessKetcher(); }, 15000); 
            return;
        }
        
        if (this.isProcessingHeadless) return;
        this.isProcessingHeadless = true; 
        
        const task = this.headlessQueue.shift(); 
        if (!task) { this.isProcessingHeadless = false; return; }
        
        let isResolved = false; 
        const timeoutId = window.setTimeout(() => { 
            if (isResolved) return; 
            isResolved = true; 
            task.resolve(createErrorCard("Preview timed out")); 
            this.rebootHeadlessKetcher(); 
        }, 12000); 

        try {
            // First normalize the input using Ketcher
            let renderData = task.data;
            if (task.format === 'mol') {
                await this.headlessKetcher.setMolecule(task.data);
                renderData = await this.headlessKetcher.getMolfile('v2000');
            }

            const w = task.w ? task.w : (task.isInline ? this.plugin.settings.inlineWidth : this.plugin.settings.width); 
            const h = task.h ? task.h : (task.isInline ? this.plugin.settings.inlineHeight : this.plugin.settings.height);
            const theme = readableTheme(this.plugin.settings);

            // --- FEATURE: FORCE SMILESDRAWER RENDERING ---
            if (this.plugin.settings.forceSmilesDrawerForAll) {
                try {
                    await this.headlessKetcher.setMolecule(renderData);
                    const smiles = await this.headlessKetcher.getSmiles();
                    if (smiles) {
                        const resultEl = uniqueIds(await this.renderWithSmilesDrawer(smiles, w, h, theme, task.isInline));
                        if (resultEl && !resultEl.hasClass('chemedit-error-card')) {
                            const cacheKey = `${task.data}_${task.format}_${w}_${h}_${theme}`;
                            this.renderCache.set(cacheKey, resultEl.cloneNode(true) as HTMLElement);
                            isResolved = true; window.clearTimeout(timeoutId); 
                            task.resolve(resultEl); 
                            this.finishHeadlessTask(); 
                            return; // Bypass Ketcher SVG generation entirely!
                        }
                    }
                } catch(e) {
                    console.warn("ChemEdit: Failed to convert to SMILES for SmilesDrawer rendering, falling back to Ketcher SVG.", e);
                }
            }

            // --- DEFAULT LOGIC: GENERATE SVG VIA KETCHER ---
            let img;
            try { 
                img = await this.headlessKetcher.generateImage(renderData, { outputFormat: 'svg', backgroundColor: '1, 1, 1', ...this.indigoOpts() }); 
            } catch  { 
                await this.headlessKetcher.setMolecule(renderData); 
                const ket = await this.headlessKetcher.getKet(); 
                img = await this.headlessKetcher.generateImage(ket, { outputFormat: 'svg', backgroundColor: '1, 1, 1', ...this.indigoOpts() }); 
            }
            
            let svgText = "";
            if (typeof img === 'string') {
                if (img.startsWith('data:image/svg+xml;base64,')) { svgText = atob(img.split(',')[1]); } 
                else if (img.startsWith('data:image/svg+xml;utf8,')) { svgText = decodeURIComponent(img.split(',')[1]); } 
                else { svgText = img; }
            } else if (img instanceof Blob) { 
                svgText = await img.text(); 
            } else if (img && typeof img.text === 'function') {
                svgText = await img.text();
            } else if (img && img.data) {
                svgText = img.data;
            }

            if (svgText && svgText.includes('<svg')) {
                const svgEl = parseSvg(namespaceSvgIds(svgText));
                if (!svgEl) throw new Error("Invalid SVG returned");
                
                // Ensure viewBox exists for responsive scaling
                const wAttr = svgEl.getAttribute('width'); const hAttr = svgEl.getAttribute('height');
                if (wAttr && hAttr && !svgEl.hasAttribute('viewBox')) { 
                    const parsedW = parseFloat(wAttr.replace(/px/g, '')); const parsedH = parseFloat(hAttr.replace(/px/g, '')); 
                    if (!isNaN(parsedW) && !isNaN(parsedH)) { svgEl.setAttribute('viewBox', `0 0 ${parsedW} ${parsedH}`); } 
                }

                svgEl.removeAttribute('width'); svgEl.removeAttribute('height');
                // Theme-aware: black bonds/labels follow the note's text colour (fixes black-on-dark
                // previews and low-contrast PDF exports); the white page background is dropped.
                makeSvgThemeAware(svgEl);

                // Natural ACS size: Rescale so one bond = 24 px (x user multiplier).
                const st = this.plugin.settings;
                const isFit = !((w === st.width && h === st.height) || (w === st.inlineWidth && h === st.inlineHeight));
                const unitsPerBond = 24; // Indigo draws ~1.034 svg units per px of 'bond-length' (23.2 -> 24.0)
                const k = (ChemRenderer.ACS_BOND_PX / unitsPerBond) * (isFit ? 1 : this.sizeMultiplier(task.isInline));
                const vb = svgEl.viewBox?.baseVal;
                if (vb && vb.width && vb.height) {
                    let nw = vb.width * k, nh = vb.height * k;
                    if (isFit) { const f = Math.min(1, w / nw, h / nh); nw *= f; nh *= f; }
                    svgEl.setAttribute('width', String(nw)); svgEl.setAttribute('height', String(nh));
                    svgEl.setCssStyles({ maxWidth: '100%', height: 'auto' });
                } else { svgEl.setCssStyles({ maxWidth: '100%' }); }
                svgEl.addClass('chemedit-acs-svg');

                const container = createDiv();
                container.className = 'chemedit-svg-preview';
                container.appendChild(svgEl);

                // Add to LRU Cache!
                const cacheKey = `${task.data}_${task.format}_${w}_${h}_${theme}`;
                this.renderCache.set(cacheKey, container.cloneNode(true) as HTMLElement);

                isResolved = true; window.clearTimeout(timeoutId); 
                task.resolve(container); 
                this.finishHeadlessTask(); 
                return;
            } throw new Error("Empty image returned");
        } catch  { 
            if (!isResolved) { 
                isResolved = true; window.clearTimeout(timeoutId); 
                task.resolve(createErrorCard("Invalid chemical format")); 
                this.finishHeadlessTask(); 
            } 
        }
    }

    finishHeadlessTask() { this.isProcessingHeadless = false; window.setTimeout(() => void this.processHeadlessQueue(), 25); }

    // ========================================================================
    // SMILESDRAWER RENDERING ENGINE (Helper)
    // ========================================================================
    /** ChemDraw "ACS Document 1996" scale in px (same mapping as the Universal plugin: 14.4 pt bond -> 24 px). */
    static readonly ACS_BOND_PX = 24;
    /** How the chosen drawing style differs from ACS, for the same bond length on the screen (ACS = 1). */
    private styleFactors() {
        const j = journalStyle(), acs = JOURNAL_STYLES.acs1996.style;
        const k = (a: number, b: number) => (a / j.bondLength) / (b / acs.bondLength);
        return { line: k(j.lineWidth, acs.lineWidth), bold: k(j.boldWidth, acs.boldWidth), hash: k(j.hashSpacing, acs.hashSpacing), label: k(j.labelSize, acs.labelSize), spacing: j.bondSpacing };
    }
    /** Indigo render options in px: 24 px bond; for ACS a 1 px line, 15 px label and 10 px sub-label. */
    private indigoOpts(): any {
        const f = this.styleFactors(), n = (v: number) => +v.toFixed(2);
        return {
            'bond-length': 23.2, 'bond-length-unit': 'px',
            'render-bond-thickness': n(Math.max(0.8, f.line)), 'render-bond-thickness-unit': 'px',
            'render-font-size': n(15 * f.label), 'render-font-size-unit': 'px',
            'render-font-size-sub': n(10 * f.label), 'render-font-size-sub-unit': 'px',
            'render-stereo-bond-width': n(2.8 * f.bold), 'render-stereo-bond-width-unit': 'px',
            'render-hash-spacing': n(1.5 * f.hash), 'render-hash-spacing-unit': 'px',
        };
    }

    /** smiles-drawer options at ACS scale. `mult` is the user size multiplier (1 = ACS). */
    private acsSmilesOptions(mult: number): any {
        const bl = ChemRenderer.ACS_BOND_PX;
        const f = this.styleFactors();
        return {
            bondLength: bl * mult, bondSpacing: (f.spacing / 100) * bl * mult, bondThickness: Math.max(0.8, f.line * mult),
            // smiles-drawer font sizes are in pt: 11.25 pt = 15 px (ACS label is 10 pt = 16.7 px; 15 px sits better beside Obsidian text).
            fontSizeLarge: 11.25 * f.label * mult, fontSizeSmall: 7.5 * f.label * mult, padding: 6 * mult,
            compactDrawing: false, scale: 1,
        };
    }

    /** Size multiplier from the old width/height settings (300x300 / 150x150 defaults = 1). */
    private sizeMultiplier(isInline: boolean): number {
        const s = this.plugin.settings;
        const m = isInline ? (s.inlineWidth || 150) / 150 : (s.width || 300) / 300;
        return Math.min(4, Math.max(0.25, m || 1));
    }

    /** Natural size, centred, only scaled down when too wide (or when a fit-box is requested). */
    private applyNaturalSizing(svg: SVGElement, fitW?: number, fitH?: number) {
        const vb = (svg as any).viewBox?.baseVal;
        const nw = vb && vb.width ? vb.width : parseFloat(svg.style.width) || 0;
        const nh = vb && vb.height ? vb.height : parseFloat(svg.style.height) || 0;
        let scale = 1;
        if (fitW && fitH && nw && nh) scale = Math.min(1, fitW / nw, fitH / nh);
        svg.setCssStyles({ width: `${nw * scale}px`, height: 'auto', maxWidth: '100%' });
        if (nw && nh) { svg.setAttribute('width', String(nw * scale)); svg.setAttribute('height', String(nh * scale)); svg.setCssStyles({ height: 'auto' }); }
        svg.addClass('chemedit-acs-svg');
    }

    public async renderWithSmilesDrawer(cleanData: string, w: number, h: number, theme: string, isInline: boolean = false): Promise<HTMLElement> {
        // smiles-drawer >= 2.4 ships an ESM build with TypeScript types. The default export is the
        // SmilesDrawer namespace class (parse, parseReaction, Drawer, SvgDrawer, ReactionDrawer...).
        const Smi = SmilesDrawer;
        const container = createDiv({ cls: 'chemedit-smiles-preview' });
        const st = this.plugin.settings;
        // An explicit box that differs from the user's default block/inline size = fit-box (grid cell, ELN thumbnail).
        const isFit = !((w === st.width && h === st.height) || (w === st.inlineWidth && h === st.inlineHeight));
        const mult = this.sizeMultiplier(isInline);
        const mo = this.acsSmilesOptions(isFit ? 1 : mult);

        const fail = (msg: string): HTMLElement => createErrorCard(msg);

        try {
            if (cleanData.includes('>')) {
                // Reaction SMILES -> ReactionDrawer always renders into an <svg>
                const reaction = await new Promise<any>((resolve, reject) => Smi.parseReaction(cleanData, resolve, reject));
                const svg = createSvg('svg');
                const rxnDrawer = new Smi.ReactionDrawer({ scale: 1, fontSize: mo.fontSizeLarge * 0.8 * 4 / 3 }, mo);
                const drawn = rxnDrawer.draw(reaction, svg, theme) || svg;
                this.applyNaturalSizing(drawn, isFit ? w : undefined, isFit ? h : undefined);
                inkOfNote(drawn, theme);
                container.appendChild(drawn);
                container.addClass('is-reaction');
            } else {
                const tree = await new Promise<any>((resolve, reject) => Smi.parse(cleanData, resolve, reject));
                if (this.plugin.settings.useSvgSmiles) {
                    const svg = createSvg('svg');
                    const drawer = new Smi.SvgDrawer(mo);
                    const drawn = drawer.draw(tree, svg, theme) || svg;
                    this.applyNaturalSizing(drawn, isFit ? w : undefined, isFit ? h : undefined);
                    inkOfNote(drawn, theme);
                    container.appendChild(drawn);
                } else {
                    // High-DPI canvas: draw at 2x and scale down with CSS (natural size = canvas size)
                    const canvas = container.createEl('canvas');
                    const drawer = new Smi.Drawer({ ...mo, width: 500, height: 500, bondLength: mo.bondLength * 2, fontSizeLarge: mo.fontSizeLarge * 2, fontSizeSmall: mo.fontSizeSmall * 2, bondThickness: mo.bondThickness * 2, bondSpacing: mo.bondSpacing * 2, padding: mo.padding * 2 });
                    canvas.width = 500; canvas.height = 500;
                    drawer.draw(tree, canvas, theme, false);
                    canvas.setCssStyles({ width: '250px', height: '250px', maxWidth: '100%' });
                }
            }
        } catch (e) {
            console.warn('ChemEdit: SmilesDrawer could not render', cleanData, e);
            return fail('Invalid SMILES');
        }
        return container;
    }

    // ========================================================================
    // PREVIEW ENTRY POINT (Intercepts all requests to check Cache first)
    // ========================================================================
    async renderMoleculeToPreview(data: string, format: string, isInline: boolean = false, overrideW?: number, overrideH?: number): Promise<HTMLElement | null> {
        if (!data) return null;
        const normalizedFormat = format ? format.toLowerCase() : 'smiles'; 
        const cleanData = normalizedFormat === 'smiles' || normalizedFormat === 'eln' ? data.trim() : data; 
        
        const w = overrideW ? overrideW : (isInline ? this.plugin.settings.inlineWidth : this.plugin.settings.width); 
        const h = overrideH ? overrideH : (isInline ? this.plugin.settings.inlineHeight : this.plugin.settings.height); 
        const theme = readableTheme(this.plugin.settings); 
        
        // --- 1. CHECK LRU CACHE ---
        const cacheKey = `${cleanData}_${normalizedFormat}_${w}_${h}_${theme}${this.plugin.settings.chemdrawLook ? '_own' : ''}`;
        const cached = this.renderCache.get(cacheKey);
        if (cached) return uniqueIds(cached.cloneNode(true) as HTMLElement);

        // --- 2. RENDER (Cache Miss) ---
        try {
            if (normalizedFormat === 'smiles' || normalizedFormat === 'eln') {
                const resultEl = uniqueIds(await this.renderWithSmilesDrawer(cleanData, w, h, theme, isInline));
                if (resultEl && !resultEl.hasClass('chemedit-error-card')) {
                    this.renderCache.set(cacheKey, resultEl.cloneNode(true) as HTMLElement);
                }
                return resultEl;
            } else if (normalizedFormat === 'cdx' || (normalizedFormat === 'cdxml' && this.plugin.settings.chemdrawLook)) {
                // `data` is CDXML here (see readStructureFile); Ketcher would lose colours, captions and arrow styles
                const own = drawOwn(this.plugin, parseAny(data, 'cdxml'), isInline ? h : undefined);
                this.renderCache.set(cacheKey, own.cloneNode(true) as HTMLElement);
                return own;
            } else if (['mol', 'cdxml', 'sdf', 'rxn', 'rdf', 'cml', 'ket', 'inchi', 'smarts', 'fasta', 'sequence', 'idt', 'helm', 'biln'].includes(normalizedFormat)) {
                // Delegate to Ketcher Headless Queue (It caches its own outputs inside processHeadlessQueue)
                return new Promise((resolve) => { 
                    this.headlessQueue.push({ data: cleanData, format: normalizedFormat, isInline, resolve, w, h }); 
                    void this.processHeadlessQueue();
                });
            } return null;
        } catch  { return null; }
    }

    // ========================================================================
    // CODEBLOCK & INLINE PROCESSORS
    // ========================================================================
    
    renderSmilesBlock(smiles: string, el: HTMLElement, ctx: any, isGridItem: boolean, w: number, h: number) {
        const wrapper = createDiv(); wrapper.setCssStyles({ cursor: "pointer" }); wrapper.title = "Double-click to edit structure"; wrapper.setCssStyles({ display: isGridItem ? "flex" : "inline-block", alignItems: "center", justifyContent: "center" });
        if (isGridItem) { wrapper.setCssStyles({ padding: "10px", backgroundColor: "var(--background-primary)", border: "1px solid var(--background-modifier-border)", borderRadius: "8px" }); }
        el.appendChild(wrapper);

        window.requestAnimationFrame(() => { void (async () => {
            const previewEl = await this.renderMoleculeToPreview(smiles, 'smiles', false, w, h);
            if(previewEl) wrapper.appendChild(previewEl); else setHtml(wrapper, `<span class="color-red">Error</span>`);
        })(); });
        
        wrapper.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            if (isGridItem) { new Notice("Cannot inline-edit grids yet. Edit code block manually."); return; }
            const view = getMarkdownViewForPath(this.plugin.app, ctx.sourcePath); if (!view) return; const info = ctx.getSectionInfo(el.parentElement || el);
            new KetcherModal(this.plugin, smiles, "smiles", (newData, isFile, newFormat) => {
                const editor = view.editor;
                if (info) {
                    if (!sameBlock(view, ctx, info, true)) { void navigator.clipboard.writeText(newData); new Notice("Copied to clipboard!"); return; }
                    if (isFile) { editor.replaceRange(`!${newData}\n`, { line: info.lineStart, ch: 0 }, { line: info.lineEnd, ch: editor.getLine(info.lineEnd).length }); } 
                    else { const finalFormat = newFormat || "smiles"; editor.replaceRange(`\`\`\`${finalFormat}\n${newData}\n\`\`\``, { line: info.lineStart, ch: 0 }, { line: info.lineEnd, ch: editor.getLine(info.lineEnd).length }); }
                }
            }).open();
        });
    }

    async processInlineString(textNode: Text, fullText: string, prefix: string, type: 'smiles'|'file', sourcePath: string) {
        const startIndex = fullText.indexOf(prefix); let endIndex = fullText.indexOf(' ', startIndex); if (endIndex === -1) endIndex = fullText.length;
        const rawData = fullText.substring(startIndex + prefix.length, endIndex).trim(); if (!rawData) return;
        const beforeText = fullText.substring(0, startIndex); const afterText = fullText.substring(endIndex);
        const parent = textNode.parentNode; if (!parent) return;

        const wrapper = createSpan(); wrapper.className = "chem-inline-wrapper"; wrapper.setCssStyles({ display: "inline-block", verticalAlign: "middle", cursor: "pointer", margin: "0 4px" }); wrapper.title = "Double-click to edit"; setHtml(wrapper, `<small class="color-text-muted">⏳</small>`);
        parent.insertBefore(document.createTextNode(beforeText), textNode); parent.insertBefore(wrapper, textNode); parent.insertBefore(document.createTextNode(afterText), textNode); parent.removeChild(textNode);

        if (type === 'smiles') {
            window.requestAnimationFrame(() => { void (async () => {
                const previewEl = await this.renderMoleculeToPreview(rawData, 'smiles', true);
                wrapper.empty(); if (previewEl) wrapper.appendChild(previewEl); else wrapper.setText('❌');
            })(); });

            wrapper.addEventListener("dblclick", (e) => {
                e.stopPropagation(); const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView); if (!view) return;
                new KetcherModal(this.plugin, rawData, "smiles", (newData, isFile, newFormat) => {
                    const editor = view.editor; const content = editor.getValue();
                    if (isFile) { editor.setValue(content.replace(prefix + rawData, `!${newData}`)); return; }
                    if (newFormat === "ket") { new Notice("Inline reactions not supported. Inserted as block."); editor.setValue(content.replace(prefix + rawData, `\n\`\`\`ket\n${newData}\n\`\`\`\n`)); return; }
                    editor.setValue(content.replace(prefix + rawData, prefix + newData));
                }).open();
            });
        } else if (type === 'file') {
            const cleanFileName = rawData.replace('[[', '').replace(']]', ''); const file = this.plugin.app.metadataCache.getFirstLinkpathDest(cleanFileName, sourcePath);
            if (file && file instanceof TFile) {
                const format = file.extension.toLowerCase(); const fileData = await this.plugin.readStructureFile(file);
                window.requestAnimationFrame(() => { void (async () => { 
                    if (format === 'svg') {
                        const ex = extractDataFromSvg(fileData);
                        if (ex) { wrapper.empty(); const svgContainer = createSpan(); setSvg(svgContainer, namespaceSvgIds(fileData)); const svgNode = svgContainer.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: `${this.plugin.settings.inlineWidth}px` }); svgNode.setCssStyles({ height: `${this.plugin.settings.inlineHeight}px` }); } wrapper.appendChild(svgContainer); } else { wrapper.setText(`❌`); }
                    } else {
                        const previewEl = await this.renderMoleculeToPreview(fileData, format, true); 
                        if (previewEl) { wrapper.empty(); wrapper.appendChild(previewEl); } else { wrapper.setText(`❌`); } 
                    }
                })(); });
                wrapper.addEventListener("dblclick", (e) => { void (async () => {
                    e.stopPropagation(); if (format === 'cdx') { void editCdxCopy(this.plugin, file); return; } const freshData = await this.plugin.readStructureFile(file);
                    let openData = freshData; let openFormat = format;
                    if (format === 'svg') { const ex = extractDataFromSvg(freshData); if (ex) { openData = ex.data; openFormat = 'svg'; } else { new Notice("Not a Ketcher SVG"); return; } }
                    new KetcherModal(this.plugin, openData, openFormat, (newData, isFile, newFormat) => { void (async () => {
                        if (isFile) { new Notice(`Saved as new file: ${newData}. Please manually update the link in your document.`); return; }
                        if (!(await saveStructureFile(this.plugin, file, newData, newFormat || format))) return; wrapper.setText(`⏳`);
                        if (format === 'svg') { wrapper.empty(); const svgContainer = createDiv(); setSvg(svgContainer, namespaceSvgIds(newData)); const svgNode = svgContainer.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: '100%', height: '100%' }); } wrapper.appendChild(svgContainer); } 
                        else { const updatedEl = await this.renderMoleculeToPreview(newData, newFormat || format, true); if (updatedEl) { wrapper.empty(); wrapper.appendChild(updatedEl); } }
                    })(); }).open();
                })(); });
            } else { wrapper.setText(`❌`); }
        }
    }

    async processFileCodeblock(source: string, el: HTMLElement, ctx: any, defaultFormat: string) {
        const wrapper = createDiv(); wrapper.setCssStyles({ cursor: "pointer", border: "1px solid var(--background-modifier-border)", borderRadius: "8px", padding: "10px", display: "block", margin: "10px 0", backgroundColor: "var(--background-primary)" }); wrapper.addClass('chemedit-filedrawing', drawingClass(this.plugin.settings.drawingPosition)); setHtml(wrapper, `<span class="color-text-muted">Loading preview...</span>`); el.appendChild(wrapper); markFrame(wrapper, this.plugin.settings.drawingPosition !== 'center');
        const rawData = source.trim(); const bracketMatch = rawData.match(/\[\[(.*?)\]\]/); let filenameToSearch = "";
        if (bracketMatch && bracketMatch[1]) filenameToSearch = bracketMatch[1]; else { const hasExt = this.plugin.getSupportedExts().some(ext => rawData.toLowerCase().endsWith(`.${ext}`)); if (hasExt) filenameToSearch = rawData; }

        if (filenameToSearch) {
            const file = this.plugin.app.metadataCache.getFirstLinkpathDest(decodeURIComponent(filenameToSearch).split('#')[0].split('?')[0].trim(), ctx.sourcePath);
            if (file && file instanceof TFile) {
                const format = file.extension.toLowerCase(); const fileData = await this.plugin.readStructureFile(file);
                if (format === 'svg') {
                    const extracted = extractDataFromSvg(fileData);
                    if (extracted) { wrapper.title = `Double-click to edit ${file.name}`; wrapper.empty(); const svgContainer = createDiv(); setSvg(svgContainer, namespaceSvgIds(fileData)); const svgNode = svgContainer.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: '100%', height: '100%' }); } wrapper.appendChild(svgContainer);
                    } else { setHtml(wrapper, `<span class="color-red">Not a Ketcher SVG</span>`); return;  }
                } else { wrapper.title = `Double-click to edit ${file.name}`; const previewEl = await this.renderMoleculeToPreview(fileData, format, false); wrapper.empty();  if (previewEl) wrapper.appendChild(previewEl); else wrapper.appendChild(createErrorCard(`Invalid format in ${file.name}`)); }

                wrapper.addEventListener("dblclick", (e) => { void (async () => {
                    e.stopPropagation(); if (format === 'cdx') { void editCdxCopy(this.plugin, file); return; } const freshData = await this.plugin.readStructureFile(file); let openData = freshData; let openFormat = format;
                    if (format === 'svg') { const ex = extractDataFromSvg(freshData); if (ex) { openData = ex.data; openFormat = 'svg'; } else { new Notice("Not a Ketcher SVG"); return; } }
                    new KetcherModal(this.plugin, openData, openFormat, (newData, isFile, newFormat) => { void (async () => {
                        if (isFile) { new Notice(`Saved as new file: ${newData}. Please update the link.`); return; }
                        if (!(await saveStructureFile(this.plugin, file, newData, newFormat || format))) return; setHtml(wrapper, `<span class="color-text-muted">Updating...</span>`);
                        if ((newFormat || format) === 'svg') { wrapper.empty(); const svgContainer = createDiv(); setSvg(svgContainer, namespaceSvgIds(newData)); const svgNode = svgContainer.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: '100%', height: '100%' }); } wrapper.appendChild(svgContainer);
                        } else { const updatedEl = await this.renderMoleculeToPreview(newData, newFormat || format, false); if (updatedEl) { wrapper.empty(); wrapper.appendChild(updatedEl); } }
                    })(); }).open();
                })(); }); return;
            }
        }

        if (!source.trim()) { wrapper.setText(`Empty block.`); return; }
        wrapper.title = `Double-click to edit structure`;
        window.requestAnimationFrame(() => { void (async () => { const previewEl = await this.renderMoleculeToPreview(source, defaultFormat, false); wrapper.empty();  if (previewEl) wrapper.appendChild(previewEl); else wrapper.appendChild(createErrorCard("Invalid chemical format")); })(); });
        wrapper.addEventListener("dblclick", (e) => { void (async () => {
            e.stopPropagation(); const view = getMarkdownViewForPath(this.plugin.app, ctx.sourcePath); if (!view) return; const info = ctx.getSectionInfo(el);
            new KetcherModal(this.plugin, source, defaultFormat, (newData, isFile, newFormat) => {
                const editor = view.editor;
                if (info) {
                    if (!sameBlock(view, ctx, info, true)) { void navigator.clipboard.writeText(newData); new Notice("Copied to clipboard!"); return; }
                    if (isFile) { editor.replaceRange(`!${newData}\n`, { line: info.lineStart, ch: 0 }, { line: info.lineEnd, ch: editor.getLine(info.lineEnd).length }); } 
                    else { const finalFormat = newFormat || defaultFormat; editor.replaceRange(`\`\`\`${finalFormat}\n${newData}\n\`\`\``, { line: info.lineStart, ch: 0 }, { line: info.lineEnd, ch: editor.getLine(info.lineEnd).length }); }
                }
            }).open();
        })(); });
    }

    /** A file shown as a turnable 3D model: always for coordinate files, for other files when asked for (![[a.mol|3d]]) or when they hold 3D coordinates. */
    private embed3D(embed: HTMLElement, wrapper: HTMLElement, file: TFile, data: string, size: { w?: number, h?: number }, flat: () => void, ctx?: MarkdownPostProcessorContext): boolean {
        const ext = file.extension.toLowerCase(), words = parseEmbedWords(embed.getAttribute('alt')), only = EXTS_3D.includes(ext);
        size = { w: size.w ?? words.width, h: size.h ?? words.height };
        const fail = (e: unknown) => { wrapper.empty(); wrapper.appendChild(createErrorCard(`${file.name}: ${e instanceof Error ? e.message : String(e)}`)); return true; };
        let real: FileModels | null = null;
        if (kind3D('', ext)) try { real = fileModels(data, ext); } catch (e) { if (only) return fail(e); }
        let view: Model3DView | null = null;
        ctx?.addChild(new (class extends MarkdownRenderChild { onunload() { view?.destroy(); } })(wrapper));
        const show = (mode: '2d' | '3d') => {
            view?.destroy(); view = null; wrapper.empty(); wrapper.toggleClass('is-3d', mode === '3d');
            wrapper.title = mode === '3d' ? '' : `Double-click to edit ${file.name}`;
            if (mode === '2d' && !only) { flat(); return; }
            try {
                if (mode === '2d') { wrapper.appendChild(drawOwn(this.plugin, parseAny(data, kind3D('', ext) as never), size.h)); return; }
                const look = look3D(this.plugin.uni, file.basename), box = wrapper.createDiv({ cls: 'chem-embed-3d' });
                if (size.w) box.setCssStyles({ width: `${size.w}px` });
                view = new Model3DView(box, real ?? parseAny(data, ext === 'cdx' ? 'cdxml' : ext as never), {
                    ...look, state: { ...look.state, ...words.state }, height: Math.max(120, size.h ?? (size.w ? Math.round(size.w * 0.75) : this.plugin.uni.settings.model3dHeight)),
                    buttons: ext.endsWith('cif') ? [] : [{ icon: 'hexagon', title: 'Show as a flat drawing', onClick: () => show('2d') }],
                });
            } catch (e) { fail(e); }
        };
        const mode = words.mode ?? (real && this.plugin.uni.settings.files3d !== 'never' ? '3d' : '2d');
        if (mode === '2d' && !only) return false;
        show(ext.endsWith('cif') ? '3d' : mode);
        return true;
    }

    async injectNativeEmbed(embed: HTMLElement, src: string, sourcePath: string, ctx?: MarkdownPostProcessorContext) {
        const file = this.plugin.app.metadataCache.getFirstLinkpathDest(src, sourcePath); if (!(file instanceof TFile)) { setHtml(embed, `<div class="chem-native-embed-wrapper color-red">File not found: ${src}</div>`); return; }
        const format = file.extension.toLowerCase(); const fileData = await this.plugin.readStructureFile(file);
        let extractedSvgData: { format: string, data: string } | null = null; if (format === 'svg') { extractedSvgData = extractDataFromSvg(fileData); if (!extractedSvgData) return;  }
        embed.classList.add('chem-custom-embed');
        // ![[file.mol|400x300]]: Obsidian puts the size on the embed (width/height, or the alt text)
        const attr = (n: string) => parseInt(embed.getAttribute(n) ?? '', 10) || undefined;
        const alt = parseEmbedSize(embed.getAttribute('alt')), size = { w: attr('width') ?? alt.width, h: attr('height') ?? alt.height };
        const fit = (el: HTMLElement) => fitEmbed(el, size.w, size.h);
        const wrapper = createDiv();  wrapper.className = "chem-native-embed-wrapper"; wrapper.setCssStyles({ cursor: "pointer", display: "flex", justifyContent: this.plugin.settings.drawingPosition === 'center' ? "center" : "flex-start", margin: "10px 0" }); wrapper.title = `Double-click to edit ${file.name}`;
        const loadingDiv = createDiv(); loadingDiv.className = "color-text-muted"; loadingDiv.setCssStyles({ padding: "15px", border: "1px solid var(--background-modifier-border)", borderRadius: "8px" }); loadingDiv.setText(`⏳ Loading ${file.extension.toUpperCase()}...`); wrapper.appendChild(loadingDiv);
        embed.empty(); embed.appendChild(wrapper);
        const observer = new MutationObserver(() => { if (!embed.contains(wrapper)) { embed.empty(); embed.appendChild(wrapper); } }); observer.observe(embed, { childList: true });

        const flat = () => { window.requestAnimationFrame(() => { void (async () => {
            let previewEl: HTMLElement | null = null;
            if (format === 'svg') { previewEl = createDiv(); setSvg(previewEl, namespaceSvgIds(fileData)); const svgNode = previewEl.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: '100%', height: '100%' }); } } 
            else { previewEl = await this.renderMoleculeToPreview(fileData, format, false);  }
            if (previewEl) { wrapper.empty(); previewEl.setCssStyles({ border: "1px solid var(--background-modifier-border)", borderRadius: "8px", padding: "10px", backgroundColor: "var(--background-primary)" }); fit(previewEl); wrapper.appendChild(previewEl); } 
            else { wrapper.empty(); wrapper.appendChild(createErrorCard(`Failed to render ${file.name}`)); }
        })(); }); };
        if (format === 'svg' || !this.embed3D(embed, wrapper, file, fileData, size, flat, ctx)) flat();

        wrapper.addEventListener("dblclick", (e) => { void (async () => {
            e.stopPropagation(); e.preventDefault(); if (wrapper.hasClass('is-3d') || EXTS_3D.includes(format)) return; if (format === 'cdx') { void editCdxCopy(this.plugin, file); return; } const freshData = await this.plugin.readStructureFile(file); let openData = freshData; let openFormat = format;
            if (format === 'svg' && extractedSvgData) { openData = extractedSvgData.data; openFormat = 'svg';  }
            new KetcherModal(this.plugin, openData, openFormat, (newData, isFile, newFormat) => { void (async () => {
                if (isFile) { new Notice(`Saved as new file: ${newData}. Please manually update the link in your document.`); return; }
                if (!(await saveStructureFile(this.plugin, file, newData, newFormat || format))) return; setHtml(wrapper, `<div class="color-text-muted" style="padding:15px; border:1px solid var(--background-modifier-border); border-radius:8px;">⏳ Updating...</div>`);
                if (format === 'svg') { wrapper.empty(); const svgContainer = createDiv(); setSvg(svgContainer, namespaceSvgIds(newData)); const svgNode = svgContainer.querySelector('svg'); if (svgNode) { svgNode.setCssStyles({ width: '100%', height: '100%' }); } svgContainer.setCssStyles({ border: "1px solid var(--background-modifier-border)", borderRadius: "8px", padding: "10px", backgroundColor: "var(--background-primary)" }); fit(svgContainer); wrapper.appendChild(svgContainer); } 
                else { const updatedEl = await this.renderMoleculeToPreview(newData, newFormat || format, false); if (updatedEl) {  wrapper.empty(); updatedEl.setCssStyles({ border: "1px solid var(--background-modifier-border)", borderRadius: "8px", padding: "10px", backgroundColor: "var(--background-primary)" }); fit(updatedEl); wrapper.appendChild(updatedEl); } }
            })(); }).open();
        })(); });
    }
}