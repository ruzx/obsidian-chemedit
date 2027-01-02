# ChemEdit

**Bring chemistry to Obsidian: draw with the full Ketcher editor, open ChemDraw files, and keep your lab notebook next to your notes.**

[**Guide**](https://ruzx.github.io/chemedit-guide/ketcher/) · [Install](#install) · [Features](#features) · [Privacy](#privacy) · [Limits](#known-limitations) · [What is new](CHANGELOG.md) · [Questions](https://github.com/ruzx/obsidian-chemedit/issues)

**Not sure which one? Take [ChemEdit Universal](https://github.com/ruzx/ChemEdit-Universal).** It is the simplest and fastest version and also works on phones. This version has the full Ketcher editor, also for biological sequences. It is for computers only and larger (about 44 MB).

**Your data stays with you.** ChemEdit collects no data: no account, no telemetry. It works offline, and your notes and structures stay in your vault. Only looking up a structure, name, CAS number or hazard symbol goes online, and [you can turn that off](#privacy).

[中文](https://ruzx.github.io/chemedit-guide/zh/) · [Español](https://ruzx.github.io/chemedit-guide/es/) · [日本語](https://ruzx.github.io/chemedit-guide/ja/) · [हिन्दी](https://ruzx.github.io/chemedit-guide/hi/)

<img width="800" alt="Drawing a structure in ChemEdit" src="https://github.com/user-attachments/assets/9d282240-cb11-434c-a60f-466b912d9b04" />

## What it does

- **Draw** molecules, reactions and biological sequences in the Ketcher editor.
- **Write experiments.** The reagent table calculates masses, equivalents and yields.
- **Find structures.** Draw a fragment and search your notes, compounds and inventory.
- **Open ChemDraw files**, or paste from ChemDraw with `Ctrl/Cmd+V`.
- **Keep your data.** Everything is in plain Markdown notes in your own vault.

You need only a part of it? Most features can be turned off in the settings.

## Install

1. In Obsidian on a computer, open *Settings → Community plugins → Browse*.
2. Search for **ChemEdit**, then press *Install* and *Enable*.
3. A start window opens: draw a structure, start an experiment or open the lab. Later, draw with the hexagon at the top right of a note.

No plugin icons on the left? Obsidian hides this bar in new vaults: turn on *Settings → Interface → Show ribbon*.

ChemEdit starts in *simple mode* with only the everyday commands and settings. Turn it off at the top of the settings to see everything.

Double-click a structure in a note to edit it. The [guide](https://ruzx.github.io/chemedit-guide/ketcher/) shows the rest step by step.

## Other versions

- [**ChemEdit Universal**](https://github.com/ruzx/ChemEdit-Universal): the simplest and fastest version, for computers and phones. Use one of the two plugins, not both at once.
- [**Web app**](https://ruzx.github.io/chemedit/): try it in the browser, without Obsidian.
- [**Desktop app**](https://github.com/ruzx/chemedit/releases): opens structure files with a double-click.

---

# More details

[Features](#features) · [Open and transparent](#open-and-transparent) · [Privacy](#privacy) · [Known limitations](#known-limitations) · [File formats](#file-formats-and-trademarks) · [For developers](#for-developers) · [Citing](#citing) · [Thanks](#thanks) · [Related plugins](#related-plugins) · [License](#license)

## Features

<img width="800" alt="The lab notebook in action" src="https://github.com/user-attachments/assets/5a4a6d77-9652-4501-8ce9-5ff0cb226953" />

### Drawing

- `smiles`, `mol` and other blocks. The drawings follow light and dark mode.
- Styles: ACS, RSC, Wiley, Thieme (Synthesis, Synlett), Adv. Synth. Catal., Helvetica and *Totally Synthetic*.
- Structures inside a sentence: `$smiles=CCO`, or the command *Draw new inline molecule*.
- Files in a note, also with a size: `![[file.cdxml|400x300]]`.
- A chemistry toolbar in Canvas and Excalidraw, and 3D cards on the Canvas ([short guide](docs/canvas-3d.md)).
- 3D in notes: `![[file.xyz]]`, or any structure file as `![[file.mol|3d]]`. Shapes are optimized with MMFF94 or with the built-in GFN2-xTB (in vacuum), without other programs and without internet.
- Edits `.mol`, `.rxn`, `.cdxml`, `.ket` and `.sdf`. Reads ChemDraw `.cdx`, DataWarrior `.dwar` and ChemDraw drawings inside Word, PowerPoint and Excel files. Sequences (FASTA, HELM and others) open in Ketcher's macromolecule mode.

### 3D

![Penicillin G as a drawing and as a 3D model](docs/screenshots/3d-flat-and-3d.png)

- Turn any structure in a note, or show it on the [Canvas](docs/canvas-3d.md) beside the drawing.
- Ball and stick, sticks, wire or space filling, in light and dark mode.
- The shape is calculated on your device with MMFF94, without internet and without another program.

![Caffeine, penicillin G and cholesterol in three 3D styles](docs/screenshots/3d-looks.png)

![Artemisinin, cubane and caffeine in dark mode](docs/screenshots/3d-dark.png)

### Lab notebook

- Reagents are suggested from your inventory and earlier experiments.
- A procedure in ACS style follows the table.
- Write the code, for example RS253, on a paper next to the flask or TLC plate: the photo goes to that experiment.
- Finished experiments are locked. A mark shows if a locked table was changed later.
- Automatic backups of all notes with a reagent table (turn them on in the settings).
- Final record: one PDF with the original files, a SHA-256 checksum and an optional time stamp.
- Spectra, attachments and a Supporting Information draft.

### Lab and planning

- Inventory from one `.csv`, `.xlsx` or `.dwar` file, searched by substructure, text, CAS number, formula or mass.
- Status board, synthesis plans and maps, calculators, units with uncertainty and offline NMR prediction.
- Your own calculators, and an optimiser that suggests the next experiments ([guide](docs/optimise.md)).

![Lab overview](docs/screenshots/lab-overview.png)

![Synthesis plan](docs/screenshots/synthesis-plan.png)

### Languages

English, 中文, Español, 日本語 and हिन्दी. ChemEdit follows the language of Obsidian; notes and data are never translated. The Ketcher drawing window itself is in English or Chinese; [ChemEdit Universal](https://github.com/ruzx/ChemEdit-Universal) is translated completely. [Add or correct a language](universal/i18n/README.md).

### Since when

- August 2026: Ketcher editor and lab notebook.
- September 2026: inventory and structure search.
- October 2026: synthesis plans, Canvas and Excalidraw toolbar.
- December 2026: ChemDraw `.cdx` files and paste, NMR prediction, 3D viewer, procedure from the table, photos that file themselves, inventory from one file, lock and final record, five languages, calculation list and open export.

## Open and transparent

- **Every number can be checked.** *Show the calculation* lists the formula and the values behind each mass, amount and yield. The final record has the same list.
- **You see what leaves your device.** *What was sent online* in the settings lists every request that ChemEdit's own code made: when, to which service and which text. Online lookup has one switch, and [one file](universal/plugin/net.ts) does all of it; the build stops if other code of ChemEdit goes online.
- **Your work is not locked in.** Notes are plain Markdown. *Open export* packs one experiment or all of them, with files, structures and data, into an `.eln` file, the open format of [The ELN Consortium](https://github.com/TheELNConsortium/TheELNFileFormat). It is a ZIP file that you can also open without ChemEdit.
- **Tests you can repeat.** The [test scripts and results](https://github.com/ruzx/ChemEdit-Universal/tree/HEAD/tools/validation) of the shared engine are public, including the cases that still fail.

## Privacy

ChemEdit collects no data and has no telemetry. Drawing, calculations, the lab notebook and searching your vault work offline.

**To turn off online search:** open *Settings → ChemEdit* and switch off *Online lookup*. ChemEdit then refuses every such request. It is on when you install ChemEdit, so a reagent name or CAS number that you type into an experiment can be looked up online.

- **Network**: with *Online lookup* on (*Settings → General & file paths*), names and structures you look up go to PubChem, NCI/CACTUS or OPSIN, for example for names, CAS numbers, hazard symbols and *Properties*. Masses are always calculated on your device. *What was sent online* in the settings lists the requests of ChemEdit's own code; the Ketcher library is not covered by this list. Links in the right-click menu open a website with the structure only when you click them. A time stamp for a final record is off; when on, only the checksum of the PDF is sent.
- **Share link** puts the experiment inside the link, after the `#`. Browsers do not send that part to a server, but anyone who has the link can read it.
- **Files**: ChemEdit lists the files in your vault to find structures, experiments and inventory. Notes change only through your own actions.
- **Clipboard**: read when you paste, written when you press a copy button.
- **Photos**: the experiment code is read on your device; no picture is sent anywhere.

## Known limitations

- Ketcher does not support every ChemDraw object, so check complex `.cdxml` files after editing.
- Predicted NMR shifts are estimates: about ±0.2 ppm for ¹H and ±3–5 ppm for ¹³C.
- Codes in handwriting are sometimes misread; you always check the code before the photo is filed.
- The experiment lock and its mark show changes and prevent mistakes. They are not access control, and the final record is not a certified (GLP, 21 CFR Part 11) record.

## File formats and trademarks

- ChemDraw (`.cdx`, `.cdxml`) and Mnova (`.mnova`) files belong to commercial programs. No complete, up-to-date public description of them is available, so ChemEdit relies on older public documents and on tests with real files.
- **Correct reading, editing or saving of these files is not guaranteed.** Parts may be missing, moved or wrong, and a new version of those programs may change the format. Keep the original file, and check the result before you use it in a report, a paper or the lab.
- ChemEdit is an independent project. It is not made, approved or supported by the makers of ChemDraw or Mnova. Product names and trademarks belong to their owners and are used here only to say which files can be opened.
- ChemEdit is free and comes without any warranty; see the [licence](LICENSE).

## For developers

```bash
npm ci          # exactly the versions in package-lock.json
npm run build   # → main.js, styles.css
```

- **By hand**: put `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/ruzx/obsidian-chemedit/releases/latest) into `<vault>/.obsidian/plugins/chemedit/`.
- **Old notes keep working**: each build checks that all commands, code blocks, settings and file types of earlier versions are still there (`compat-check.mjs`).
- **Release**: set the same version in `manifest.json`, `package.json`, `versions.json` and `CITATION.cff`, then push a tag with that version and no "v", for example `1.8.0`. GitHub Actions makes a **draft** release; publish it when it looks right.
- `node sync-check.mjs` lists code that should be the same in ChemEdit and ChemEdit Universal but differs.

## Citing

If ChemEdit helps your work, please cite it: see [CITATION.cff](CITATION.cff) or "Cite this repository" on GitHub.

## Thanks

A massive thank you to the creators of the [Chem](https://github.com/Acylation/obsidian-chem) and [Ketcher](https://github.com/yuleicul/obsidian-ketcher) Obsidian plugins. Their fantastic work provided the initial inspiration to build this tool. ChemEdit was ultimately born out of a desire to create a dedicated Electronic Lab Notebook (ELN) experience in Obsidian—one that offers seamless, visual molecule editing and native, dynamic interactive support for SMILES, ChemDraw (`.cdxml`) and Mol (`.mol`) files.

- **Alexei195** for the detailed suggestions in [issue 6](https://github.com/ruzx/obsidian-chemedit/issues/6). They shaped the experiment table, the inventory and the `.dwar` support.
- The reader for DataWarrior structure codes follows [OpenChemLib](https://github.com/Actelion/openchemlib) (BSD-3-Clause; notice in `universal/chem/idcode.ts`).
- [Ketcher](https://github.com/epam/ketcher) by EPAM Systems, including its Chinese texts (Apache-2.0)
- [SmilesDrawer](https://github.com/reymond-group/smilesDrawer) by the Reymond Group

## Related plugins

- [Chem](https://github.com/Acylation/obsidian-chem): SMILES structures with SmilesDrawer and RDKit.js.
- [Ketcher](https://github.com/yuleicul/obsidian-ketcher): the Ketcher editor inside Obsidian.
- [Chemical Structure Renderer](https://github.com/xaya1001/obsidian-chemical-structure-renderer): SMILES structures with the Ketcher and Indigo service.
- [LaTeX Suite](https://github.com/artisticat1/obsidian-latex-suite): chemical equations with `mhchem` and `chemfig`.
- [TikZJax](https://github.com/artisticat1/obsidian-tikzjax): TikZ and `chemfig` figures.
- [Excalidraw](https://github.com/zsviczian/obsidian-excalidraw-plugin): mechanisms and schemes by hand.

## License

© 2026 Ruzal Sitdikov. ChemEdit is free software under the [GNU General Public License](LICENSE), version 3 or later, from version 1.7.0. You may use, change and share it. If you publish something based on this code, publish its source under the same licence and keep the copyright notice. The libraries inside keep their own licences; Ketcher is Apache-2.0. Versions up to 1.6.2 stay under the MIT licence.

The licence covers the program, not your work: your notes, drawings and data are yours.

AI coding tools: please read the [note for AI tools](AGENTS.md).
