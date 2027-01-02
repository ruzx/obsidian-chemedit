// LivePreview.ts
import { RangeSetBuilder } from "@codemirror/state";
import { EditorView, ViewPlugin, ViewUpdate, WidgetType, Decoration, DecorationSet } from "@codemirror/view";
import { TFile } from 'obsidian';
import type ChemEditPlugin from './main';
import { EXTS_3D, extractDataFromSvg, namespaceSvgIds, setSvg } from './utils';

// ============================================================================
// INLINE WIDGET DEFINITION
// ============================================================================
class ChemInlineWidget extends WidgetType {
    constructor(
        public data: string, 
        public type: 'smiles' | 'file', 
        public plugin: ChemEditPlugin
    ) { 
        super(); 
    }

    eq(other: ChemInlineWidget) { 
        return this.data === other.data && this.type === other.type; 
    }

    toDOM() {
        const wrapper = createSpan(); 
        wrapper.className = "chem-inline-widget"; 
        wrapper.setCssStyles({ display: "inline-block", verticalAlign: "middle", cursor: "pointer", margin: "0 4px" }); 
        wrapper.setText(`⏳`);

        // THROTTLING OPTIMIZATION:
        // Do not render the image until the widget actually enters the viewport.
        // This stops CodeMirror from freezing when opening a massive file with 100s of structures.
        const observer = new IntersectionObserver((entries, obs) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    obs.disconnect(); // Only trigger once, then disconnect to free memory
                    
                    window.requestAnimationFrame(() => { void (async () => {
                        if (this.type === 'smiles') { 
                            // Note: `plugin.renderMoleculeToPreview` is a delegated method in main.ts
                            // which automatically checks the LRU cache first!
                            const el = await this.plugin.renderMoleculeToPreview(this.data, 'smiles', true); 
                            wrapper.empty(); 
                            if (el) wrapper.appendChild(el); 
                            else wrapper.setText('❌'); 
                        } else {
                            const cleanName = this.data.replace('[[', '').replace(']]', ''); 
                            const file = this.plugin.app.metadataCache.getFirstLinkpathDest(cleanName, "");
                            
                            if (file && file instanceof TFile) {
                                const format = file.extension.toLowerCase(); 
                                const fileData = await this.plugin.readStructureFile(file);
                                
                                if (format === 'svg') { 
                                    const extracted = extractDataFromSvg(fileData); 
                                    if (extracted) { 
                                        wrapper.empty(); 
                                        const svgContainer = createSpan(); 
                                        setSvg(svgContainer, namespaceSvgIds(fileData)); 
                                        const svgNode = svgContainer.querySelector('svg'); 
                                        
                                        if (svgNode) {  
                                            svgNode.setCssStyles({ width: `${this.plugin.settings.inlineWidth}px` });  
                                            svgNode.setCssStyles({ height: `${this.plugin.settings.inlineHeight}px` });  
                                        } 
                                        wrapper.appendChild(svgContainer); 
                                        return; 
                                    } else { 
                                        wrapper.setText('❌'); 
                                        return; 
                                    } 
                                }
                                
                                const el = await this.plugin.renderMoleculeToPreview(fileData, format, true); 
                                wrapper.empty(); 
                                if (el) wrapper.appendChild(el); 
                                else wrapper.setText('❌');
                            } else { 
                                wrapper.setText('❌'); 
                            }
                        }
                    })(); });
                }
            });
        }, { rootMargin: '50px' }); // Starts rendering 50px before it scrolls onto the screen

        observer.observe(wrapper);
        return wrapper;
    }
}

// ============================================================================
// CODEMIRROR VIEW PLUGIN
// ============================================================================
export function buildLivePreviewPlugin(plugin: ChemEditPlugin) {
    return ViewPlugin.fromClass(class {
        decorations: DecorationSet;
        
        constructor(view: EditorView) { 
            this.decorations = this.buildDecorations(view); 
            this.processEmbeds(view); 
        }
        
        update(update: ViewUpdate) { 
            if (update.docChanged || update.viewportChanged || update.selectionSet) { 
                this.decorations = this.buildDecorations(update.view); 
                
                // Small debounce for native embeds processing to avoid locking the UI during rapid typing/scrolling
                window.setTimeout(() => this.processEmbeds(update.view), 50); 
            } 
        }
        
        buildDecorations(view: EditorView) {
            const builder = new RangeSetBuilder<Decoration>(); 
            const prefixSmiles = plugin.settings.inlineSmilesPrefix; 
            const prefixMol = plugin.settings.inlineMolPrefix;
            
            if (!prefixSmiles && !prefixMol) return builder.finish();
            
            // Only process strings that are currently visible to the user
            for (let {from, to} of view.visibleRanges) {
                const text = view.state.doc.sliceString(from, to); 
                let match; 
                
                const escapeRegex = (s: string) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
                const regexSrc: string[] = []; 
                if (prefixSmiles) regexSrc.push(`(?:${escapeRegex(prefixSmiles)}[^\\s]+)`); 
                if (prefixMol) regexSrc.push(`(?:${escapeRegex(prefixMol)}[^\\s]+)`); 
                const regex = new RegExp(regexSrc.join('|'), 'g');
                
                while ((match = regex.exec(text)) !== null) {
                    const start = from + match.index; 
                    const end = start + match[0].length; 
                    
                    // Do not render the widget if the cursor is touching it (let the user edit the raw text)
                    const hasCursorInside = view.state.selection.ranges.some(r => r.from >= start && r.to <= end); 
                    if (hasCursorInside) continue;
                    
                    const isSmiles = prefixSmiles && match[0].startsWith(prefixSmiles); 
                    const prefixLen = isSmiles ? prefixSmiles.length : prefixMol.length; 
                    const data = match[0].substring(prefixLen);
                    
                    builder.add(start, end, Decoration.replace({ 
                        widget: new ChemInlineWidget(data, isSmiles ? 'smiles' : 'file', plugin) 
                    }));
                }
            }
            return builder.finish();
        }
        
        processEmbeds(view: EditorView) {
            // Allows native file embeds (![[molecule.mol]]) to render perfectly inside CodeMirror
            const embeds = view.dom.querySelectorAll('.internal-embed'); 
            const activeExts = [...plugin.getSupportedExts(), ...EXTS_3D];
            
            embeds.forEach(embed => {
                const src = embed.getAttribute('src'); 
                if (!src) return; 
                
                const lowerSrc = src.toLowerCase(); 
                const hasExt = activeExts.some(ext => lowerSrc.endsWith(`.${ext}`));
                
                if (hasExt) { 
                    if (embed.hasAttribute('data-chem-preview-done')) return; 
                    embed.setAttribute('data-chem-preview-done', 'true'); 
                    void plugin.renderer.injectNativeEmbed(embed as HTMLElement, src, ""); 
                }
            });
        }
    }, { 
        decorations: v => v.decorations 
    });
}