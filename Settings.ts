// Settings.ts
import { BACKUPS, backupIfDue, backupNow } from './universal/plugin/backup';
import { redrawNotes } from './universal/plugin/eln';
import { SentModal } from './universal/plugin/net';
import { STAMP_SERVICES } from './universal/chem/timestamp';
import { CHEM_PASTE } from './universal/plugin/clipboard';
import { languageChoices, obsidianLanguage, setLanguage, t as tr } from './universal/i18n/i18n';
import { App, Modal, PluginSettingTab, Setting, Notice, type SettingDefinitionItem } from 'obsidian';
import type ChemEditPlugin from './main';
import { settingShown } from './universal/plugin/simple';
import { JOURNAL_STYLES, setJournalStyle } from './universal/chem/journals';
import { openFeedback } from './universal/plugin/feedback';

/** Simple mode hides the settings that are not for every day. */
interface Row { name: string; desc: string; draw?: (x: Setting) => void }
interface Group { heading: string; icon: string; open: boolean; note: string; rows: Row[] }

export interface ChemEditSettings {
    /** only the everyday commands, menus and settings; on for new users */
    simpleMode: boolean;
    /** language of buttons, menus and messages: "auto" (as Obsidian) or a code from universal/i18n/languages.ts */
    language: string;
    enableEln: boolean;
    enableNavigator: boolean;
    enablePathways: boolean;
    enableContextMenu: boolean;
    enableExcalidrawBridge: boolean;
    enableCanvasBridge: boolean;

    /** Lab workspace (shared with the Universal version) */
    userName: string;
    labFolders: Record<string, string>;
    charMetrics: string;
    photoMaxPx: number;
    elnTemplate: 'classic' | 'electro' | 'legacy';
    /** experiment table: the one shared with ChemEdit Universal, or the 1.x table */
    elnTable: 'shared' | 'classic';
    /** setting an experiment to Completed locks it */
    elnLockCompleted: boolean;
    plan: { skin: string; edges: string; density: string; formula: string; layout: string };
    lastSystem?: { phase: string; a: string; b: string; ratio: string; additive: string };
    elnDirMigrated?: boolean;

    width: number; height: number; inlineWidth: number; inlineHeight: number;
    useSvgSmiles: boolean; 
    pngScale: number;
    drawingPosition: 'left' | 'center';
    darkEditor: boolean;
    headerButton: boolean;
    drawingStyle: string; // <-- NEW: Replaces useAcsSettings
    forceSmilesDrawerForAll: boolean; 
    lightTheme: string; darkTheme: string;
    
    inlineSmilesPrefix: string; inlineMolPrefix: string;
    smartPasteSmiles: boolean; smartPasteMol: boolean;
    supportedEmbedExtensions: string; mediaSavePath: string;
    
    showMediaRibbonIcons: boolean; 
    showElnRibbonIcon: boolean;
    showDashboardRibbonIcon: boolean;
    showNavigatorRibbonIcon: boolean; 
    
    elnDirectory: string; elnPrefix: string; elnSections: string;
    libraryFilePath: string; 
    
    contextUrl1Name: string; contextUrl1: string; contextUrl2Name: string; contextUrl2: string;
    contextUrl3Name: string; contextUrl3: string; contextUrl4Name: string; contextUrl4: string;

    navigatorDefaultTab: string;
    pathwayColors: string;
    contextLayout: Array<{ id: string; title: string; visible: boolean }>;
    /** compounds added before a library file was set */
    compoundLibrary?: Array<{ name: string; smiles: string }>;

    /** draw .cdxml with ChemEdit's own renderer (keeps ChemDraw's look) instead of Ketcher */
    chemdrawLook: boolean;
    /** allow sending structures and names to PubChem, NCI and OPSIN to look things up */
    onlineLookup: boolean;
}

