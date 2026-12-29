# ChemEdit

**Bring chemistry to Obsidian: draw with the full Ketcher editor, open ChemDraw files, and keep your lab notebook next to your notes.**

[**中文**](https://ruzx.github.io/chemedit-guide/zh/)：在 Obsidian 中绘制化学结构和反应，并管理电子实验记录本。 · [**Español**](https://ruzx.github.io/chemedit-guide/es/): dibuja estructuras y reacciones químicas y lleva tu cuaderno de laboratorio en Obsidian. · [**日本語**](https://ruzx.github.io/chemedit-guide/ja/)：Obsidian で化学構造式や反応式を描き、電子実験ノートを管理。 · [**हिन्दी**](https://ruzx.github.io/chemedit-guide/hi/): Obsidian में रासायनिक संरचनाएँ और अभिक्रियाएँ बनाएँ और प्रयोगशाला नोटबुक रखें।

**[How-to guide](https://ruzx.github.io/chemedit-guide/ketcher/)** · **[What changed in each version](CHANGELOG.md)** · **[Releases](https://github.com/ruzx/obsidian-chemedit/releases)**

<img width="800" alt="chemedit demo new" src="https://github.com/user-attachments/assets/9d282240-cb11-434c-a60f-466b912d9b04" />

## What you get

| | | Since |
|---|---|---|
| ✏️ **Ketcher editor** | Molecules, reactions and biological sequences; double-click any structure to edit it. | Aug 2026 |
| 📓 **Lab notebook (ELN)** | Reagent table that calculates masses, equivalents and yields, next to your notes. | Aug 2026 |
| 🔎 **Structure search and inventory** | Draw a fragment and find it in your compounds and inventory; since December also in all notes. | Sep 2026 |
| 🗺️ **Synthesis plans** | Plan routes as a map of real structures. | Oct 2026 |
| 🎨 **Canvas and Excalidraw** | A chemistry toolbar inside both, so structures go on your boards too. | Oct 2026 |
| 📈 **NMR prediction and 3D viewer** | Offline, on your device. | Dec 2026 |
| 🧪 **ChemDraw** | Edits `.cdxml`, opens `.cdx` and drawings inside Word, PowerPoint and Excel, and pastes with `Ctrl/Cmd+V`. | Dec 2026 |
| ✍️ **Procedure from the table** | An experimental paragraph in ACS style that follows the reagent table. | Dec 2026 |
| 📷 **Photos that file themselves** | Write RS253 on a paper next to the flask or TLC plate; the photo goes to that experiment. | Dec 2026 |
| 📦 **Inventory from one file** | Your `.csv`, `.xlsx` or `.dwar` list, searchable by substructure. | Dec 2026 |
| 🔒 **Lock and final record** | Finished experiments are locked; one PDF with a checksum keeps the originals. | Dec 2026 |
| 🌍 **5 languages** | English, 中文, Español, 日本語, हिन्दी. | 1.7.0 |

*Since* is the month of the first release that has it; see the [changes](CHANGELOG.md) and [releases](https://github.com/ruzx/obsidian-chemedit/releases). Free and open source (GPL-3.0). Do not need all of it? Most parts can be turned off.

The lab notebook in action:

<img width="800" alt="ELNquckdemo-ezgif com-optimize" src="https://github.com/user-attachments/assets/5a4a6d77-9652-4501-8ce9-5ff0cb226953" />

## Which ChemEdit?

| Version | Works on | Choose it when |
|---|---|---|
| [ChemEdit Universal](https://github.com/ruzx/ChemEdit-Universal) (Obsidian plugin) | Windows, macOS, Linux, Android, iOS | you use Obsidian, also on a phone; small and quick to start; the whole program in 5 languages |
| **ChemEdit** (this plugin) | Windows, macOS, Linux | you use Obsidian on a computer and want the Ketcher editor |
| [Web app](https://ruzx.github.io/chemedit/) | any browser, also phones | you want to try it now, or do not use Obsidian |
| [Desktop app](https://github.com/ruzx/chemedit/releases) | Windows, macOS, Linux | you want to open structure files with a double-click |

How-to pages for all of them: **[ChemEdit guide](https://ruzx.github.io/chemedit-guide/)**.

## Features in detail

- **Structures in notes**: `smiles`, `mol` and other blocks, `$smiles=CCO` inside a sentence, and embedded files such as `![[file.cdxml]]`. Double-click to edit in Ketcher. The drawings follow light and dark mode.
- **Files**: edits `.mol`, `.rxn`, `.cdxml`, `.ket`, `.sdf`; reads ChemDraw `.cdx`, drawings inside Word, PowerPoint and Excel files, and DataWarrior `.dwar`. Biological sequences (FASTA, HELM and others) open in Ketcher's macromolecule mode.
- **Paste from ChemDraw** with `Ctrl/Cmd+V` in any note, as SMILES or CDXML.
- **Lab notebook**: an experiment table with reagent suggestions, equivalents, yields and units, a procedure in ACS style that follows the table, photos and TLC plates that find their experiment, spectra, locking of finished experiments, and a Supporting Information draft.
- **Inventory from one file**: a `.csv`, `.xlsx` or `.dwar` list, searched by **substructure**, text, CAS number, formula or mass.
- **Final record**: one PDF with the original files inside, a SHA-256 checksum and an optional time stamp. Not a certified (GLP, 21 CFR Part 11) record.
- **Planning**: synthesis plans and maps, status board, calculators, units with uncertainty.
- **Offline ¹H/¹³C NMR prediction** and a **3D viewer**.
- **Languages**: English, 中文, Español, 日本語 and हिन्दी. It follows the language of Obsidian; notes and data are never translated. The Ketcher drawing window itself is in English or Chinese; [ChemEdit Universal](https://github.com/ruzx/ChemEdit-Universal) is translated completely. [Add or correct a language](universal/i18n/README.md).
- **Optional parts**: most features have a switch in the settings, and *Simple ELN* shows only the essentials.

![Adding reagents from the inventory, CAS lookup, units, several solvents and locking](docs/whats-new-1.6.gif)

| | |
|---|---|
| ![Lab overview](docs/screenshots/lab-overview.png)<br>Lab overview | ![Find in vault](docs/screenshots/find-in-vault.png)<br>Substructure search in the vault |
| ![Synthesis plan](docs/screenshots/synthesis-plan.png)<br>Synthesis plan | ![Status board](docs/screenshots/status-board.png)<br>Status board |

## Install

- **In Obsidian**: *Settings → Community plugins → Browse*, search for **ChemEdit**, then *Install* and *Enable*.
- **By hand**: download `main.js`, `manifest.json` and `styles.css` from the [Releases page](https://github.com/ruzx/obsidian-chemedit/releases/latest) into `<vault>/.obsidian/plugins/chemedit/`, then enable the plugin.
- Use either ChemEdit or ChemEdit Universal, not both at once: both draw the `smiles` blocks.

First steps: click the hexagon in the left bar to draw a structure, or the flask to start an experiment. The rest is in the [guide](https://ruzx.github.io/chemedit-guide/ketcher/).

## Privacy & permissions

- **Network**: with *Online lookup* on (*Settings → General & file paths*), names and structures you look up go to PubChem, NCI/CACTUS or OPSIN, for example for names, CAS numbers, hazard symbols and *Properties*. Turn it off and ChemEdit sends nothing by itself. Links in the right-click menu open a website with the structure only when you click them. A time stamp for a final record is off; when on, only the checksum of the PDF is sent. There is no telemetry.
- **Share link** puts the experiment inside the link, after the `#`. Browsers do not send that part to a server, but anyone who has the link can read it.
- **Files**: ChemEdit lists the files in your vault to find structures, experiments and inventory. Notes change only through your own actions.
- **Clipboard**: read when you paste, written when you press a copy button.
- **Photos**: the experiment code is read on your device; no picture is sent anywhere.
- **Scripts**: the script engine is off. When you turn it on, it runs the JavaScript files in your own scripts folder.

## Known limitations

- Ketcher does not support every ChemDraw object, so check complex `.cdxml` files after editing.
- Predicted NMR shifts are estimates: about ±0.2 ppm for ¹H and ±3–5 ppm for ¹³C.
- Codes in handwriting are sometimes misread; you always check the code before the photo is filed.
- The experiment lock prevents mistakes; it is not access control.

## File formats and trademarks

- ChemDraw (`.cdx`, `.cdxml`) and Mnova (`.mnova`) files belong to commercial programs. No complete, up-to-date public description of them is available, so ChemEdit relies on older public documents and on tests with real files.
- **Correct reading, editing or saving of these files is not guaranteed.** Parts may be missing, moved or wrong, and a new version of those programs may change the format. Keep the original file, and check the result before you use it in a report, a paper or the lab.
- ChemEdit is an independent project. It is not made, approved or supported by the makers of ChemDraw or Mnova. Product names and trademarks belong to their owners and are used here only to say which files can be opened.
- ChemEdit is free and comes without any warranty; see the [licence](LICENSE).

## Build and release

```bash
npm ci          # exactly the versions in package-lock.json
npm run build   # → main.js, styles.css
```

GitHub Actions builds each release (`.github/workflows/release.yml`). Set the same version in `manifest.json`, `package.json`, `versions.json` and `CITATION.cff`, then push a tag with that version and no "v", for example `1.6.0`. The workflow makes a **draft** release with `main.js`, `manifest.json` and `styles.css`; publish it when it looks right. `node sync-check.mjs` lists code that should be the same in ChemEdit and ChemEdit Universal but differs.

## Citing

If ChemEdit helps your work, please cite it: see [CITATION.cff](CITATION.cff) or "Cite this repository" on GitHub.

## Questions and problems

Please [open an issue](https://github.com/ruzx/obsidian-chemedit/issues), or use *Report a problem* in the lab sidebar.

## Acknowledgements

A massive thank you to the creators of the [Chem](https://github.com/Acylation/obsidian-chem) and [Ketcher](https://github.com/yuleicul/obsidian-ketcher) Obsidian plugins. Their fantastic work provided the initial inspiration to build this tool. ChemEdit was ultimately born out of a desire to create a dedicated Electronic Lab Notebook (ELN) experience in Obsidian—one that offers seamless, visual molecule editing and native, dynamic interactive support for SMILES, ChemDraw (`.cdxml`) and Mol (`.mol`) files.

- **Alexei195** for the detailed suggestions in [issue 6](https://github.com/ruzx/obsidian-chemedit/issues/6). They shaped the experiment table, the inventory and the `.dwar` support.
- The reader for DataWarrior structure codes follows [OpenChemLib](https://github.com/Actelion/openchemlib) (BSD-3-Clause; notice in `universal/chem/idcode.ts`).
- [Ketcher](https://github.com/epam/ketcher) by EPAM Systems, including its Chinese texts (Apache-2.0)
- [SmilesDrawer](https://github.com/reymond-group/smilesDrawer) by the Reymond Group

## Related Chemistry Plugins

You may also find these useful:

| Plugin | Description |
| --- | --- |
| [Chem](https://github.com/Acylation/obsidian-chem) | Render **SMILES** structures locally using SmilesDrawer and RDKit.js. Great for fast inline visualization without requiring an external service. |
| [Ketcher](https://github.com/yuleicul/obsidian-ketcher) | Embed the Ketcher molecule editor directly inside Obsidian to draw and edit molecules and reactions. |
| [Chemical Structure Renderer](https://github.com/xaya1001/obsidian-chemical-structure-renderer) | Render **SMILES** structures using the Ketcher + Indigo rendering service. Supports SVG/PNG output and custom rendering servers. |
| [LaTeX Suite](https://github.com/artisticat1/obsidian-latex-suite) | Makes writing chemistry equations easier with LaTeX packages such as `mhchem` and `chemfig`. |
| [TikZJax](https://github.com/artisticat1/obsidian-tikzjax) | Render TikZ diagrams directly inside Obsidian, including figures created with `chemfig`. |
| [Excalidraw](https://github.com/zsviczian/obsidian-excalidraw-plugin) | Draw reaction mechanisms, synthesis schemes, and lecture notes by hand. |

## License

© 2026 Ruzal Sitdikov. ChemEdit is free software under the [GNU General Public License](LICENSE), version 3 or later, from version 1.7.0. You may use, change and share it. If you publish something based on this code, publish its source under the same licence and keep the copyright notice. The libraries inside keep their own licences; Ketcher is Apache-2.0. Versions up to 1.6.2 stay under the MIT licence.

The licence covers the program, not your work: your notes, drawings and data are yours.

**Building something similar?** Different tools make chemistry better, so please give yours its own ideas and look rather than following ChemEdit closely. [Suggestions and contributions](https://github.com/ruzx/obsidian-chemedit/issues) are welcome here too, and so is a short mention if ChemEdit helped you. There is also a [note for AI tools](AGENTS.md).
