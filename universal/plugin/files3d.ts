// 3D files of the vault: saving a shape as .xyz or .mol, turning a 3D file back into a drawing, and showing a note
// that should have been a 3D file ("molecule.xyz.md") as what it holds. An existing file is never written over.
import { Editor, MarkdownPostProcessorContext, MarkdownRenderChild, Menu, Notice, TFile } from "obsidian";
import type ChemEditPlugin from "./main";
import type { ChemDoc } from "../chem/model";
import { isEmpty } from "../chem/model";
import { Model3D, modelToMolfile, modelToXyz } from "../chem/geom3d";
import { shape3D } from "../chem/conformers";
import { fileModels, FileModels, kind3D } from "../chem/coords3d";
import { docFrom3D, serialize } from "../chem/index";
import { errMsg } from "../chem/util";
import { inSolvent, xtbArgs, xtbProblem } from "../chem/xtb";
import { freePath, readDrawing } from "./vaultread";
import { Model3DView } from "./view3d";
import { look3D } from "./show3d";
import { redrawNotes } from "./eln";

export type Save3D = "xyz" | "mol" | "cdxml";
/** above this a flat drawing of a 3D file is of no use */
const MAX_FLAT = 300;
const IN_NAME = "xyz|cif|mmcif|pdb|ent|mol|sdf|mol2|cml";

/** The drawing of a shape that came from a file. */
export function flatOf(m: Model3D): ChemDoc {
  if (m.atoms.length > MAX_FLAT) throw new Error(`${m.atoms.length} atoms are too many for a drawing`);
  return docFrom3D(m.atoms, m.bonds);
}

function textOf(m: Model3D, as: Save3D, name: string): string {
  const q = m.atoms.reduce((t, a) => t + a.charge, 0), from = m.given ? "coordinates from a file" : m.energy !== undefined ? `optimized with ${m.method ?? "MMFF94"}, ${m.energy.toFixed(2)} kcal/mol` : "estimated geometry, not optimized";
  if (as === "xyz") return modelToXyz(m, `${name} | ChemEdit, ${from}, charge ${q > 0 ? "+" : ""}${q}`);
  if (as === "cdxml") return serialize(flatOf(m), "cdxml");
  if (m.atoms.length > 999) throw new Error("a Molfile holds 999 atoms at most; save it as .xyz");
  return modelToMolfile(m, name, `ChemEdit, ${from}`);
}

