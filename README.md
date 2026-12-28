# ChemEdit

**Bring chemistry to Obsidian.** 

ChemEdit is a fully-integrated chemical structure editor and viewer. Powered by **Ketcher** and **SmilesDrawer**, it allows you to natively draw reactions, edit `.mol` files, preview ChemDraw (`.cdxml`) files directly inside your vault, and keep simple electronic lab notebooks (ELNs).


### Quick Demo


<img width="800" alt="chemedit demo new" src="https://github.com/user-attachments/assets/9d282240-cb11-434c-a60f-466b912d9b04" />


#### ELN Quick Demo


<img width="800" alt="ELNquckdemo-ezgif com-optimize" src="https://github.com/user-attachments/assets/5a4a6d77-9652-4501-8ce9-5ff0cb226953" />


### What's new in 1.5.0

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

### What's new in 1.4.5 (sync features from universal version)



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

### What's new in 1.4.5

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

### What's new in 1.4.4

- **SmilesDrawer 2.4**: SMILES and reaction SMILES now render with smiles-drawer 2.4.x (TypeScript/ESM rewrite). Reaction previews were broken with the 2.x reaction drawer and are fixed. Invalid SMILES now show an error card instead of an empty box.
- **Bug fixes**: the ACS/RSC/Wiley drawing style is now applied to headless previews. A missing import crashed yield editing in `matrix-eln`. Inline ELN edits could overwrite a whole reactant list, and pressing Escape still saved the value. Status badges in `chem-db` tables were empty. The ▲/▼ buttons in the Navigator layout editor were always disabled. Toggling ribbon settings added duplicate "Draw" icons. Exporting to CDXML could fail before Ketcher had started.
- **Obsidian review compliance**: no `innerHTML`/`outerHTML` (SVG is parsed with `DOMParser`, HTML goes through `sanitizeHTMLToDom`), no `element.style.x = …` (it uses `setCssStyles` or CSS classes), no runtime `<style>` injection, no `confirm()`, settings headings use `setHeading()`, command names no longer repeat the plugin name, `moment` is imported from `obsidian`, the Vault API is used instead of `vault.adapter`, and timers use `window.*`. `minAppVersion` is now 1.7.2, because `revealLeaf` is awaited.


📝 Release Notes

### 🚀 What's New in ChemEdit 1.3.5-1.3.7