export const DEFAULT_SETTINGS: ChemEditSettings = {
    language: "auto",
    enableEln: true, enableNavigator: true, enablePathways: true, enableContextMenu: true, 
    enableExcalidrawBridge: true, enableCanvasBridge: true,
    
    userName: "", labFolders: {}, charMetrics: "hnmr, cnmr, hrms, ir, mp", photoMaxPx: 1600, elnTemplate: "classic", elnTable: "shared", elnLockCompleted: true,
    plan: { skin: "auto", edges: "curved", density: "comfortable", formula: "auto", layout: "LR" },

    width: 300, height: 300, inlineWidth: 150, inlineHeight: 150, 
    lightTheme: 'light', darkTheme: 'dark',
    inlineSmilesPrefix: '$smiles=', inlineMolPrefix: '$mol=', 
    smartPasteSmiles: false, smartPasteMol: false,
    useSvgSmiles: true, pngScale: 4, drawingStyle: 'acs1996', simpleMode: false, drawingPosition: 'left', darkEditor: true, headerButton: true, forceSmilesDrawerForAll: false, mediaSavePath: "Assets/", 
    
    showMediaRibbonIcons: false, showElnRibbonIcon: true, showDashboardRibbonIcon: true, showNavigatorRibbonIcon: false, 
    
    elnDirectory: "ELN", elnPrefix: "EXP", elnSections: "TLC, LCMS, NMR",
    supportedEmbedExtensions: "mol, cdxml, ket, sdf, rxn, inchi, smarts, svg, fasta, sequence, idt, helm, biln",
    libraryFilePath: "ChemEdit/compounds.md",
    
    contextUrl1Name: "Search PubChem", contextUrl1: "https://pubchem.ncbi.nlm.nih.gov/#query={{smiles}}",
    contextUrl2Name: "Search MolPort", contextUrl2: "https://www.molport.com/shop/search-results?smiles={{smiles}}",
    contextUrl3Name: "Predict NMR (NMRium)", contextUrl3: "https://app.nmrium.com/predict?smiles={{smiles}}",
    contextUrl4Name: "Search ChemSpider", contextUrl4: "https://www.chemspider.com/Search.aspx?q={{smiles}}",
    
    navigatorDefaultTab: "context",
    pathwayColors: "#4e79a7, #f28e2c, #e15759, #76b7b2, #59a14f, #edc949, #af7aa1, #ff9da7, #9c755f, #bab0ab",
    contextLayout: [],
    chemdrawLook: false,
    onlineLookup: true
};

/** a saved text setting, or its default */
const textOf = (v: unknown, standard: string) => typeof v === 'string' ? v : standard;

export class ChemEditSettingTab extends PluginSettingTab {
    plugin: ChemEditPlugin; 
    
    constructor(app: App, plugin: ChemEditPlugin) { 
        super(app, plugin); 
        this.plugin = plugin; 
    }

