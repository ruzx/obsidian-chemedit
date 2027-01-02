// SharedContextMenu.ts
import { Menu, Notice } from 'obsidian';
import { askOnline, openOnline } from './universal/plugin/net';
import { AddToLibraryModal, addCompoundToLibrary, calculateMwOffline } from './SharedEln';
import { addCompoundToLibrary as addCompoundToDatabase } from './SharedBase';
import { ChemDataEngine } from './ChemDataEngine';
import { MassCutModal } from './universal/plugin/cutview';
import { MedChemModal } from './universal/plugin/medview';
import { parseAny } from './universal/chem/index';
import type { ChemDoc } from './universal/chem/model';
import { predictNmrText } from './NmrView';
import { copyStructurePng, copyStructureSvg } from './Mol3D';
import { iupacOf } from './universal/plugin/bridges/types';
import type ChemEditPlugin from './main';

export function populateChemicalMenu(menu: Menu, plugin: ChemEditPlugin, smiles: string) {
    
    // --- DATABASE ACTIONS ---
    menu.addItem((item) => {
        item.setTitle("Add to Inline Library (Table)").setIcon("bookmark").onClick(() => {
            new AddToLibraryModal(plugin.app, smiles, (name: string, sm: string) => { 
                void addCompoundToLibrary(plugin, name, sm); 
            }).open();
        });
    });

    menu.addItem((item) => {
        item.setTitle("Add to Compound Database (Card)").setIcon("flask-round").onClick(() => {
            addCompoundToDatabase(plugin.app, plugin, plugin.settings.elnDirectory || "Library", () => {}, smiles);
        });
    });

    menu.addSeparator();

    // --- COPY ACTIONS ---
    menu.addItem((item) => {
        item.setTitle("Copy SMILES").setIcon("copy").onClick(async () => {
            await navigator.clipboard.writeText(smiles); 
            new Notice("SMILES copied to clipboard!");
        });
    });

    menu.addItem((item) => {
        item.setTitle("Copy MOL Block (Offline)").setIcon("file-text").onClick(async () => {
            try {
                // Safely grab the headless engine from the new API
                const ketcher = plugin.api?.ketcher ? await plugin.api.ketcher.getHeadless() : plugin.headlessKetcher;
                
                if (ketcher) {
                    await ketcher.setMolecule(smiles);
                    const molBlock = await ketcher.getMolfile();
                    if (molBlock) {
                        await navigator.clipboard.writeText(molBlock);
                        new Notice("MOL Block copied to clipboard!");
                    }
                } else {
                    new Notice("Ketcher engine loading, try again in a second.");
                }
            } catch { new Notice("Error generating MOL Block."); }
        });
    });

    menu.addItem((item) => {
        item.setTitle("Copy IUPAC Name (Web)").setIcon("whole-word").onClick(async () => {
            try {
                new Notice("Fetching IUPAC name...");
                const res = await askOnline(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/${encodeURIComponent(smiles)}/property/IUPACName/JSON`);
                
                if (res.status === 200) { 
                    const iupac = iupacOf(res.json);
                    await navigator.clipboard.writeText(iupac); 
                    new Notice("IUPAC Name copied!"); 
                } else { 
                    new Notice("Failed to fetch IUPAC Name."); 
                }
            } catch { new Notice("Error fetching IUPAC Name."); }
        });
    });

    menu.addItem((item) => {
        item.setTitle("Copy MW & Formula").setIcon("info").onClick(async () => {
            try {
                // 1. Try instantaneous OpenChemLib calculation
                const offlineProps = ChemDataEngine.getPropertiesFromSmiles(smiles);
                if (offlineProps && offlineProps.mw > 0) {
                    await navigator.clipboard.writeText(`Formula: ${offlineProps.formula}, MW: ${offlineProps.mw.toFixed(2)}`); 
                    new Notice("Properties copied"); 
                } else {
                    // 2. Ketcher, then ChemEdit's own engine
                    const props = await calculateMwOffline(smiles, plugin);
                    if (props && props.mw > 0) {
                        await navigator.clipboard.writeText(`Formula: ${props.formula}, MW: ${props.mw.toFixed(2)}`); 
                        new Notice(`Copied: Formula: ${props.formula}, MW: ${props.mw.toFixed(2)}`); 
                    } else {
                        new Notice("Properties not found.");
                    }
                }
            } catch { new Notice("Error fetching properties."); }
        });
    });

    menu.addItem((item) => {
        item.setTitle("View in 3D (offline)").setIcon("rotate-3d").onClick(() => {
            plugin.show3D(smiles);
        });
    });
    const own = (open: (doc: ChemDoc) => void) => { try { open(parseAny(smiles)); } catch (e) { new Notice('Could not read the structure: ' + (e instanceof Error ? e.message : String(e))); } };
    menu.addItem((item) => {
        item.setTitle("Mass cuts (fragment masses)").setIcon("scissors").onClick(() => own((doc) => new MassCutModal(plugin.app, doc).open()));
    });
    menu.addItem((item) => {
        item.setTitle("Medicinal-chemistry properties").setIcon("pill").onClick(() => own((doc) => new MedChemModal(plugin.app, doc, plugin.uni.svgFor(doc, { maxHeight: 200 })).open()));
    });
    menu.addItem((item) => {
        item.setTitle(`Copy image as PNG (${plugin.settings?.pngScale ?? 4}×)`).setIcon("image").onClick(() => copyStructurePng(smiles, plugin.settings?.pngScale ?? 4));
    });
    menu.addItem((item) => {
        item.setTitle("Copy image as SVG").setIcon("file-image").onClick(() => copyStructureSvg(smiles));
    });

    menu.addItem((item) => {
        item.setTitle("Copy predicted NMR (offline)").setIcon("activity").onClick(async () => {
            try {
                await navigator.clipboard.writeText(await predictNmrText(smiles));
                new Notice("Predicted ¹H/¹³C NMR copied");
            } catch  { new Notice("Could not predict NMR for this structure."); }
        });
    });

    menu.addSeparator();

    // --- DYNAMIC WEB SEARCH LINKS ---
    const addCustomLink = (name: string, urlTemplate: string, icon: string) => {
        if (!name || !urlTemplate) return;
        menu.addItem((item) => {
            item.setTitle(`${name} (Web)`).setIcon(icon).onClick(() => {
                const url = urlTemplate.replace(/\{\{smiles\}\}/gi, encodeURIComponent(smiles));
                openOnline(url);
            });
        });
    };

    const s = plugin.settings;
    addCustomLink(s.contextUrl1Name, s.contextUrl1, "search");
    addCustomLink(s.contextUrl2Name, s.contextUrl2, "shopping-cart");
    addCustomLink(s.contextUrl3Name, s.contextUrl3, "activity");
    addCustomLink(s.contextUrl4Name, s.contextUrl4, "link");
}

export function showChemicalContextMenu(plugin: ChemEditPlugin, e: MouseEvent, smiles: string) {
    e.preventDefault();
    const menu = new Menu();
    populateChemicalMenu(menu, plugin, smiles);
    menu.showAtMouseEvent(e);
}