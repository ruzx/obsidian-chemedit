// CanvasBridge.ts
import { Notice, TFile, ItemView, setIcon } from 'obsidian';
import { askOnline, openOnline } from './universal/plugin/net';
import type ChemEditPlugin from './main';
import { extractDataFromSvg } from './main';
import { editStructureCopy, saveStructureFile } from './ChemDrawFiles';
import { calculateMwOffline } from './SharedEln';
import { placeOnCanvas } from './universal/plugin/canvasplace';
import { fileStamp } from './universal/plugin/dates';
import { canvasMenu3D, show3DOnCanvas } from './universal/plugin/canvas3d';
import { canvasOf, iupacOf, type CanvasNode } from './universal/plugin/bridges/types';
import { fileModels } from './universal/chem/coords3d';

export function initCanvasBridge(plugin: ChemEditPlugin) {
    plugin.registerEvent(plugin.app.workspace.on('layout-change', () => injectCanvasUI(plugin)));
    plugin.registerEvent(plugin.app.workspace.on('active-leaf-change', () => injectCanvasUI(plugin)));
    canvasMenu3D(plugin.uni);
    plugin.app.workspace.onLayoutReady(() => window.setTimeout(() => injectCanvasUI(plugin), 1000));
    // Remove injected toolbars when the plugin is disabled
    plugin.register(() => activeDocument.querySelectorAll('.chemedit-canvas-tools').forEach(el => el.remove()));
}

function injectCanvasUI(plugin: ChemEditPlugin) {
    const view = plugin.app.workspace.getActiveViewOfType(ItemView);
    if (!view || view.getViewType() !== "canvas") return;

    const container = view.containerEl;
    const canvasUI = container.querySelector('.canvas-wrapper') || container;
    if (!canvasUI) return;

    let toolsContainer = container.querySelector<HTMLElement>('.chemedit-canvas-tools');
    if (!toolsContainer) {
        const tools = createDiv({ cls: 'chemedit-canvas-tools ce-bridge-tools' });
        toolsContainer = tools;
        canvasUI.appendChild(tools);

        const createBtn = (iconName: string, title: string, isMain: boolean, onClick: () => void) => {
            const btn = createEl('button', { cls: isMain ? 'ce-bridge-btn is-main' : 'ce-bridge-btn' });
            btn.title = title;
            setIcon(btn, iconName);
            btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); onClick(); };
            tools.appendChild(btn);
        };

        createBtn("hexagon", "Draw Structure (Select text like 'Aspirin' first to auto-convert)", true, () => void handleCanvasAction(plugin, view, 'draw'));
        createBtn("box", "Show in 3D: a card beside the selected structure, or draw a new one", false, () => {
            const canvas = canvasOf(view);
            if (canvas) void show3DOnCanvas(plugin.uni, canvas, Array.from(canvas.selection));
        });
        createBtn("info", "Extract Properties & IUPAC Name", false, () => void handleCanvasAction(plugin, view, 'props'));
        createBtn("copy", "Copy SMILES to Clipboard", false, () => void handleCanvasAction(plugin, view, 'copy'));
        createBtn("globe", "Search molecule on PubChem", false, () => void handleCanvasAction(plugin, view, 'web'));
    }

    if (!container.dataset.chemeditDblClick) {
        container.dataset.chemeditDblClick = "true";
        container.addEventListener('dblclick', (e) => {
            const canvas = canvasOf(view);
            if (!canvas) return;
            
            window.setTimeout(() => {
                const selectedNodes = Array.from(canvas.selection);
                if (selectedNodes.length === 1) {
                    const node = selectedNodes[0];
                    if (node.file) void handleCanvasAction(plugin, view, 'draw', true, node);
                }
            }, 50);
        }, true);
    }
}

// ---------------------------------------------------------
// POST-PROCESSOR: ChemDraw ACS 1996 / Total Synthesis Styler
// ---------------------------------------------------------
function applyChemDrawStyle(svg: string): string {
    let polished = svg.replace(/font-family="[^"]*"/g, 'font-family="Arial, Helvetica, sans-serif"');
    polished = polished.replace(/(stroke|fill)="#333333"/gi, '$1="#000000"');
    return polished;
}