    /** Every setting once: display() draws them, getSettingDefinitions() lets Obsidian 1.13 and later search them. */
    private groups(): Group[] {
        const groups: Group[] = [{ heading: '', icon: '', open: true, note: '', rows: [] }];
        const head = (heading: string, icon: string, open = false) => { groups.push({ heading, icon, open, note: '', rows: [] }); };
        const note = (text: string) => { groups[groups.length - 1].note = text; };
        const row = (name: string, desc: string, draw?: Row['draw']) => { groups[groups.length - 1].rows.push({ name, desc, draw }); };
        row('Simple mode', 'Shows only the everyday commands, menus, lab pages and settings. Turn it off to see everything. Your notes and data stay the same.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.simpleMode).onChange(async (v) => { await this.plugin.setSimple(v); this.redraw(); })); });
        
        head("General & file paths", "📂", true);
        
        row('Language', 'Language of buttons, menus and messages. Notes, structures and data are never translated. Command names and icons follow after a restart of Obsidian.', (x) => { x.addDropdown(d => { for (const [id, name] of Object.entries(languageChoices())) d.addOption(id, name); d.setValue(this.plugin.settings.language).onChange(async (v) => { this.plugin.settings.language = v; setLanguage(v, obsidianLanguage()); await this.plugin.saveSettings(); this.redraw(); redrawNotes(this.app); }); }); });
        row('Experiments folder', 'Folder where new ELN experiments are saved and where the lab workspace looks for them.', (x) => { x.addText(text => text.setPlaceholder('Experiments/').setValue(this.plugin.settings.elnDirectory).onChange(async (v) => { this.plugin.settings.elnDirectory = v; await this.plugin.saveSettings(); })); });
        row('Online lookup', 'Structures for names, names for structures, CAS numbers and hazard symbols from OPSIN, PubChem and NCI, when ChemEdit needs them. The name or the structure is sent. Off: ChemEdit refuses every such request. Links that you click still open your browser.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.onlineLookup).onChange(async (v) => { this.plugin.settings.onlineLookup = v; await this.plugin.saveSettings(); })); });
        row('What was sent online', 'Every request that ChemEdit made, with the time, the service and the text that was sent. The list stays on this device.', (x) => { x.addButton(b => b.setButtonText('Show…').onClick(() => new SentModal(this.app).open())); });
        row('Default experiment prefix', 'Prefix for new ELN files (e.g., EXP, JH, CHEM).', (x) => { x.addText(text => text.setPlaceholder('EXP').setValue(this.plugin.settings.elnPrefix).onChange(async (v) => { this.plugin.settings.elnPrefix = v; await this.plugin.saveSettings(); })); });
        row('Analytical sections', 'Comma-separated list of sections to auto-generate inside new experiments.', (x) => { x.addText(text => text.setPlaceholder('TLC, LCMS, NMR').setValue(this.plugin.settings.elnSections).onChange(async (v) => { this.plugin.settings.elnSections = v; await this.plugin.saveSettings(); })); });
        row('Compound library file path', 'Point to a .md file (e.g. Meta/Compounds.md) that contains markdown tables or lists of your common chemicals. Used for auto-filling.', (x) => { x.addText(text => text.setPlaceholder('Meta/Compounds.md').setValue(this.plugin.settings.libraryFilePath).onChange(async (v) => { this.plugin.settings.libraryFilePath = v; await this.plugin.saveSettings(); })); });
        row('Media images save path', 'Folder where camera/TLC pictures will be stored (e.g. Assets/)', (x) => { x.addText(text => text.setPlaceholder('Assets/').setValue(this.plugin.settings.mediaSavePath).onChange(async (v) => { this.plugin.settings.mediaSavePath = v; await this.plugin.saveSettings(); })); });

        head("Active modules & dashboards", "🧩");
        note("Turn off features you don't use to save memory and declutter the command palette. (Restart Obsidian for changes to take effect).");
        
        row('Enable Excalidraw bridge', 'Injects the chemical drawing toolbar into Excalidraw files.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enableExcalidrawBridge).onChange(async (v) => { this.plugin.settings.enableExcalidrawBridge = v; await this.plugin.saveSettings(); })); });
        row('Enable Canvas bridge', 'Injects the chemical drawing toolbar into native Obsidian Canvas files.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enableCanvasBridge).onChange(async (v) => { this.plugin.settings.enableCanvasBridge = v; await this.plugin.saveSettings(); })); });
        row('Enable ELN and lab workspace', 'Allows rendering of ```eln and enables the lab workspace (experiments, inventory, orders, equipment, protocols…).', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enableEln).onChange(async (v) => { this.plugin.settings.enableEln = v; await this.plugin.saveSettings(); })); });
        row('Enable Chem Navigator', 'Enables the interactive side-panel for contextual chemistry analysis.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enableNavigator).onChange(async (v) => { this.plugin.settings.enableNavigator = v; await this.plugin.saveSettings(); })); });
        row('Enable synthesis pathways', 'Allows rendering of interactive ```chem-pathway and ```synthesis-plan blocks.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enablePathways).onChange(async (v) => { this.plugin.settings.enablePathways = v; await this.plugin.saveSettings(); })); });
        row('Enable chemistry context menu', 'Shows properties and copy options when you right-click a SMILES block.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.enableContextMenu).onChange(async (v) => { this.plugin.settings.enableContextMenu = v; await this.plugin.saveSettings(); })); });


        head("Lab workspace", "🧪");
        const st = this.plugin.settings;
        row('Your name', 'Used for bookings, check-outs, order requests and protocol reviews.', (x) => { x.addText(t => t.setValue(st.userName).onChange(async (v) => { st.userName = v.trim(); await this.plugin.saveSettings(); })); });
        for (const [id, label, def] of [['compounds', 'Compounds folder', 'Library'], ['inventory', 'Inventory folder', 'Inventory'], ['orders', 'Orders folder', 'Orders'], ['equipment', 'Equipment folder', 'Equipment'], ['protocols', 'Protocols folder', 'Protocols'], ['analytics', 'Characterisation folder', 'Characterization']] as const)
            row(label, 'Notes here (or with the matching tag) appear in the lab workspace.', (x) => { x.addText(t => t.setPlaceholder(def).setValue(st.labFolders[id] ?? '').onChange(async (v) => { if (v.trim()) st.labFolders[id] = v.trim().replace(/\/$/, ''); else delete st.labFolders[id]; await this.plugin.saveSettings(); })); });
        row('Tracked analyses', 'Front-matter keys shown as columns on the Analytics page.', (x) => { x.addText(t => t.setValue(st.charMetrics).onChange(async (v) => { st.charMetrics = v; await this.plugin.saveSettings(); })); });
        row('Photo size (px)', 'Photos are downscaled to this longest side (JPEG) to keep the vault small.', (x) => { x.addText(t => t.setValue(String(st.photoMaxPx)).onChange(async (v) => { st.photoMaxPx = parseInt(v) || 1600; await this.plugin.saveSettings(); })); });
        row('New experiment template', 'MBook lab-book layout (General Remarks → Conclusion), its electrochemistry variant, or the 1.x layout.', (x) => { x.addDropdown(d => d.addOptions({ classic: 'Lab book (MBook)', electro: 'Lab book — electrochemistry', legacy: 'Simple (1.x)' }).setValue(st.elnTemplate).onChange(async (v) => { st.elnTemplate = v === 'electro' || v === 'legacy' ? v : 'classic'; await this.plugin.saveSettings(); })); });

        row('Experiment table', 'The new table suggests reagents while you type and locks finished experiments. Both use the same notes. Reopen a note to see the change.', (x) => { x.addDropdown(d => d.addOptions({ shared: 'New (as in ChemEdit Universal)', classic: '1.x table' }).setValue(st.elnTable).onChange(async (v) => { st.elnTable = v === 'classic' ? 'classic' : 'shared'; await this.plugin.saveSettings(); })); });
        row('Lock completed experiments', 'Setting an experiment to Completed locks its table and text. Analytical data and the conclusion stay open, and Unlock asks for a reason. A checksum shows later if the locked text was changed outside ChemEdit. This prevents mistakes; it is not a certified record.', (x) => { x.addToggle(t => t.setValue(st.elnLockCompleted).onChange(async (v) => { st.elnLockCompleted = v; await this.plugin.saveSettings(); })); });

        const ust = st as unknown as Record<string, unknown>;
        row('Simple ELN', 'For less on the screen: scheme, table, products and the everyday buttons (Step, Photo, TLC, Attach). New experiments start with a short note. “More” in an experiment shows the rest; nothing is deleted. For the new experiment table.', (x) => { x.addToggle(t => t.setValue(ust.elnSimple === true).onChange(async (v) => { ust.elnSimple = v; await this.plugin.saveSettings(); redrawNotes(this.app); })); });
        row('Final record (PDF)', 'A button on completed experiments: one PDF with everything readable, the original note and files inside, and its checksum in the note.', (x) => { x.addToggle(t => t.setValue(ust.elnRecord !== false).onChange(async (v) => { ust.elnRecord = v; await this.plugin.saveSettings(); })); });
        row('Trusted time stamp for final records', 'Shows that the record existed at that time (RFC 3161). Only the checksum is sent, never your data. For “Another service…” put its address in the box. In the EU, only the stamp of a qualified (eIDAS) service is presumed correct by law.', (x) => { x.addDropdown(d => d.addOptions(STAMP_SERVICES).setValue(textOf(ust.recordStamp, '')).onChange(async (v) => { ust.recordStamp = v; await this.plugin.saveSettings(); }))
            .addText(t => t.setPlaceholder('https://…').setValue(textOf(ust.recordStampUrl, '')).onChange(async (v) => { ust.recordStampUrl = v.trim(); await this.plugin.saveSettings(); })); });
        row('Back up experiments', 'A dated copy of all experiments with their files, in one .eln file (a ZIP that opens without ChemEdit). Made on a computer when an experiment has changed; the last 5 are kept, older ones go to the trash. The copies lie in this vault: for safety against a lost disk, sync or copy that folder to another place.', (x) => { x.addDropdown(d => d.addOptions(BACKUPS).setValue(textOf(ust.backupEvery, 'off')).onChange(async (v) => { ust.backupEvery = v; await this.plugin.saveSettings(); void backupIfDue(this.plugin.uni); }))
            .addText(t => t.setPlaceholder('ChemEdit backups').setValue(textOf(ust.backupFolder, '')).onChange(async (v) => { ust.backupFolder = v.trim().replace(/^\/+|\/+$/g, ''); await this.plugin.saveSettings(); }))
            .addButton(b => b.setButtonText('Back up now').onClick(() => { void backupNow(this.plugin.uni); })); });
        row('Use list files as inventory', 'A .csv, .xlsx or .dwar file in the inventory or compounds folder is shown there as one searchable list (text, structure, formula, mass) and offered while you type a reagent. The file is only read. Off: such files are ignored.', (x) => { x.addToggle(t => t.setValue(ust.stockLists !== false).onChange(async (v) => { ust.stockLists = v; await this.plugin.saveSettings(); })); });
        row('Experiments as folder notes', 'New experiments become ELN/EXP-001/EXP-001.md; their photos and files go into that folder.', (x) => { x.addToggle(t => t.setValue(!!ust.elnFolderNotes).onChange(async (v) => { ust.elnFolderNotes = v; await this.plugin.saveSettings(); })); });
        row('Inbox folder', 'Drop photos, spectra (JCAMP-DX), Excel files here: a file whose name holds an experiment code is moved into that experiment.', (x) => { x.addText(t => t.setPlaceholder('ELN/Inbox').setValue(textOf(ust.elnInboxFolder, 'ELN/Inbox')).onChange(async (v) => { ust.elnInboxFolder = v.replace(/^\/|\/$/g, ''); await this.plugin.saveSettings(); }))
            .addButton(b => b.setButtonText('File now').onClick(() => { void (this.plugin.app as unknown as { commands: { executeCommandById(id: string): boolean } }).commands.executeCommandById(this.plugin.manifest.id + ':eln-file-inbox'); })); });
        row('File the inbox automatically', 'As soon as a file appears in the inbox folder.', (x) => { x.addToggle(t => t.setValue(ust.elnInboxAuto !== false).onChange(async (v) => { ust.elnInboxAuto = v; await this.plugin.saveSettings(); })); });
        row('Read the experiment code from photos', '“Lab photo” looks for a code such as EXP253 on a piece of paper in the picture and fills it in. It works offline; no picture leaves the device. Off: you type or pick the experiment.', (x) => { x.addToggle(t => t.setValue(ust.elnPhotoOcr !== false).onChange(async (v) => { ust.elnPhotoOcr = v; await this.plugin.saveSettings(); })); });
        row('Show the files of the experiment’s folder', 'Under the table: photos, TLC plates, spectra and other files that lie in the folder, with a button for those that are not in the note yet.', (x) => { x.addToggle(t => t.setValue(ust.elnShowFiles !== false).onChange(async (v) => { ust.elnShowFiles = v; await this.plugin.saveSettings(); })); });
        row('Show the procedure under the table', 'An experimental paragraph whose names and amounts follow the table. Off: it is only hidden, text you wrote stays in the note.', (x) => { x.addToggle(t => t.setValue(ust.elnProcedure !== false).onChange(async (v) => { ust.elnProcedure = v; await this.plugin.saveSettings(); })); });
        row('Paste from ChemDraw', 'What Ctrl+V does in a note when a ChemDraw drawing is on the clipboard (desktop app). Choose “Do nothing special” to get the picture as before.', (x) => { x.addDropdown(d => d.addOptions(CHEM_PASTE).setValue(textOf(ust.chemPaste, 'auto')).onChange(async (v) => { ust.chemPaste = v; await this.plugin.saveSettings(); })); });
        row('Report a problem or suggestion', 'Prepare a GitHub issue (or copy the text) with optional system info.', (x) => { x.addButton(b => b.setButtonText('Report…').onClick(() => openFeedback(this.plugin.uni))); });

        head("Synthesis plans", "🗺️");
        const pl = (st.plan ??= { ...DEFAULT_SETTINGS.plan });
        row('Skin', "Default look of every synthesis plan. A block's own skin: line, or the view panel, still wins.", (x) => { x.addDropdown(d => d.addOptions({ auto: 'Obsidian (follows the theme)', paper: 'Paper', dark: 'Night (dark)', blueprint: 'Blueprint', chalk: 'Chalkboard', print: 'Print (black on white)' }).setValue(pl.skin).onChange(async (v) => { pl.skin = v; await this.plugin.saveSettings(); })); });
        row('Arrows', '', (x) => { x.addDropdown(d => d.addOptions({ curved: 'Curved', elbow: 'Elbow', straight: 'Straight' }).setValue(pl.edges).onChange(async (v) => { pl.edges = v; await this.plugin.saveSettings(); })); });
        row('Direction', '', (x) => { x.addDropdown(d => d.addOptions({ LR: 'Left → right', TB: 'Top ↓ down' }).setValue(pl.layout).onChange(async (v) => { pl.layout = v; await this.plugin.saveSettings(); })); });
        row('Density', '', (x) => { x.addDropdown(d => d.addOptions({ comfortable: 'Roomy', compact: 'Compact' }).setValue(pl.density).onChange(async (v) => { pl.density = v; await this.plugin.saveSettings(); })); });
        row('Formula text', 'Smart: H2SO4, CH2Cl2 and Ph2S+ get sub/superscripts; labels such as P1 or 3a do not. ChemDraw: every number after a letter is a subscript. Off: as typed.', (x) => { x.addDropdown(d => d.addOptions({ auto: 'Smart (default)', on: 'ChemDraw formula style', off: 'Off' }).setValue(pl.formula).onChange(async (v) => { pl.formula = v; await this.plugin.saveSettings(); })); });

        head("Context menu web links", "🌐");
        note("Customize the web searches available when you right-click a chemical structure. Use {{smiles}} to inject the SMILES string.");
        
        row('Custom link 1 name', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl1Name).onChange(async (v) => { this.plugin.settings.contextUrl1Name = v; await this.plugin.saveSettings(); })); });
        row('Custom link 1 URL', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl1).onChange(async (v) => { this.plugin.settings.contextUrl1 = v; await this.plugin.saveSettings(); })); });
        row('Custom link 2 name', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl2Name).onChange(async (v) => { this.plugin.settings.contextUrl2Name = v; await this.plugin.saveSettings(); })); });
        row('Custom link 2 URL', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl2).onChange(async (v) => { this.plugin.settings.contextUrl2 = v; await this.plugin.saveSettings(); })); });
        row('Custom link 3 name', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl3Name).onChange(async (v) => { this.plugin.settings.contextUrl3Name = v; await this.plugin.saveSettings(); })); });
        row('Custom link 3 URL', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl3).onChange(async (v) => { this.plugin.settings.contextUrl3 = v; await this.plugin.saveSettings(); })); });
        row('Custom link 4 name', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl4Name).onChange(async (v) => { this.plugin.settings.contextUrl4Name = v; await this.plugin.saveSettings(); })); });
        row('Custom link 4 URL', '', (x) => { x.addText(text => text.setValue(this.plugin.settings.contextUrl4).onChange(async (v) => { this.plugin.settings.contextUrl4 = v; await this.plugin.saveSettings(); })); });


        head("Rendering & theming", "🎨");
        row('Image size (block embeds)', 'Width and Height of the rendered structure blocks (pixels)', (x) => { x.addText(text => text.setPlaceholder('Width (300)').setValue(this.plugin.settings.width.toString()).onChange(async (v) => { this.plugin.settings.width = parseInt(v) || 300; await this.plugin.saveSettings(); })).addText(text => text.setPlaceholder('Height (300)').setValue(this.plugin.settings.height.toString()).onChange(async (v) => { this.plugin.settings.height = parseInt(v) || 300; await this.plugin.saveSettings(); })); });
        row('Render SMILES as SVG', 'Uses SVG instead of High-DPI Canvas for SMILES blocks.', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.useSvgSmiles).onChange(async (value) => { this.plugin.settings.useSvgSmiles = value; await this.plugin.saveSettings(); })); });
        
        row('PNG export resolution', 'Scale used by "Copy image as PNG" in the structure right-click menu. 4× is about 300 dpi at normal figure size.', (x) => { x.addDropdown(drop => drop.addOption('2', '2×').addOption('4', '4× (≈300 dpi)').addOption('6', '6×').addOption('8', '8×')
                .setValue(String(this.plugin.settings.pngScale ?? 4))
                .onChange(async (v) => { this.plugin.settings.pngScale = parseInt(v) || 4; await this.plugin.saveSettings(); })); });

        row('Show .cdxml files as ChemDraw drew them', 'Keeps the colours, arrows, captions and text sizes of ChemDraw files. Off: drawn by Ketcher, as in earlier versions. Reopen a note to see the change.', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.chemdrawLook).onChange(async (value) => { this.plugin.settings.chemdrawLook = value; await this.plugin.saveSettings(); })); });

        row('Force SmilesDrawer for all formats', 'Converts non-SMILES formats (like .cdxml) to SMILES in the background and renders them uniformly with SmilesDrawer.', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.forceSmilesDrawerForAll).onChange(async (value) => { this.plugin.settings.forceSmilesDrawerForAll = value; await this.plugin.saveSettings(); this.plugin.renderer.renderCache.clear(); })); });
        
        row('Drawing style', 'Line widths, wedges, label size and double-bond spacing of the journal style sheets, in notes, exports and CDXML. ChemDraw files keep their own style. Reopen a note to see the change.', (x) => { x.addDropdown(drop => drop.addOption('default', 'Default (Ketcher)').addOptions(Object.fromEntries(Object.entries(JOURNAL_STYLES).map(([id, j]) => [id, j.label]))).setValue(this.plugin.settings.drawingStyle).onChange(async (v) => { this.plugin.settings.drawingStyle = v; setJournalStyle(v); await this.plugin.saveSettings(); this.plugin.renderer.renderCache.clear(); this.plugin.renderer.rebootHeadlessKetcher(); })); });
        
        const themeOptions = { 'light': 'Light', 'dark': 'Dark', 'oldschool': 'Oldschool (B&W)', 'solarized': 'Solarized Light', 'solarized-dark': 'Solarized Dark', 'matrix': 'Matrix', 'cyberpunk': 'Cyberpunk' };
        row('Position of drawings', 'Where a drawing stands in a note.', (x) => { x.addDropdown(d => d.addOptions({ left: 'Left', center: 'Centre' }).setValue(this.plugin.settings.drawingPosition).onChange(async (v) => { this.plugin.settings.drawingPosition = v as 'left' | 'center'; await this.plugin.saveSettings(); this.plugin.refreshNotes(); })); });
        row('Dark drawing window', 'With a dark Obsidian theme, Ketcher is dark too. Colours are shown a little differently while you draw; the saved drawing is the same.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.darkEditor).onChange(async (v) => { this.plugin.settings.darkEditor = v; await this.plugin.saveSettings(); })); });
        row('Colours in a light theme', 'Colours of SMILES drawings.', (x) => { x.addDropdown(dropdown => dropdown.addOptions(themeOptions).setValue(this.plugin.settings.lightTheme).onChange(async (value) => { this.plugin.settings.lightTheme = value; await this.plugin.saveSettings(); this.plugin.refreshNotes(); })); });
        row('Colours in a dark theme', 'A choice that cannot be read on a dark page is shown in its light version.', (x) => { x.addDropdown(dropdown => dropdown.addOptions(themeOptions).setValue(this.plugin.settings.darkTheme).onChange(async (value) => { this.plugin.settings.darkTheme = value; await this.plugin.saveSettings(); this.plugin.refreshNotes(); })); });
        row('Draw button in notes', 'A hexagon at the top right of every note. Useful when the left bar of Obsidian is hidden.', (x) => { x.addToggle(t => t.setValue(this.plugin.settings.headerButton).onChange(async (v) => { this.plugin.settings.headerButton = v; await this.plugin.saveSettings(); this.plugin.updateHeaderButtons(); })); });

        head("3D view", "🧊");
        const u3 = this.plugin.uni.settings, save3 = async () => { await this.plugin.saveSettings(); };
        row('3D preview look', 'How a structure looks in a ```chem3d block and in the 3D window.', (x) => { x.addDropdown(d => d.addOptions({ ball: 'Ball and stick', stick: 'Sticks', space: 'Space filling', wire: 'Wire' }).setValue(u3.model3dStyle).onChange(async (v) => { u3.model3dStyle = v as typeof u3.model3dStyle; await save3(); })); });
        row('3D colours', 'Soft: calmer versions of the usual element colours. Classic: the standard CPK set of Jmol.', (x) => { x.addDropdown(d => d.addOptions({ soft: 'Soft', cpk: 'Classic (CPK)' }).setValue(u3.model3dColours).onChange(async (v) => { u3.model3dColours = v as typeof u3.model3dColours; await save3(); })); });
        row('Files with 3D coordinates', 'How ![[file.xyz]] and an opened file look. One file: ![[file.xyz|2d]] or ![[file.mol|3d]].', (x) => { x.addDropdown(d => d.addOptions({ auto: 'In 3D', never: 'As a flat drawing' }).setValue(u3.files3d).onChange(async (v) => { u3.files3d = v as typeof u3.files3d; await save3(); this.plugin.refreshNotes(); })); });
        row('3D preview: hydrogens', 'Show the hydrogens the 3D shape adds.', (x) => { x.addToggle(t => t.setValue(u3.model3dHydrogens).onChange(async (v) => { u3.model3dHydrogens = v; await save3(); })); });
        row('Optimize 3D shapes', 'Relaxes the 3D shape of a drawing with the MMFF94 force field. Off: a quick estimate.', (x) => { x.addToggle(t => t.setValue(u3.optimize3d).onChange(async (v) => { u3.optimize3d = v; await save3(); })); });
        row('3D preview height (px)', 'Height of a ```chem3d block or a 3D file in a note.', (x) => { x.addText(t => t.setValue(String(u3.model3dHeight)).onChange(async (v) => { u3.model3dHeight = parseInt(v) || 300; await save3(); })); });

        head("Smart paste & inline embeds", "📋");
        row('Auto-format pasted SMILES', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.smartPasteSmiles).onChange(async (value) => { this.plugin.settings.smartPasteSmiles = value; await this.plugin.saveSettings(); })); });
        row('Auto-format pasted MOL text', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.smartPasteMol).onChange(async (value) => { this.plugin.settings.smartPasteMol = value; await this.plugin.saveSettings(); })); });
        row('Supported file extensions', 'Comma-separated list of extensions that render automatically via ![[file.ext]]', (x) => { x.addText(text => text.setPlaceholder('mol, cdxml, ket...').setValue(this.plugin.settings.supportedEmbedExtensions).onChange(async (v) => { this.plugin.settings.supportedEmbedExtensions = v; await this.plugin.saveSettings(); })); });
        row('Inline image size', 'Max width/height for inline text structures.', (x) => { x.addText(text => text.setPlaceholder('Width (150)').setValue(this.plugin.settings.inlineWidth.toString()).onChange(async (v) => { this.plugin.settings.inlineWidth = parseInt(v) || 150; await this.plugin.saveSettings(); })).addText(text => text.setPlaceholder('Height (150)').setValue(this.plugin.settings.inlineHeight.toString()).onChange(async (v) => { this.plugin.settings.inlineHeight = parseInt(v) || 150; await this.plugin.saveSettings(); })); });
        row('Inline prefixes', 'Text prefixes used to trigger inline rendering.', (x) => { x.addText(text => text.setPlaceholder('SMILES ($smiles=)').setValue(this.plugin.settings.inlineSmilesPrefix).onChange(async (v) => { this.plugin.settings.inlineSmilesPrefix = v; await this.plugin.saveSettings(); })).addText(text => text.setPlaceholder('Files ($mol=)').setValue(this.plugin.settings.inlineMolPrefix).onChange(async (v) => { this.plugin.settings.inlineMolPrefix = v; await this.plugin.saveSettings(); })); });

        head("Sidebar ribbon icons", "🗂️");
        row('Show LIMS dashboards icon', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.showDashboardRibbonIcon).onChange(async (value) => { this.plugin.settings.showDashboardRibbonIcon = value; await this.plugin.saveSettings(); this.plugin.refreshRibbonIcons(); })); });
        row('Show "Create blank ELN" icon', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.showElnRibbonIcon).onChange(async (value) => { this.plugin.settings.showElnRibbonIcon = value; await this.plugin.saveSettings(); this.plugin.refreshRibbonIcons(); })); });
        row('Show "Take photo/TLC" icons', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.showMediaRibbonIcons).onChange(async (value) => { this.plugin.settings.showMediaRibbonIcons = value; await this.plugin.saveSettings(); this.plugin.refreshRibbonIcons(); })); });
        row('Show Chem Navigator icon', '', (x) => { x.addToggle(toggle => toggle.setValue(this.plugin.settings.showNavigatorRibbonIcon).onChange(async (value) => { this.plugin.settings.showNavigatorRibbonIcon = value; await this.plugin.saveSettings(); this.plugin.refreshRibbonIcons(); })); });

        head('Danger zone', '⚠️');
        row('Reset to default settings', 'Restores every ChemEdit option to its default value. This cannot be undone.', (x) => { x.addButton(btn => btn.setButtonText('Reset').setClass('mod-warning').onClick(() => {
                new ConfirmModal(this.app, 'Reset all ChemEdit settings to their defaults? This cannot be undone.', async () => {
                    this.plugin.settings = Object.assign({}, DEFAULT_SETTINGS);
                    await this.plugin.saveSettings();
                    new Notice("ChemEdit settings reset to defaults. Please restart Obsidian.");
                    this.redraw();
                }).open();
            })); });
        if (!this.plugin.settings.simpleMode) return groups;
        // simple mode: only the settings for every day
        return groups.map((g) => ({ ...g, note: '', open: true, rows: g.rows.filter((r) => r.name === 'Simple mode' || settingShown(this.plugin, r.name)) })).filter((g) => g.rows.length);
    }

    private redraw() { const tab = this as unknown as { update?: () => void }; if (typeof tab.update === 'function') tab.update(); else this.drawAll(); }

    /** Obsidian before 1.13. */
    display(): void { this.drawAll(); }

    private drawAll(): void {
        const { containerEl } = this;
        containerEl.empty();
        this.groups().forEach((g, i) => {
            let box = containerEl;
            if (g.heading) {
                const details = containerEl.createEl('details', { cls: 'chemedit-settings-section' });
                if (g.open) details.setAttribute('open', '');
                const summary = details.createEl('summary', { cls: 'chemedit-settings-summary' });
                summary.createSpan({ cls: 'chemedit-settings-summary-icon', text: g.icon });
                summary.createSpan({ text: g.heading });
                box = details.createDiv({ cls: 'chemedit-settings-section-body' });
                if (g.note) box.createEl('p', { text: g.note, cls: 'setting-item-description' });
            }
            for (const r of g.rows) { const x = new Setting(box).setName(r.name); if (r.desc) x.setDesc(r.desc); r.draw?.(x); }
            if (i === 0) this.howTo(containerEl);
        });
    }

    private howTo(containerEl: HTMLElement): void {
        const howtoEl = containerEl.createDiv({ cls: 'chemedit-settings-howto' });
        howtoEl.createDiv({ cls: 'chemedit-settings-howto-title', text: 'Quick how-to' });
        const ul = howtoEl.createEl('ul');
        const tip = (label: string, parts: (string | { code: string })[]) => {
            const li = ul.createEl('li');
            li.createEl('b', { text: `${label}: ` });
            for (const p of parts) { if (typeof p === 'string') li.appendText(p); else li.createEl('code', { text: p.code }); }
        };
        tip('Draw', ['Click the hexagon at the top right of a note to draw a new structure.']);
        tip('Embeds', ['Type ', { code: '![[molecule.mol]]' }, ' or ', { code: '![[reaction.rxn]]' }, ' directly in any note.']);
        tip('Lab', ['Click the flask icon in the ribbon (or use the command palette, ', { code: 'Ctrl+P' }, ') to open the lab workspace.']);
        tip('Edit', ['Double-click any rendered molecule to open Ketcher.']);
    }

    getSettingDefinitions(): SettingDefinitionItem[] {
        return this.groups().map((g) => ({
            type: 'group' as const, ...(g.heading ? { heading: tr(g.heading) } : {}),
            items: [
                ...(g.note ? [{ name: tr(g.note) }] : []),
                ...g.rows.map((r) => (r.draw ? { name: tr(r.name), desc: tr(r.desc), render: r.draw } : { name: tr(r.name), desc: tr(r.desc) })),
            ],
        }));
    }
}

/** Simple yes/no confirmation dialog (replaces window.confirm, which is not allowed in plugins). */
export class ConfirmModal extends Modal {
    constructor(app: App, private message: string, private onConfirm: () => void | Promise<void>) { super(app); }
    onOpen() {
        this.setTitle('Please confirm');
        this.contentEl.createEl('p', { text: this.message });
        new Setting(this.contentEl)
            .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
            .addButton(b => b.setButtonText('Confirm').setClass('mod-warning').onClick(async () => { this.close(); await this.onConfirm(); }));
    }
    onClose() { this.contentEl.empty(); }
}
