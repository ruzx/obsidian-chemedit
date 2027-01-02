# Changes

What changed in each version of ChemEdit. Downloads are on the [Releases page](https://github.com/ruzx/obsidian-chemedit/releases). How to use it: [ChemEdit guide](https://ruzx.github.io/chemedit-guide/).

## 1.10.2

- **Fixed**: ChemEdit 1.10.0 did not start in Obsidian 1.13 and later ("Cannot read properties of undefined").
- **Fixed, Canvas**: a new 3D card shows the structure at once. Before, it showed its text until you clicked outside the card.
- Two warnings of Obsidian's review are fixed. `main.js` is now the same whatever folder it is built in.

## 1.10.0

Brings the new functions of ChemEdit Universal 1.11 to 1.13.

- **3D on the Canvas**: select a card with a structure and press the new 3D button (cube). See `docs/canvas-3d.md`.
- **Your own calculators**: a `chem-calc` block with `type: custom`. *Save to my calculators* keeps it for other notes.
- **Optimiser**: a `chem-calc` block with `type: optimize` suggests which experiments to run next. See `docs/optimise.md`.
- **Notebook**: cost of an experiment from `price:` or `price_ml:`, and the CHEM21 rank of the solvent.
- **Selected text to structure**: a new command.
- **Fixed**: H-bond donors and acceptors are now shown in the properties. The search by SMARTS pattern now works. Editing a `.mol` file with 3D coordinates from the Canvas edits a copy, so the 3D coordinates stay.
- **Fixed, API**: `convertFormat(..., 'svg')` returns SVG text, as its description says.
- **Removed**: the script engine (it was off by default) and starting the separate program xtb. ChemEdit no longer runs text as code and no longer starts other programs. Your script files stay where they are. The built-in GFN2-xTB works as before.
- **No warnings in Obsidian's code check**: about 3,900 findings are fixed. One website warning stays: `main.js` is larger than 5 MB, because Ketcher is.
- Pictures of the 3D view in the README.

## 1.9.0

Brings the new functions of ChemEdit Universal 1.11.0.

- **3D in notes**: `![[file.xyz]]`, `.pdb`, `.cif` and `.mol2` show a 3D model; `![[file.mol|3d]]` does it for a drawing. Click a model to turn it.
- **3D shapes**: MMFF94 geometry, a search for the best shape, and export to `.xyz`, `.mol` and back.
- **Own GFN2-xTB**: better geometries, energies of shapes and free energies, calculated inside ChemEdit in the background. In vacuum, for elements up to radon. For a solvent, the separate program xtb can still be used on a computer.
- **New blocks and windows**: mass cuts, medicinal-chemistry properties and a table of analogues.
- **Search by SMARTS pattern and by similarity** in the vault.
- **ChemDraw files**: curves, arrowheads and labels look closer to ChemDraw.
- **Faster start**: the Ketcher drawing window is loaded only when it is needed.
- **Cleaner code**: about 300 findings of Obsidian's code check are fixed.

## 1.8.1

- **Faster page styles**: the frame around a drawing no longer needs a slow CSS rule (`:has`). Everything looks the same.
- **Look up by name**: PubChem renamed its SMILES field, so filling in a structure from a name could leave it empty. ChemEdit now reads the new and the old name.

## 1.8.0

- **Simple mode**: new users see only the everyday commands, menus, lab pages and settings. One switch in the settings, in the start window or in the command palette (*Simple mode on or off*) shows everything. If you already had ChemEdit settings, nothing changes for you.
- **Easier start**: a small window after the first installation (command *Start: what would you like to do?*), and a draw button at the top right of each note, because Obsidian now hides the left bar in new vaults. A drawing made without an open note gets a new note.
- **Drawings on the left**, in a frame as wide as the drawing. Setting *Position of drawings* puts them back in the middle.
- **Dark Ketcher**: with a dark Obsidian theme, the drawing window is dark too (setting *Dark drawing window*). Obsidian's own button colours no longer reach into Ketcher.
- **Readable colours**: bonds follow the text colour of the note, and a colour choice made for light pages is no longer used on dark ones.
- **Show the calculation**: a button under the experiment table lists every number with its formula and values. It calculates each result a second time and marks a difference. The final record has the list too.
- **What was sent online** (settings): every request, with time, service and text. The list stays on your device.
- **One switch for online lookup**: when it is off, all lookups are refused, in one place in the code (`universal/plugin/net.ts`). The build stops if other code goes online.
- **Open export**: one experiment or all as an `.eln` file (The ELN Consortium), with the note, files, structures (SDF), data and calculation.
- **Locked experiments show changes**: the lock keeps who locked it and when, and a mark says *Unchanged since then* or *Changed after it was locked*, also when another program changed the note.
- **Backups**: all experiments as one open `.eln` file, daily or weekly, checked after writing; the last five are kept. Off until you choose it in the settings. Command: *Back up all experiments now*.
- **More drawing styles**: Totally Synthetic, Wiley, Synthesis/Synlett (Thieme), Adv. Synth. Catal. and Helvetica Chimica Acta, besides ACS and RSC.
- **Styles follow the style sheets**: RSC, Wiley and Totally Synthetic now use the values of the real ChemDraw style sheets, also for SMILES drawings. ACS is unchanged.
- **Inline commands are back**: *Draw new inline molecule* and *Edit inline molecule under cursor* were missing since 1.4.5.
- **Embeds with a size**: `![[file.cdxml|400x300]]`.
- **Old notes keep working**: each build now checks that every command, code block, setting and file type of earlier versions is still there (`compat-check.mjs`).
- **Fixed**: changing the status in the lab workspace now locks the experiment like the button in the note.
- **Fixed, new vault**: *Create blank ELN experiment* failed with "no such file or directory" when the ELN folder did not exist. The button now does the same as *New experiment* in the lab.
- **Fixed**: a drawing inserted in the middle of a line starts its code block on a new line.
- **Fixed, missing bonds**: when the same molecule was drawn twice and one copy was hidden (for example in the other view of a note), bonds to O, N and other heteroatoms and arrowheads could disappear.
- **Fixed**: some lookups, such as *Copy IUPAC Name*, went online although *Online lookup* was off.
- **Fixed**: when a molecular weight could not be calculated, the structure was sent to a website or the mass was a rough estimate. ChemEdit's own engine calculates it now; a mass is never guessed.
- **Fixed, saving**: a change in a table, calculator or drawing finds its block by content, not by line number. If the note changed at the same time (typing above it, Sync, another pane), it still reaches the right block, or ChemEdit writes nothing and says so. Before, it could overwrite other lines.

## 1.7.1

- **Fixed, stereo**: SMILES keeps cis/trans on rings (for example *cis*-1,4-cyclohexanediol, tropine) and E/Z in large rings; before, it could be lost or drawn as the other form. Found by comparing 14,200 public molecules with RDKit.
- **Fixed, files**: Molfile and KET keep the hydrogen of unusual atoms such as NaH.

## 1.7.0

- **Languages**: buttons, menus, messages and settings in 中文 (Chinese), Español, 日本語 (Japanese) and हिन्दी (Hindi). ChemEdit follows the language of Obsidian; the setting *Language* overrides it. A text without a translation is shown in English.
- Notes, structures and data are never translated. Section headings, statuses and ready-made lab phrases that go into a note stay English, so a note looks the same for everybody.
- **Drawing window**: in Chinese it uses Ketcher's own official translation. In the other languages the inside of Ketcher stays English.
- **Final record**: Chinese and Japanese text now breaks into lines.
- **Fixed, Canvas**: a new structure appears in the middle of what you see, or in the nearest free place beside other cards. Before, it landed below and to the right, often outside the view.
- The translations: Corrections are welcome: each language is one file, see [the guide](universal/i18n/README.md).
- **Licence**: GPL-3.0 or later, instead of MIT. For users nothing changes. Versions up to 1.6.2 stay MIT.

## 1.6.0

Suggestions from [issue 6](https://github.com/ruzx/obsidian-chemedit/issues/6). The experiment table is now the same one as in ChemEdit Universal; notes do not change. It now also does what the 1.x table did (see below). The 1.x table is still there: *Settings → Lab workspace → Experiment table*.

![Adding reagents from the inventory, CAS lookup, units, several solvents and locking](docs/whats-new-1.6.gif)

- **Type to add a reagent**: click the last row of the table and type a name, CAS number or SMILES. Matches come from your Inventory, your Library, your library file and earlier experiments. Click one, or use the arrow keys and Enter; anything else is added as typed. Double-click a name to replace a row the same way.
- **Several solvents**: choose *Solvent* in that row and type `THF, 5 mL`. The total solvent volume and the concentration are calculated.
- **mg, g, kg**: click *m (auto)* in the table head to choose the unit. You can also type a unit (`2.5 g`, `250 µL`); a number alone means the unit the cell shows. Notes always store mg.
- **CAS numbers**: *From name or CAS* fills in the CAS number of a new compound or inventory item from PubChem, and *Find CAS number online* does it for an existing one. Check it against the bottle.
- **Finished experiments are locked**: setting an experiment to *Completed* locks its table and text. Analytical data and the conclusion stay open. *Unlock* asks for a reason and keeps it in the note. Experiments that were already Completed are not locked. Turn it off under *Settings → Lab workspace → Lock completed experiments*. This prevents mistakes; it is not a certified record.
- **Procedure that follows the table**: under the table is an experimental paragraph in ACS style, written from the table: names, amounts, equivalents, conditions and yield. *Edit text* to write what you did. Type `@` to put in a compound or condition; click a coloured value to show only its mass, mmol, equivalents or volume. When the table changes, or a compound is renamed there, the text follows. Values that are missing are shown as `[time]`, and compounds that the text does not mention are listed. *Copy* gives plain text, and the Supporting Information draft uses this text. In the note it is stored as readable text with names in braces: `To a solution of {benzaldehyde} in {THF} …`.
- **Photos that find their experiment**: *Lab photo* and *TLC photo* (Lab page, camera icon or command). Put a paper with the code, for example RS253, next to the flask or plate. The code is read on your device, you check it, and the picture goes to that experiment's folder. If RS253 has no note yet, the folder is made, and the pictures appear in the note when you create it. The letters come from *Default experiment prefix* in the settings. Clear print is read best; handwriting is sometimes misread, so check the code.
- **Files under the table**: files in the experiment's folder are listed under its table, also those you put there yourself, with *Add to note* for what the note does not show yet.
- **Paste from ChemDraw**: copy in ChemDraw and press `Ctrl/Cmd+V` in any note. A molecule becomes SMILES and a scheme CDXML; choose another format (CDXML, SMILES, Molfile, SVG, ask, off) in the settings. *Paste scheme* under an experiment table fills the table from the drawing. Desktop only.
- **One file as your inventory**: put a `.csv`, `.xlsx` or DataWarrior `.dwar` file in the Inventory folder, or use *Add a list…*. It is shown as one list, without a note for every bottle, and you can search it by **substructure**, text, CAS number, formula or mass. Its bottles are suggested in experiments. The file is only read.
- **DataWarrior files**: `.dwar` files open in a tab and embed with `![[file.dwar]]`.
- **Final record**: *Final record…* on a completed experiment makes one PDF with everything readable and the original note and files attached inside. Its SHA-256 checksum is written into the note; a trusted time stamp (RFC 3161) is optional and off. It is not a certified (GLP, 21 CFR Part 11) record.
- **Simple ELN**: a setting that shows only the scheme, the table, the products and the everyday buttons. *More…* shows the rest.
- **New commands**: search the inventory by structure, make or check a final record, lock or unlock an experiment, switch the simple ELN view.
- **Share link** also carries solvents, conditions and the procedure, and opens in a new [share page](https://ruzx.github.io/chemedit-guide/sharing/).
- **Each of these can be turned off** in the settings: reading the code, the file list, the procedure, the ChemDraw paste, inventory from list files and the final record.
- **From the 1.x table**: E-factor and PMI (reagents only), *Share link*, *Duplicate*, hazard symbols (⋯ menu, from PubChem), editing of the code, title, project and note name (pencil), of molar masses, product equivalents and isolated mmol, purity in the table, and the right-click menu on structures.
- **Libraries**: Ketcher 3.21, OpenChemLib 9.26.
- **Fixed**: a dark TLC spot was sometimes counted as several spots, which gave wrong Rf values.
- **Fixed**: a comma in a compound name (1,2-dichloroethane) was changed to a point when the name was edited in the shared table.

**For developers**: `node sync-check.mjs` lists code that ChemEdit and ChemEdit Universal should share but that differs; the guide is at the top of the file.

## 1.5.0

The improvements of the ChemEdit 1.13 app that make sense inside Obsidian. Existing notes, drawings and settings work as before.

- **ChemDraw .cdx files**: open them in a tab or embed them (`![[scheme.cdx]]`), with arrows, colours, captions and text sizes, also when saved by ChemDraw 22. The .cdx file is never changed: double-click makes an editable .cdxml copy.
- **ChemDraw look for .cdxml** (off by default): *Settings → Rendering → Show .cdxml files as ChemDraw drew them*.
- **Drawings in Word, PowerPoint and Excel**: the command *Open ChemDraw drawings from a Word, PowerPoint or Excel file* lists the ChemDraw drawings inside, new and old formats. The chosen ones are saved as .cdxml and embedded in your note. The Office file is only read.
- **Check**: a button in the drawing window finds too many bonds, forgotten wedges, unbalanced charges, unknown labels and mixed-up compound numbers; click a problem to see the atoms. The command *Check structures* does the same for a whole note.
- **Line up**: rows, columns, edges and equal gaps for the selected structures, arrows and texts, in the drawing window.
- **Unsaved drawings are kept**: if the window closes by accident or Obsidian crashes, use *Recover the last unsaved drawing*. The copy stays in Obsidian's own storage on your computer.
- **Units and uncertainty**: a ```` ```chem-units ```` block; type quantities line by line, units convert and errors propagate.
- **Attached spectra**: every spectrum of a JCAMP file, one tab each, and also `.spc`, NMReDATA and `.mnova` (from the original data inside it).
- **Problem reports** no longer contain file names, quoted text or structures in the error lines.
- **Fixed, files could be damaged**: editing a `.mol` or `.cdxml` file from a Canvas or in Excalidraw replaced it with an SVG picture (also in 1.4.5 and earlier). It now keeps its own format. If Ketcher cannot write a file's format, the file stays as it is and the drawing goes into a new file next to it.
- **Online lookup** (*Settings → General & file paths*): turn it off and ChemEdit no longer sends structures or names to PubChem, NCI or OPSIN by itself, for example in *Properties* on a Canvas. It is on, as before, until you change it.
- **Fixed**: in `smiles` blocks, `#` in nitriles and alkynes (`CC#N`) was read as the start of a name, so the structure was cut off. `SMILES # name` still works. Labels such as Cl, MeO or PhthN in ChemDraw files now count in formula and mass. Editing a `.ket`, `.rxn` or `.sdf` file in its own tab, or an `.inchi`, `.smarts`, `.fasta`, `.helm` or similar file anywhere, no longer writes MOL data into it.

To go back, install [1.4.5](https://github.com/ruzx/obsidian-chemedit/releases/tag/1.4.5): 1.5.0 changes nothing in your notes, and the older version ignores what it does not know.

## 1.4.5 (sync features from universal version)



![ChemEdit demo: ELN note, dashboard search, Ketcher substructure search, synthesis plan, NMR prediction](docs/chemedit-demo.gif)


![ChemEdit 1.45 demo](docs/chemedit-1.6-demo.gif)

| | |
|---|---|
| ![Lab overview](docs/screenshots/lab-overview.png)<br>Lab overview: KPIs and recent experiments | ![What ChemEdit can do](docs/screenshots/feature-overview.png)<br>"What ChemEdit can do" feature overview |
| ![Find in vault](docs/screenshots/find-in-vault.png)<br>Find in vault: substructure search on the Overview | ![Status board](docs/screenshots/status-board.png)<br>Status board: drag experiments between columns |
| ![Synthesis plan](docs/screenshots/synthesis-plan.png)<br>Synthesis plan mind map linked to the notes | ![ACS structures](docs/screenshots/acs-structures.png)<br>ELN note with scheme at ChemDraw ACS size |
| ![Report a problem](docs/screenshots/report-problem.png)<br>Report a problem or suggestion | |

- **Same lab as ChemEdit Universal**: the separate dashboards (ELN, inventory, orders, equipment, protocols, library, gallery, characterisation) are replaced by one *ChemEdit Lab* workspace with a sidebar: Overview · Experiments · Synthesis map · Compounds · Analytics · Gallery · Inventory · Orders · Equipment · Protocols · Calculators. Your existing notes and folders are read as before; the old commands and ribbon icon open the matching lab page.
- **Same synthesis plans and maps as Universal**: ```` ```synthesis-plan ```` mind maps with cleaner connectors, text-note nodes, renamable structures (`SMILES|Name`), conditions on arrows (`-[NiBr₂·glyme, Mn]->`), groups, skins and SVG/PNG/CDXML export. Existing blocks keep working. Structures you add or edit there open in Ketcher.
- **ChemDraw ACS 1996 sizing**: structures are drawn at a fixed scale (24 px per bond, 15 px atom labels, 1 px lines) instead of being stretched to the note width, so small molecules stay small and every renderer (SMILES, Molfile, CDXML, KET, ELN schemes) matches. The width/height settings now act as a size multiplier.
- **Status board**: drag experiment cards between Planned / Running / Work-up / Purification / Completed (or click a status) in the lab, or embed it with an ```` ```eln-board ```` block; the note's status is updated for you.
- **Find in vault (Overview)**: paste a SMILES or draw a fragment on the Overview page to list every note that contains it (experiments, compounds, structure blocks, structure files).
- **"What ChemEdit can do"**: a feature overview on the Overview page; click a tile to open the feature or insert an example.
- **Report a problem**: a button in the lab sidebar opens a short form (bug or suggestion) that prepares a GitHub issue with system info, or copies the text.
- **Attachments & inbox, photo to experiment, SI draft**: now also in the Ketcher version, as in Universal.
- Faster ELN notes (OpenChemLib resources are registered once, no more 5 s "Calculating…"), better NMR shifts for 8-aminoquinoline amides.

## 1.4.5

- **Offline NMR prediction**: a new ```` ```chem-nmr ```` block predicts ¹H and ¹³C NMR without any web service.
  - **Accuracy**: shifts come from additive increments (Pretsch, Grant–Paul, Pascual–Meier–Simon). Expect roughly ±0.2 ppm for ¹H and ±3–5 ppm for ¹³C.
  - **Spectrum**: first-order multiplets at 300–600 MHz, with the solvent peak marked. Drag across the spectrum to zoom and double-click to reset.
  - **Highlighting**: hovering a peak, a table row or an atom highlights the matching items in the other two. The **#** button shows atom numbers.
  - **Text for the SI**: an ACS-style line, e.g. “¹H NMR (400 MHz, CDCl₃) δ 4.12 (q, J = 7.1 Hz, 2H) …”, with **Copy** and **Insert below**. The ⋯ menu adds a CSV peak list, a PNG copy and an SVG file.
  - **Options**: `smiles:` (or `mol: |` with an indented molfile), `nucleus: 1H | 13C | both`, `mhz:`, `solvent:` (CDCl3, DMSO-d6, CD3OD, C6D6, acetone-d6, CD3CN, D2O), `range: 0-9` and `name:`. The MHz and solvent pickers save their choice back into the block.
  - **Ways to add it**:
    - The **Insert NMR prediction** command uses the selected SMILES, or opens Ketcher so you can draw one.
    - Right-clicking a structure offers **Copy predicted NMR (offline)**.
    - Other plugins can call `api.data.predictNmr(smiles)`.
  - **Input handling**: for reaction SMILES the product side is predicted. For salts or mixtures the largest fragment is used.
- **Offline 3D viewer**: right-click a structure and choose **View in 3D (offline)**, or use the command **View selected SMILES in 3D**. Real 3D coordinates are generated with OpenChemLib's conformer generator and cleaned up with MMFF94s+, so SMILES such as cholesterol no longer stay planar.
  - Drag to rotate, scroll to zoom. Hydrogens, element labels and auto-rotate can be toggled.
  - **Copy 3D molfile**, **Save as .sdf** (next to the current note) and **Copy PNG**.
  - Large molecules take a few seconds; a status line is shown while the conformer is generated.
- **High-resolution images**: right-click a structure and choose **Copy image as PNG** (2×, 4×, 6× or 8×; set under *Settings → Rendering → PNG export resolution*, default 4× ≈ 300 dpi) or **Copy image as SVG**. Both are black on white, ready for documents and slides.
- **Dark mode / PDF**: MOL, CDXML, RXN and other Ketcher-rendered previews are theme-aware. Black bonds and labels follow the text colour, and the white page background is removed, so they read on dark themes and print black in PDF exports. Heteroatom colours are kept.
- **Save as SDF / RDF / CML** now uses Ketcher's real writers. Previously these files contained MOL data.
- The **Recognize (image → structure)** button is hidden. It needs Ketcher's online Imago service, which the offline build does not include, so it did nothing.

## 1.4.4

- **SmilesDrawer 2.4**: SMILES and reaction SMILES now render with smiles-drawer 2.4.x (TypeScript/ESM rewrite). Reaction previews were broken with the 2.x reaction drawer and are fixed. Invalid SMILES now show an error card instead of an empty box.
- **Bug fixes**: the ACS/RSC/Wiley drawing style is now applied to headless previews. A missing import crashed yield editing in `matrix-eln`. Inline ELN edits could overwrite a whole reactant list, and pressing Escape still saved the value. Status badges in `chem-db` tables were empty. The ▲/▼ buttons in the Navigator layout editor were always disabled. Toggling ribbon settings added duplicate "Draw" icons. Exporting to CDXML could fail before Ketcher had started.
- **Obsidian review compliance**: no `innerHTML`/`outerHTML` (SVG is parsed with `DOMParser`, HTML goes through `sanitizeHTMLToDom`), no `element.style.x = …` (it uses `setCssStyles` or CSS classes), no runtime `<style>` injection, no `confirm()`, settings headings use `setHeading()`, command names no longer repeat the plugin name, `moment` is imported from `obsidian`, the Vault API is used instead of `vault.adapter`, and timers use `window.*`. `minAppVersion` is now 1.7.2, because `revealLeaf` is awaited.


## 1.3.5-1.3.7

- Fixed MW (changed engine) auto-calculation bugs for complex stereobonds conjugated to aromatic rings (e.g., `/` or `\` next to ring closures `C=1`) (thanks @Snipinium!).
- Fixed a YAML parsing error caused by backslashes in SMILES strings (e.g., geometric isomers). (thanks @ignorgchem!).
- Fixed MW auto-calculation bugs for atoms like P and S (thanks @Snipinium!).
- Added **inline editing** to ELN tables: double-click Eq, Mass, Temp, or Solvent to edit.
- Added basic support for **drawing full reactions** in the ELN editor (it will try to parse reactants and products from the arrow).
- Added `chem-db` code blocks for better tracking inventories and libraries.

***

## 1.3.3 - 1.3.4

* **Compound Library** — Search, insert, and save compounds from built-in or custom Markdown libraries.
* **Chemistry Context Menu** — Right-click structures to copy SMILES/MOL, retrieve chemical properties, and open PubChem, ChemSpider, MolPort, or NMRium.
<img width="608" height="358" alt="image" src="https://github.com/user-attachments/assets/1ffca57a-5e24-41dd-94f9-472665688e91" />


1.3.2

- **Interactive ELN Editor:** Added a floating action bar to ELN blocks. You can now visually edit Reactants, Products, Equivalents, and Procedures via a clean UI without touching Markdown YAML!
- **🧪 Auto-Name Structures:** Added a smart "Auto-Name" button inside the ELN editor that automatically fetches IUPAC/Common names for your drawn structures via PubChem/CACTUS.
- **📸 Fume Hood Utilities (Media Ribbon):** Take Lab Photos or upload TLC plates directly into your notes. 
- **Stoichiometry Engine:** Reagents are now fully synced. Set a **⭐ Limiting Reagent**, change its mass, and watch every other chemical scale automatically. 
- **Concentration Support:** Define reagents by `Purity (%)` or `Molarity (M)`. Volumes (mL) and active masses are calculated instantly.

**⚡ Custom Macros & Media**
- **Smart Attachment Sync:** Added a custom **Flask** ribbon icon (optional in settings). Creating a new experiment saves it in your default ELN directory. Click `Photo` or `TLC` inside the experiment, and the image is auto-prefixed with your experiment code (e.g. `EXP-005_TLC_1204.png`) and smart-pasted directly into the *Analytical Data* section.
- **Clone Experiment:** Instantly duplicate a reaction to a new file. It clones the scheme but wipes the yields so you can run it again.
- **Macros Menu:** Instantly drop timestamps or boilerplate text (like aqueous workups and column chromatography procedures) into your markdown via the ⚡ Macros button.

**🖼️ Dynamic Galleries & Embeds**
- **Gallery Grids:** Type ````chem-gallery path: Folder/```` or ````eln-gallery path: Folder/```` to render beautiful, searchable grids of your structures and past experiments. 
<img width="855" height="431" alt="Image" src="https://github.com/user-attachments/assets/539ccf54-1978-47c1-9318-6bf4974eb03e" />

## 1.3.2

### ChemEdit now supports viewing and editing biological sequences via Ketcher's macromolecule mode.
-   **Explanation:** Native codeblock and file support for DNA, RNA, and Peptides.
-   **Examples:** You can now use ````fasta````, ````helm````, ````idt````, ````sequence````, and ````biln```` codeblocks. 
*(Note: Ketcher's biological parser is still in active upstream development, so highly complex sequences may fall back to default structural representations).*
### Ketcher SVGs support
SVGs that act as standard images but contain editable chemical data.
-   **Example:** `![[aspirin.svg]]` renders anywhere in your vault and can be open in other programs as normal svg. Right-click the file in Obsidian to see the new **"Edit SVG in Ketcher"** option.
<img width="667" height="573" alt="image" src="https://github.com/user-attachments/assets/a6df57a9-b372-488b-a08b-c502560a25ef" />
<img width="404" height="802" alt="image" src="https://github.com/user-attachments/assets/72716785-75ac-4172-9b36-5048e2b93a53" />
<img width="493" height="680" alt="image" src="https://github.com/user-attachments/assets/f66f5b70-d103-41ed-8a6c-75c50b7a4bc2" />