async function handleCanvasAction(plugin: ChemEditPlugin, view: ItemView, actionType: 'draw'|'props'|'copy'|'web', isDblClick: boolean = false, targetNode: CanvasNode | null = null) {
    const canvas = canvasOf(view);
    if (!canvas) { new Notice("Canvas API not found."); return; }

    const selectedNodes = Array.from(canvas.selection);
    let initialData = "";
    let tfile: TFile | null = null;
    let nodeToUpdate = targetNode;
    let isEdit = isDblClick;

    if (!isDblClick && selectedNodes.length === 1) {
        const node = selectedNodes[0];
        if (node.text !== undefined && actionType === 'draw') {
            const textVal = node.text.trim();
            if (plugin.settings.onlineLookup) new Notice("Resolving Structure from Web...");
            let smi = textVal;
            if (!/^[A-Za-z0-9@+\-[\]()\\/=#%]+$/.test(textVal) || !/[CNOcno]/.test(textVal)) {
                if (plugin.settings.onlineLookup) try {
                    const opsin = await askOnline(`https://opsin.ch.cam.ac.uk/opsin/${encodeURIComponent(textVal)}.smi`);
                    if (opsin.status === 200) smi = opsin.text.trim();
                } catch { /* not needed here */ }
            }
            initialData = smi;
            nodeToUpdate = node;
        } 
        else if (node.file) {
            nodeToUpdate = node;
            isEdit = true;
        }
    }

    const linked: unknown = nodeToUpdate?.file;
    if (isEdit && linked instanceof TFile) {
        tfile = linked;
        if (['svg', 'mol', 'cdxml'].includes(tfile.extension.toLowerCase())) {
            initialData = await plugin.app.vault.read(tfile);
            if (tfile.extension.toLowerCase() === 'svg') {
                const ex = extractDataFromSvg(initialData);
                if (ex) initialData = ex.data;
                else { if(actionType !== 'draw') new Notice("No chemical metadata found."); return; }
            }
        } else return; 
    }

    if (actionType !== 'draw' && !initialData) { new Notice("Please select a valid chemical structure first."); return; }

    let smilesData = initialData;
    if (actionType === 'copy' || actionType === 'web' || actionType === 'props') {
        new Notice("Processing structure...", 1000);
        try { smilesData = await plugin.api.ketcher.convertFormat(initialData, 'smiles'); } 
        catch  { new Notice("Failed to convert structure."); return; }
    }

    if (actionType === 'copy') { void navigator.clipboard.writeText(smilesData); new Notice("SMILES Copied!"); return; }
    if (actionType === 'web') { openOnline(`https://pubchem.ncbi.nlm.nih.gov/#query=${encodeURIComponent(smilesData)}`); return; }

    if (actionType === 'props') {
        new Notice("Calculating Properties...");
        const props = await calculateMwOffline(smilesData, plugin);
        let iupac = "";
        if (plugin.settings.onlineLookup) try {
            const res = await askOnline(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/${encodeURIComponent(smilesData)}/property/IUPACName/JSON`);
            if (res.status === 200) iupac = iupacOf(res.json);
        } catch { /* not needed here */ }

        if (props && props.mw > 0 && nodeToUpdate) {
            const text = `${iupac ? `**Name:** ${iupac}\n` : ''}**Formula:** ${props.formula}\n**MW:** ${props.mw.toFixed(2)}`;
            canvas.createTextNode({
                pos: { x: nodeToUpdate.x, y: nodeToUpdate.y + nodeToUpdate.height + 20 },
                size: { width: Math.max(nodeToUpdate.width, 200), height: 100 },
                text: text, save: true
            });
            canvas.requestSave();
        } else { new Notice("Failed to calculate properties."); }
        return;
    }

    if (actionType === 'draw') {
        // a 3D file keeps its coordinates: its flat drawing is edited as a copy
        if (isEdit && tfile && tfile.extension.toLowerCase() === 'mol' && fileModels(initialData, 'mol')) {
            await editStructureCopy(plugin, tfile);
            return;
        }
        // a .mol or .cdxml file is saved in its own format, never as a picture
        const ext = isEdit && tfile ? tfile.extension.toLowerCase() : "svg";
        plugin.api.ketcher.openEditor(initialData, ext, (newData, isFile, newFormat) => { void (async () => {
            if (isFile) { new Notice("Cannot 'Save as file' from Canvas mode."); return; }

            if (isEdit && tfile && ext !== "svg") {
                if (!(await saveStructureFile(plugin, tfile, newData, newFormat || ext))) return;
                window.setTimeout(() => {
                    nodeToUpdate?.render?.();
                    canvas.requestSave();
                }, 150);
                new Notice("Structure Updated");
                return;
            }
            if (newFormat && newFormat !== "svg") {
                // no picture could be made: keep the drawing, but not inside an .svg file
                if (isEdit && tfile) { await saveStructureFile(plugin, tfile, newData, newFormat); return; }
                await plugin.uni.saveExport(`Structure.${newFormat}`, newData);
                return;
            }

            // 1. APPLY CHEMDRAW STYLING
            newData = applyChemDrawStyle(newData);

            // 2. EXTRACT DIMENSIONS (Fixing px strings)
            let newWidth = 300, newHeight = 300;
            const matchW = newData.match(/width="([^"]+)"/);
            const matchH = newData.match(/height="([^"]+)"/);
            const matchVB = newData.match(/viewBox="[^"]*\s[^"]*\s([^"]+)\s([^"]+)"/);
            
            if (matchW && matchH) { 
                newWidth = parseFloat(matchW[1].replace('px', '')); 
                newHeight = parseFloat(matchH[1].replace('px', '')); 
            } else if (matchVB) { 
                newWidth = parseFloat(matchVB[1]); 
                newHeight = parseFloat(matchVB[2]); 
            }

            if (isEdit && tfile && nodeToUpdate) {
                // EDIT EXISTING IN PLACE (PRESERVES CONNECTIONS!)
                await plugin.app.vault.modify(tfile, newData);

                // Update Size
                if (typeof nodeToUpdate.moveAndResize === 'function') {
                    nodeToUpdate.moveAndResize({ x: nodeToUpdate.x, y: nodeToUpdate.y, width: newWidth, height: newHeight });
                } else {
                    nodeToUpdate.width = newWidth; nodeToUpdate.height = newHeight;
                }

                // FORCE OBSIDIAN CANVAS CACHE BUST
                const shown = nodeToUpdate;
                window.setTimeout(() => {
                    if (shown.nodeEl) {
                        shown.nodeEl.querySelectorAll('img').forEach((img) => {
                            const currentSrc = img.getAttribute('src');
                            if (currentSrc) {
                                img.setAttribute('src', currentSrc.split('?')[0] + '?_t=' + Date.now());
                            }
                        });
                    }
                    nodeToUpdate?.render?.();
                    canvas.requestSave();
                }, 150);

                new Notice("Structure Updated");

            } else {
                // NEW STRUCTURE
                new Notice("Generating structure...");
                let savePath = plugin.settings.mediaSavePath || "Assets/";
                if (savePath && !savePath.endsWith("/")) savePath += "/";
                if (savePath && !plugin.app.vault.getAbstractFileByPath(savePath.slice(0,-1))) await plugin.app.vault.createFolder(savePath.slice(0,-1));
                
                const filename = `${savePath}Structure_${fileStamp()}.svg`;
                const fileToEmbed = await plugin.app.vault.create(filename, newData);
                
                // Wait for Obsidian to register the file
                await new Promise(r => window.setTimeout(r, 200));
                
                if (nodeToUpdate && nodeToUpdate.text !== undefined) {
                    const posX = nodeToUpdate.x; const posY = nodeToUpdate.y;
                    canvas.removeNode(nodeToUpdate);
                    canvas.createFileNode({ file: fileToEmbed, pos: { x: posX, y: posY }, size: { width: newWidth, height: newHeight }, save: true });
                } else {
                    canvas.createFileNode({
                        file: fileToEmbed,
                        pos: placeOnCanvas(canvas, newWidth, newHeight),
                        size: { width: newWidth, height: newHeight }, 
                        save: true
                    });
                }
                canvas.requestSave();
            }
        })(); });
    }
}