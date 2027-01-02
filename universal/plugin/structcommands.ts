// What a structure in a note can be used for, apart from drawing: 3D view, 3D files, mass cuts, medicinal-chemistry
// properties and the analogue table. One file for all ChemEdit versions: `host` registers, `plugin` does the work.
import { Editor, Notice, Plugin, TFile } from "obsidian";
import type ChemEditPlugin from "./main";
import { ChemDoc, isEmpty } from "../chem/model";
import { docToSmiles, parseAny } from "../chem/index";
import { inlineAt } from "../chem/inline";
import { Structure3DModal } from "./view3d";
import { chem3dBlock, look3D } from "./show3d";
import { convertMenu, insert3DFile, Note3D, saveCoordinates } from "./files3d";
import { MassCutModal } from "./cutview";
import { MedChemModal, medchemBlock, sarBlock } from "./medview";

/** Files with coordinates that are only shown, never changed. */
export const FILE_EXTS_3D = ["cif", "mmcif", "ent"];
const NO_STRUCTURE = "Put the cursor in a structure block, or select a SMILES string.";

export interface StructureHost {
  /** code blocks that hold a structure */
  langs: string[];
  /** structure files of this version, for the right-click menu */
  files: string[];
  /** commands this version has under another name */
  skip?: string[];
  chem3d?: Parameters<typeof chem3dBlock>[4];
}

/** The structure block (or inline SMILES, or selection) at the cursor, as a document. */
export function structureAt(plugin: ChemEditPlugin, ed: Editor, langs: string[]): ChemDoc | null {
  const cur = ed.getCursor().line;
  const sel = ed.getSelection().trim();
  if (sel) { try { const d = parseAny(sel); if (!isEmpty(d)) return d; } catch { /* not a structure */ } }
  let start = -1, end = -1;
  for (let i = cur; i >= 0; i--) {
    const m = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*([\w-]*)/.exec(ed.getLine(i));
    if (m) { if (langs.includes(m[2]) || m[2] === "chem3d") start = i; break; }
  }
  if (start >= 0) for (let i = Math.max(cur, start + 1); i < ed.lineCount(); i++) if (/^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/.test(ed.getLine(i))) { end = i; break; }
  if (start >= 0 && end > start) {
    const body = ed.getRange({ line: start + 1, ch: 0 }, { line: end, ch: 0 })
      .split(/\r?\n/).filter((l) => !/^\s*(style|hydrogens|labels|height|spin|turn|zoom)\s*:/i.test(l)).join("\n").trim();
    try { const d = parseAny(body); if (!isEmpty(d)) return d; } catch { /* unreadable block */ }
  }
  const hit = inlineAt(ed.getLine(cur), ed.getCursor().ch, String(plugin.settings.inlineSmilesPrefix ?? ""), true);
  if (hit) { try { const d = parseAny(hit.smiles); if (!isEmpty(d)) return d; } catch { /* not a structure */ } }
  return null;
}

export function registerStructureTools(host: Plugin, plugin: ChemEditPlugin, o: StructureHost) {
  for (const [tag, fn] of [
    ["chem3d", (src, el, ctx) => chem3dBlock(plugin, src, el, ctx, o.chem3d)],
    ["medchem", (src, el, ctx) => medchemBlock(plugin, src, el, ctx)],
    ["sar", (src, el, ctx) => sarBlock(plugin, src, el, ctx)],
  ] as Array<[string, Parameters<Plugin["registerMarkdownCodeBlockProcessor"]>[1]]>) {
    try { host.registerMarkdownCodeBlockProcessor(tag, fn); } catch { console.warn(`ChemEdit: \`\`\`${tag} already handled by another plugin.`); }
  }
  const note3d = new Note3D(plugin);
  host.registerMarkdownPostProcessor((el, ctx) => note3d.process(el, ctx), 900);
  host.registerEvent(host.app.workspace.on("file-menu", (menu, file) => { if (file instanceof TFile) convertMenu(plugin, menu, file, [...new Set([...o.files, ...FILE_EXTS_3D])]); }));

  const addCommand = (c: { id: string; name: string; run: (ed: Editor) => void }) => { if (!o.skip?.includes(c.id)) host.addCommand({ id: c.id, name: c.name, editorCallback: (ed) => c.run(ed) }); };
  const below = (ed: Editor, text: string) => { const cur = ed.getCursor(); ed.replaceRange(text, { line: cur.line, ch: ed.getLine(cur.line).length }); };
  const withDoc = (run: (doc: ChemDoc, ed: Editor) => void) => (ed: Editor) => { const doc = structureAt(plugin, ed, o.langs); if (doc) run(doc, ed); else new Notice(NO_STRUCTURE); };
  addCommand({ id: "structure-3d", name: "Show structure at cursor in 3D", run: withDoc((doc) => new Structure3DModal(host.app, doc, look3D(plugin)).open()) });
  addCommand({ id: "insert-3d-block", name: "Insert 3D structure block", run: withDoc((doc, ed) => {
    const smiles = docToSmiles(doc);
    if (!smiles) { new Notice(NO_STRUCTURE); return; }
    below(ed, `\n\`\`\`chem3d\nstyle: ${plugin.settings.model3dStyle}\n${smiles}\n\`\`\`\n`);
    new Notice("3D block added below.");
  }) });
  addCommand({ id: "structure-to-xyz", name: "Save structure at cursor as a 3D file (.xyz) and show it", run: (ed) => { void insert3DFile(plugin, ed, structureAt(plugin, ed, o.langs)); } });
  addCommand({ id: "coordinates-to-file", name: "Save copied or selected coordinates (XYZ, PDB, CIF …) as a 3D file and show it", run: (ed) => { void saveCoordinates(plugin, ed); } });
  addCommand({ id: "mass-cut", name: "Mass cuts: break bonds and see the fragment masses", run: withDoc((doc, ed) => new MassCutModal(host.app, doc, (md) => { below(ed, `\n${md}\n`); new Notice("Table added below."); }).open()) });
  addCommand({ id: "medchem-props", name: "Medicinal-chemistry properties of the structure at cursor", run: withDoc((doc) => new MedChemModal(host.app, doc, plugin.svgFor(doc, { maxHeight: 200 })).open()) });
  addCommand({ id: "insert-sar-table", name: "Insert analogue (SAR) table", run: (ed) => {
    const doc = structureAt(plugin, ed, o.langs);
    below(ed, `\n\`\`\`sar\nsort: potency\n${doc ? `A | ${docToSmiles(doc)} | 100 nM` : "A | CC(=O)Oc1ccccc1C(O)=O | 100 nM"}\nB | | \n\`\`\`\n`);
    new Notice("Analogue table added below: one compound a line, name | SMILES | activity.");
  } });
}