- Fixed MW (changed engine) auto-calculation bugs for complex stereobonds conjugated to aromatic rings (e.g., `/` or `\` next to ring closures `C=1`) (thanks @Snipinium!).
- Fixed a YAML parsing error caused by backslashes in SMILES strings (e.g., geometric isomers). (thanks @ignorgchem!).
- Fixed MW auto-calculation bugs for atoms like P and S (thanks @Snipinium!).
- Added **inline editing** to ELN tables: double-click Eq, Mass, Temp, or Solvent to edit.
- Added basic support for **drawing full reactions** in the ELN editor (it will try to parse reactants and products from the arrow).
- Added `chem-db` code blocks for better tracking inventories and libraries.

***

### 📖 How to use ChemDB blocks
Insert these anywhere to generate interactive databases:

**Compound Library (Table):**
<pre><code>```chem-db
type: library
folder: Library
```</code></pre>

**Compound Library (Grid):**
<pre><code>```chem-db
type: library
path: Library
layout: grid
```</code></pre>

**ELN Database:**
<pre><code>```chem-db
type: eln
folder: _mobile_obsidian/ELN
```</code></pre>

**Chemical Inventory:**
<pre><code>```chem-db
type: inventory
folder: _mobile_obsidian/Chemical_Inventory
```</code></pre>

ELN editable field (double click) demo:


<img width="400" alt="Recording2026-09-16083540-ezgif com-optimize" src="https://github.com/user-attachments/assets/cba8c9a6-3956-4deb-bf67-e64403bf57c5" />


chem-db for ELN Database demo substructure search example:

<img width="400" alt="20260916_084657_21-ezgif com-optimize" src="https://github.com/user-attachments/assets/3b86f026-e3cc-4336-ac9e-111bdcf8606a" />


### 🚀 What's New in ChemEdit 1.3.3 - 1.3.4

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

## 🚀 What's New in ChemEdit 1.3.2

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


## ✨ Features

- **Native File Support:** Render and edit `.mol`, `.cdxml`, `.rxn`, and more directly via standard Obsidian embeds (`![[file.mol]]`).
- **Double-Click to Edit:** Click any rendered molecule to open the visual drawing interface.
- **Auto-Save:** Hit "Save" in the editor to instantly overwrite the file on your hard drive and update the preview.
- **Inline Molecules:** Render small molecules directly inside sentences using `$smiles=C1=CC=CC=C1`.
- **Smart Paste:** Paste SMILES or MOL text directly into the editor and let ChemEdit format it for you.
- **Smart Themes:** Structures automatically adapt to your Obsidian Light/Dark mode.
- **Reactions:** Full support for drawing and rendering complex chemical reactions.

---

## 🚀 How to Use

### 1. Native File Embeds (The Easy Way)
Drop a chemistry file into your vault and embed it in your note using Obsidian's standard syntax. ChemEdit will automatically replace the generic file box with a rendered image!

```markdown
![[caffeine.cdxml]]
![[aspirin.mol]]
![[reaction.rxn]]
```
**Double-click the image** to open Ketcher, edit the molecule, and save!

> ⚠️ **Disclaimer on `.cdxml` files:** ChemEdit uses Ketcher's open-source conversion engine. While most standard structures and reactions work perfectly, highly complex formatting or proprietary ChemDraw-specific objects may not be 100% supported.

### 2. SMILES Blocks
Write SMILES strings directly in your markdown using code blocks:

````markdown
```smiles
CC(=O)OC1=CC=CC=C1C(=O)O
```
````
*Double-click the structure to edit it visually. Saving will automatically update the text in your code block.*

### 3. Inline Molecules
You can render molecules directly inside a sentence. Perfect for chemical tables!
```markdown
The structure of Benzene is $smiles=C1=CC=CC=C1 and it is a liquid at room temp.
```

### 4. Draw from Scratch
Click the **Hexagon (cyclohexane) Icon** in your left-hand ribbon (or use the Command Palette: *Draw new SMILES molecule*) to open a blank canvas. Draw your structure, select your desired format, hit **Save**, and it will be inserted exactly where you are typing.

---

## 🧪 Electronic Lab Notebook (ELN)

ChemEdit includes an automatic stoichiometry calculator and experimental logbook generator. Using a simple YAML code block, you can define your reaction, and ChemEdit will:

- **Calculate stoichiometry** (moles, mass, volume).
- **Calculate theoretical yield** and percentage yield.

### ELN Usage

<video src="https://github.com/user-attachments/assets/f1ee4820-636d-44d1-846e-a286597670df" controls width="800"></video>

Create an `eln` code block and define your experiment:

````markdown
```eln
Code: RSA-007
title: Aspirin Synthesis
author: rsa
creation_date: Dec 16, 2018

duration: 20 min
solvent: none
temperature: 80 °C

reactants:
- name: Salicylic acid
  smiles: O=C(C1C(O)=CC=CC=1)O
  eq: 1
  mass: 1381

- name: Acetic anhydride
  smiles: CC(=O)OC(=O)C
  eq: 1.5
  density: 1.08

- name: Sulfuric acid (catalytic)
  smiles: OS(=O)(=O)O
  eq: 0.05
  density: 1.84

products:
- name: Aspirin
  smiles: CC(=O)OC1=CC=CC=C1C(=O)O
  eq: 1
  mass_isolated: 1600

procedure: |  
  Salicylic acid was mixed with acetic anhydride, followed by the addition of catalytic sulfuric acid. The reaction mixture was heated at 80 °C for 20 min, then cooled and poured into ice-water. The precipitated aspirin was collected by filtration, washed with cold water, and dried.
```
````


## 📥 Installation

**From Obsidian Community Plugins (Recommended)**

1. Open **Settings → Community plugins**.
2. Click **Browse** and search for **ChemEdit**.
3. Click **Install** and then **Enable**.

**Manual Installation**

1. Download `main.js`, `manifest.json` and `styles.css` from the [Releases page](https://github.com/ruzx/obsidian-chemedit/releases).
2. Place them in your vault at `.obsidian/plugins/chemedit/`.
3. Reload plugins and enable ChemEdit.

## 🐛 Feedback & Bugs

Found a bug or have a feature request? Please [open an issue on GitHub](https://github.com/ruzx/obsidian-chemedit/issues). 

## 🏆 Acknowledgements

A massive thank you to the creators of the [Chem](https://github.com/Acylation/obsidian-chem) and [Ketcher](https://github.com/yuleicul/obsidian-ketcher) Obsidian plugins. Their fantastic work provided the initial inspiration to build this tool. ChemEdit was ultimately born out of a desire to create a dedicated Electronic Lab Notebook (ELN) experience in Obsidian—one that offers seamless, visual molecule editing and native, dynamic interactive support for SMILES, ChemDraw (`.cdxml`) and Mol (`.mol`) files.


- [Ketcher](https://github.com/epam/ketcher) by EPAM Systems
- [SmilesDrawer](https://github.com/reymond-group/smilesDrawer) by the Reymond Group

## 🔬 Related Chemistry Plugins

ChemEdit focuses on **interactive molecular drawing, editing, and visualization**. Depending on your workflow, you may also find these Obsidian plugins useful:

| Plugin                                                                                          | Description                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Chem](https://github.com/Acylation/obsidian-chem)                                              | Render **SMILES** structures locally using SmilesDrawer and RDKit.js. Great for fast inline visualization without requiring an external service. |
| [Ketcher](https://github.com/yuleicul/obsidian-ketcher)                                         | Embed the Ketcher molecule editor directly inside Obsidian to draw and edit molecules and reactions.                                             |
| [Chemical Structure Renderer](https://github.com/xaya1001/obsidian-chemical-structure-renderer) | Render **SMILES** structures using the Ketcher + Indigo rendering service. Supports SVG/PNG output and custom rendering servers.                 |
| [LaTeX Suite](https://github.com/artisticat1/obsidian-latex-suite)                              | Makes writing chemistry equations easier with LaTeX packages such as `mhchem` and `chemfig`.                                                     |
| [TikZJax](https://github.com/artisticat1/obsidian-tikzjax)                                      | Render TikZ diagrams directly inside Obsidian, including figures created with `chemfig`.                                                         |
| [Excalidraw](https://github.com/zsviczian/obsidian-excalidraw-plugin)                           | Draw reaction mechanisms, synthesis schemes, and lecture notes by hand.                                                                          |

### Why ChemEdit?

ChemEdit combines features that would otherwise require several plugins:

- Interactive **Ketcher** editor.
- Native editing of **SMILES**, **MOL**, and **CDXML** files.
- Double-click editing directly from rendered structures.
- Automatic synchronization with files in your vault.
- Online and fully offline modes.
- Experimental Electronic Lab Notebook (ELN) with stoichiometry calculations.

---
