// The 3D view in notes and files: the reader's choices, the ```chem3d block, the words of an embed and the tab for 3D files.
// It needs only the settings and the vault of the plugin, so every ChemEdit version uses this file as it is.
import { FileView, MarkdownPostProcessorContext, MarkdownRenderChild, Menu, TFile, WorkspaceLeaf } from "obsidian";
import type ChemEditPlugin from "./main";
import { ChemDoc, isEmpty } from "../chem/model";
import { parseAny, docToSmiles } from "../chem/index";
import { fileModels, FileModels } from "../chem/coords3d";
import { errMsg } from "../chem/util";
import { parseEmbedSize } from "../attach/inbox";
import { Style3D } from "../render/model3d";
import { Model3DView, Source3D, View3DSetup, View3DState } from "./view3d";
import { flatOf, saveForXtb, saveModel, saveShapes } from "./files3d";
import { qmSideBySide, runOwn } from "./qmrun";
import { logError } from "./feedback";
import { settleOnCanvas } from "./canvas3d";

export type Look3D = Pick<View3DSetup, "palette" | "state" | "save" | "smiles" | "saveAll" | "estimate" | "xtb" | "settle">;

/** The reader's own choices for the 3D view. */
export function look3D(plugin: ChemEditPlugin, name?: string): Look3D {
  const s = plugin.settings;
  return {
    palette: s.model3dColours, state: { style: s.model3dStyle, showH: s.model3dHydrogens },
    save: (m, as) => { void saveModel(plugin, m, as, name ?? plugin.app.workspace.getActiveFile()?.basename ?? "Structure"); },
    smiles: (m) => docToSmiles(flatOf(m)),
    saveAll: (list, about) => { void saveShapes(plugin, list, about, name ?? plugin.app.workspace.getActiveFile()?.basename ?? "Structure"); },
    estimate: !s.optimize3d,
    settle: (view) => settleOnCanvas(plugin, view),
    xtb: () => ({ sideBySide: qmSideBySide(), run: runOwn, handOver: (m, solvent) => { void saveForXtb(plugin, m, solvent, name ?? plugin.app.workspace.getActiveFile()?.basename ?? "Structure"); } }),
  };
}

/** ```chem3d block: the structure as a turnable 3D model. The first lines may set style: / hydrogens: / labels: / height: / turn: / zoom:. */
export function chem3dBlock(plugin: ChemEditPlugin, source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext, menu?: (m: Menu, doc: ChemDoc, real?: Source3D) => void) {
  const opts: Record<string, string> = {};
  const lines = source.split(/\r?\n/);
  let k = 0;
  for (; k < lines.length; k++) {
    const m = /^\s*(style|hydrogens|labels|height|spin|turn|zoom)\s*:\s*(.+?)\s*$/i.exec(lines[k]);
    if (!m) { if (!lines[k].trim()) continue; break; }
    opts[m[1].toLowerCase()] = m[2].toLowerCase();
  }
  const text = lines.slice(k).join("\n").trim();
  const s = plugin.settings;
  const yes = (v: string | undefined, dflt: boolean) => (v === undefined ? dflt : /^(y|yes|true|on|1)$/.test(v));
  let doc: ChemDoc | null = null, real: FileModels | null = null;
  // XYZ, PDB, CIF … in the block: the coordinates as they are. Everything else is a drawing, and its shape is estimated.
  try { real = fileModels(text); } catch (e) { el.createDiv({ cls: "chemedit-error" }).setText(`⚠ ${errMsg(e)}`); return; }
  try { doc = parseAny(text); } catch (e) { if (!real) { el.createDiv({ cls: "chemedit-error" }).setText(`⚠ ${errMsg(e)}`); return; } }
  if (!real && (!doc || isEmpty(doc))) { el.createDiv({ cls: "chemedit-error" }).setText("Empty structure — put a SMILES or a Molfile in the block."); return; }
  const style = (["ball", "stick", "space", "wire"].includes(opts.style) ? opts.style : s.model3dStyle) as Style3D;
  const state: Partial<View3DState> = {
    style,
    showH: yes(opts.hydrogens, s.model3dHydrogens),
    labels: yes(opts.labels, false),
    spin: yes(opts.spin, false),
  };
  const [rotX, rotY] = (opts.turn ?? "").split(/[\s,]+/).map(parseFloat), zoom = parseFloat(opts.zoom ?? "");
  if (Number.isFinite(rotX) && Number.isFinite(rotY)) { state.rotX = rotX; state.rotY = rotY; }
  if (zoom > 0) state.zoom = Math.max(0.35, Math.min(12, zoom));
  const wrap = el.createDiv({ cls: "chemedit-block is-left" });
  const view = new Model3DView(wrap, real ?? doc!, {
    height: parseInt(opts.height || "") || s.model3dHeight, ...look3D(plugin), state, cacheKey: text,
    onMenu: (m) => { if (!menu || !doc || isEmpty(doc)) return; m.addSeparator(); menu(m, doc, real ?? undefined); },
  });
  ctx.addChild(new (class extends MarkdownRenderChild { onunload() { view.destroy(); } })(wrap));
}

