// Ctrl+V of a ChemDraw drawing into a note, in the format chosen in the settings.
import { Editor, Menu, Notice, Plugin, TFile } from "obsidian";
import { ChemDoc } from "../chem/model";
import { docToSmiles, serialize } from "../chem/index";
import { CHEM_PASTE, ChemPaste, hasChemDraw, readClip } from "./clipboard";

type SaveSvg = (doc: ChemDoc) => Promise<TFile | null>;

/** Insert what ChemDraw (or anything else) put on the clipboard. "auto": one molecule → ```smiles, a scheme → ```cdxml. */
export async function pasteStructure(ed: Editor, saveSvg: SaveSvg, as: ChemPaste = "auto") {
  const clip = await readClip(null), d = clip.doc;
  if (!d) { new Notice("No structure on the clipboard. Formats found: " + (clip.formats.join(", ") || "none"), 8000); return; }
  if (as === "svg") { const f = await saveSvg(d); if (f) ed.replaceSelection(`![[${f.name}]]\n`); return; }
  const simple = !d.arrows.length && !d.texts.length && !d.pluses.length;
  let smiles = "";
  if (as === "smiles" || (simple && (as === "auto" || as === "ask"))) { try { smiles = docToSmiles(d); } catch { /* keep the drawing */ } }
  // SMILES and Molfile cannot hold every drawing (text, arrows): CDXML can
  const lang = smiles ? "smiles" : as === "mol" && simple ? "mol" : "cdxml";
  if ((as === "smiles" || as === "mol") && lang !== as) new Notice(`This drawing cannot be written as ${as === "mol" ? "a Molfile" : "SMILES"}, so it was pasted as CDXML`);
  const body = smiles || serialize(d, lang), cur = ed.getCursor();
  const needsNl = ed.getLine(cur.line).trim().length > 0 && cur.ch > 0;
  ed.replaceSelection(`${needsNl ? "\n" : ""}\`\`\`${lang}\n${body.replace(/\n$/, "")}\n\`\`\`\n`);
  new Notice(`${simple ? "Structure" : "Scheme"} pasted${clip.source === "ChemDraw" ? " from ChemDraw" : ""} as ${lang === "mol" ? "Molfile" : lang.toUpperCase()}`);
}

/** Listen for Ctrl+V in the note editor. Without ChemDraw data on the clipboard nothing changes. */
export function registerChemPaste(plugin: Plugin, setting: () => ChemPaste, saveSvg: SaveSvg) {
  plugin.registerEvent(plugin.app.workspace.on("editor-paste", (e: ClipboardEvent, ed: Editor) => {
    const as = setting();
    if (e.defaultPrevented || as === "off" || !hasChemDraw()) return;
    e.preventDefault();
    if (as !== "ask") { void pasteStructure(ed, saveSvg, as); return; }
    const m = new Menu(), at = (e.target as HTMLElement | null)?.getBoundingClientRect?.();
    for (const k of ["cdxml", "smiles", "mol", "svg"] as const) m.addItem((i) => i.setTitle(CHEM_PASTE[k]).onClick(() => { void pasteStructure(ed, saveSvg, k); }));
    m.showAtPosition({ x: (at?.left ?? 100) + 40, y: Math.max(60, at?.top ?? 100) });
  }));
}