/** All shapes of a search in one .xyz file, one after the other. */
export async function saveShapes(plugin: ChemEditPlugin, list: Model3D[], about: string[], name: string, beside?: TFile | null): Promise<void> {
  const text = list.map((m, i) => modelToXyz(m, `${name} | ${about[i]} | ${m.method ?? "MMFF94"} ${(m.energy ?? 0).toFixed(3)} kcal/mol | ChemEdit`)).join("");
  try {
    const stem = name.replace(/[\\/:*?"<>|#^[\]]+/g, "-").trim() || "Structure";
    const file = await plugin.app.vault.create(freePath(plugin.app, (beside ?? plugin.app.workspace.getActiveFile())?.parent?.path ?? "", `${stem} shapes`, "xyz"), text);
    new Notice(`Saved ${file.path} with ${list.length} shapes. Show it in a note with ![[${file.name}]].`, 8000);
  } catch (e) { new Notice(`Could not save: ${errMsg(e)}`, 8000); }
}

/** Save a shape next to `beside` (or next to the open note). */
export async function saveModel(plugin: ChemEditPlugin, m: Model3D, as: Save3D, name: string, beside?: TFile | null): Promise<TFile | null> {
  try {
    const stem = name.replace(/[\\/:*?"<>|#^[\]]+/g, "-").trim() || "Structure";
    const near = beside ?? plugin.app.workspace.getActiveFile();
    const file = await plugin.app.vault.create(freePath(plugin.app, near?.parent?.path ?? "", stem, as), textOf(m, as, stem));
    const rough = !m.given && m.quality === "rough" && m.issues.length ? ` Rough shape: ${m.issues[0]}.` : "";
    new Notice(`Saved ${file.path}. Show it in a note with ![[${file.name}]].${rough}`, 8000);
    return file;
  } catch (e) { new Notice(`Could not save: ${errMsg(e)}`, 8000); return null; }
}

/** The shape as a file for the free program xtb, with the command that calculates it in a solvent. The reader runs it; ChemEdit starts no other program. */
export async function saveForXtb(plugin: ChemEditPlugin, m: Model3D, solvent: string, name: string): Promise<void> {
  const why = xtbProblem(m);
  if (why) { new Notice(why, 8000); return; }
  const file = await saveModel(plugin, m, "xyz", `${name} ${inSolvent(solvent)}`.replace(/\s+/g, "-"));
  if (!file) return;
  const command = xtbArgs(`"${file.name}"`, m, solvent, "opt").concat("--namespace", `"${file.basename}"`).join(" ");
  await navigator.clipboard.writeText(`xtb ${command}`);
  new Notice(`The command for the program xtb is copied. Open a terminal in the folder of ${file.path} and paste it. The result is ${file.basename}.xtbopt.xyz in the same folder; ChemEdit opens it in 3D.`, 20000);
}

/** The shape in a structure file: its own coordinates, or the estimated shape of its drawing. */
async function modelOf(plugin: ChemEditPlugin, file: TFile): Promise<Model3D> {
  const real = kind3D("", file.extension) ? fileModels(await plugin.app.vault.cachedRead(file), file.extension) : null;
  if (real) return real.get(0);
  const doc = await readDrawing(plugin.app, file);
  return shapeFor(doc);
}
function shapeFor(doc: ChemDoc): Model3D {
  if (isEmpty(doc)) throw new Error("the drawing is empty");
  if (doc.arrows.length) throw new Error("a reaction scheme has no single 3D shape");
  return shape3D(doc).model;
}

/** Right-click on a structure file: a copy in another format. */
export function convertMenu(plugin: ChemEditPlugin, menu: Menu, file: TFile, exts: string[]): void {
  const ext = file.extension.toLowerCase();
  if (!exts.includes(ext) || ext === "rxn") return;
  const entry = (as: Save3D, title: string, icon: string) => menu.addItem((i) => i.setTitle(title).setIcon(icon).onClick(() => {
    void modelOf(plugin, file).then((m) => saveModel(plugin, m, as, file.basename, file)).catch((e: unknown) => { new Notice(`${file.name}: ${errMsg(e)}`, 8000); });
  }));
  if (ext !== "xyz") entry("xyz", "Save a 3D copy (.xyz)", "box");
  entry("mol", "Save a 3D copy (.mol)", "box");
  if (kind3D("", ext)) entry("cdxml", "Save a drawing of it (.cdxml)", "hexagon");
}

/** The structure at the cursor as an .xyz file, shown below it. */
export async function insert3DFile(plugin: ChemEditPlugin, ed: Editor, doc: ChemDoc | null): Promise<void> {
  if (!doc) { new Notice("Put the cursor in a structure block, or select a SMILES string."); return; }
  const line = ed.getCursor("to").line;
  try {
    const f = await saveModel(plugin, shapeFor(doc), "xyz", plugin.app.workspace.getActiveFile()?.basename ?? "Structure");
    if (!f) return;
    // below the code block, not inside it
    let at = line;
    if (inFence(ed, line)) while (at < ed.lineCount() - 1 && (at === line && /^\s*```\S/.test(ed.getLine(at)) || !/^\s*```\s*$/.test(ed.getLine(at)))) at++;
    ed.replaceRange(`\n\n![[${f.name}]]\n`, { line: at, ch: ed.getLine(at).length });
  } catch (e) { new Notice(`Could not save: ${errMsg(e)}`, 8000); }
}
function inFence(ed: Editor, line: number): boolean {
  let open = false;
  for (let i = 0; i <= line; i++) if (/^\s*```/.test(ed.getLine(i))) { if (i === line) return true; open = !open; }
  return open;
}

/** Coordinates that are selected, or on the clipboard, become a real file, and the note shows it. */
export async function saveCoordinates(plugin: ChemEditPlugin, ed: Editor): Promise<void> {
  const sel = ed.getSelection();
  const text = sel.trim() ? sel : await navigator.clipboard.readText().catch(() => "");
  const kind = kind3D(text);
  let ok: FileModels | null = null, why = "";
  if (kind) try { ok = fileModels(text, kind); } catch (e) { why = errMsg(e); }
  if (!kind || !ok) { new Notice(why || "No 3D coordinates found. Copy or select the text of an XYZ, PDB, CIF, Mol2 or 3D Molfile first.", 8000); return; }
  const near = plugin.app.workspace.getActiveFile();
  try {
    const f = await plugin.app.vault.create(freePath(plugin.app, near?.parent?.path ?? "", near ? `${near.basename} structure` : "Structure", kind), text.trim() + "\n");
    ed.replaceSelection(`![[${f.name}]]\n`);
    new Notice(`Saved ${f.path}`);
  } catch (e) { new Notice(`Could not save: ${errMsg(e)}`, 8000); }
}

/**
 * ![[molecule.xyz]] where no such file exists: a click on the link makes Obsidian create a note, "molecule.xyz.md".
 * With the coordinates pasted into it, it is a 3D file in all but name, so it is shown as one.
 */
export class Note3D {
  private first = new Map<string, HTMLElement>();
  constructor(private plugin: ChemEditPlugin) {}

  async process(el: HTMLElement, ctx: MarkdownPostProcessorContext): Promise<void> {
    const named = new RegExp(`\\.(${IN_NAME})\\.md$`, "i").exec(ctx.sourcePath);
    if (!named || this.plugin.settings.files3d === "never") return;
    const file = this.plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const info = ctx.getSectionInfo(el), old = this.first.get(ctx.docId);
    const lead = info ? !info.text.split("\n").slice(0, info.lineStart).some((l) => l.trim()) : !old || old === el;
    if (!info && lead) { this.first.set(ctx.docId, el); if (this.first.size > 50) this.first.delete(this.first.keys().next().value!); }
    const text = (await this.plugin.app.vault.cachedRead(file)).replace(/^\s*```[^\n]*\n([\s\S]*?)\n```\s*$/, "$1");
    let real: FileModels | null = null;
    try { real = fileModels(text, named[1]); } catch { /* other text: the note stays as it is */ }
    if (!real) return;
    el.empty();
    if (!lead) { el.addClass("ce-hidden"); return; }
    const wrap = el.createDiv({ cls: "chemedit-block is-left" }), name = file.basename.replace(/\.[^.]+$/, "");
    const view = new Model3DView(wrap.createDiv(), real, { ...look3D(this.plugin, name), height: this.plugin.settings.model3dHeight });
    const foot = wrap.createDiv({ cls: "ce-3d-asnote ce-lab-muted" });
    foot.createSpan({ text: `This is a note with coordinates in it (${file.name}), not a 3D file. ` });
    const b = foot.createEl("button", { text: `Make it ${file.basename}` });
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); void this.rename(file); };
    ctx.addChild(new (class extends MarkdownRenderChild { onunload() { view.destroy(); } })(wrap));
  }

  private async rename(file: TFile) {
    const path = file.path.replace(/\.md$/i, ""), { app } = this.plugin;
    if (app.vault.getAbstractFileByPath(path)) { new Notice(`${path} exists already, so nothing was changed.`, 8000); return; }
    try {
      await app.fileManager.renameFile(file, path);
      new Notice(`Renamed to ${path}`);
      redrawNotes(app);
    } catch (e) { new Notice(`Could not rename: ${errMsg(e)}`, 8000); }
  }
}