/** The words behind the file name: ![[file.cif|3d stick spin|400x300]]. A part with any other word is a caption and is left alone. */
export function parseEmbedWords(alt: string | null | undefined): { mode?: "2d" | "3d"; state: Partial<View3DState>; width?: number; height?: number } {
  const out: ReturnType<typeof parseEmbedWords> = { state: {} };
  for (const part of (alt ?? "").split("|")) {
    const size = parseEmbedSize(part);
    if (size.width || size.height) { Object.assign(out, size); continue; }
    const words = part.toLowerCase().trim().split(/[\s,]+/).filter(Boolean);
    if (!words.length || !words.every((w) => /^(2d|3d|ball|stick|space|wire|spin|labels|noh)$/.test(w))) continue;
    for (const w of words) {
      if (w === "2d" || w === "3d") out.mode = w;
      else if (w === "spin") out.state.spin = true;
      else if (w === "labels") out.state.labels = true;
      else if (w === "noh") out.state.showH = false;
      else out.state.style = w as Style3D;
      if (w !== "2d") out.mode ??= "3d";
    }
  }
  return out;
}

export const MODEL_VIEW_TYPE = "chemedit-model-view";

/** A whole tab with the 3D view; `onFlat` adds the button for an editable drawing. */
export function tab3D(plugin: ChemEditPlugin, el: HTMLElement, models: FileModels, onFlat?: () => void): Model3DView {
  el.empty();
  el.addClass("ce-3d-file");
  const room = el.clientHeight - 90;
  return new Model3DView(el.createDiv(), models, {
    ...look3D(plugin), alone: true, height: room > 200 ? room : 520,
    buttons: onFlat ? [{ icon: "pencil", title: "Edit as a flat drawing (a .cdxml copy; this file stays as it is)", onClick: onFlat }] : [],
  });
}

/** Crystal structures and proteins (.cif, .mmcif, .ent): only shown, never changed. */
export class Model3DFileView extends FileView {
  private view3d: Model3DView | null = null;
  constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); }
  getViewType() { return MODEL_VIEW_TYPE; }
  getDisplayText() { return this.file?.basename ?? "3D structure"; }
  getIcon() { return "box"; }
  canAcceptExtension(ext: string) { return ["cif", "mmcif", "ent"].includes(ext.toLowerCase()); }
  async onLoadFile(file: TFile) {
    try {
      const models = fileModels(await this.app.vault.cachedRead(file), file.extension);
      if (this.file !== file) return;
      if (!models) throw new Error("no atom coordinates in this file");
      this.view3d?.destroy();
      this.view3d = tab3D(this.plugin, this.contentEl, models);
    } catch (e) {
      logError("could not read a 3D file", e);
      this.contentEl.empty();
      this.contentEl.createDiv({ cls: "chemedit-error", text: `⚠ ${file.name}: ${errMsg(e)}` });
    }
  }
  async onUnloadFile() { this.view3d?.destroy(); this.view3d = null; this.contentEl.empty(); }
}
