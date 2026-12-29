// Open export: experiments with their note, files, structures and calculation as one .eln file (see chem/elnfile.ts).
import { Notice, TFile, stringifyYaml } from "obsidian";
import type ChemEditPlugin from "./main";
import { calculateEln, fmtEq, fmtMass, fmtMmol, fmtVol, type ElnCalc, type ElnData } from "../chem/eln";
import { explainEln, explainMarkdown } from "../chem/explain";
import { safeName, writeElnFile, type CrateFile, type CrateItem, type CrateValue } from "../chem/elnfile";
import { parseAny, writeSdf } from "../chem/index";
import { plain, resolve } from "../chem/procedure";
import { parseAttachBlock, splitEmbed } from "../attach/inbox";
import { str, errMsg } from "../chem/util";
import { hasExperiment, readEln } from "./eln";
import { filesIn, ownFolder } from "./folderfiles";
import { askConfirm } from "./attachments";
import { isoDate } from "./dates";
import { saveBinary } from "./labbook";
import { logError } from "./feedback";
import { TYPES, where } from "./record";

const MAX = 400e6; // everything is put together in memory
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const bytes = (s: string) => new TextEncoder().encode(s);

/** Files the note shows or attaches, and everything in the experiment's folder. Linked notes are not part of it. */
export function filesOf(plugin: ChemEditPlugin, note: TFile, text: string): TFile[] {
  const app = plugin.app, all = new Map<string, TFile>(), c = app.metadataCache.getFileCache(note);
  const add = (link: string) => { const f = app.metadataCache.getFirstLinkpathDest(splitEmbed(link).file.split("#")[0], note.path); if (f && f.path !== note.path) all.set(f.path, f); };
  for (const e of c?.embeds ?? []) add(e.link);
  for (const l of c?.links ?? []) { const f = app.metadataCache.getFirstLinkpathDest(l.link.split("#")[0], note.path); if (f && f.extension !== "md") all.set(f.path, f); }
  for (const m of text.matchAll(/^[ \t>]*(`{3,}|~{3,})chem-attach[^\n]*\n([\s\S]*?)\n[ \t>]*\1/gm)) add(parseAttachBlock(m[2]).file);
  const dir = ownFolder(note);
  for (const f of dir ? filesIn(dir, note) : []) all.set(f.path, f);
  return [...all.values()].filter((f) => f.extension !== "eln").sort((a, b) => a.path.localeCompare(b.path));
}

function html(d: ElnData, calc: ElnCalc, text: string): string {
  const table = (head: string[], rows: string[][]) => `<table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const cond = ([["Solvent", d.solvent], ["Temperature", d.temperature], ["Time", d.duration], ["Atmosphere", d.atmosphere]] as const).filter(([, v]) => v).map(([k, v]) => `${k}: ${str(v)}`).join(" · ");
  return [
    cond ? `<p>${esc(cond)}</p>` : "", "<h2>Reagents</h2>",
    table(["Role", "Compound", "SMILES", "MW", "equiv", "n", "m", "V"], calc.rows.map((r) => [r.role, str(r.src.name) || r.formula, str(r.src.smiles), r.mw?.toFixed(2) ?? "", r.role === "solvent" ? "" : fmtEq(r), r.mmol === null ? "" : fmtMmol(r.mmol), r.mass === null ? "" : fmtMass(r.mass), r.volume === null ? "" : fmtVol(r.volume)])),
    "<h2>Products</h2>",
    table(["Compound", "SMILES", "MW", "Theory", "Isolated", "Yield"], calc.products.map((p) => [str(p.src.name) || p.formula, str(p.src.smiles), p.mw?.toFixed(2) ?? "", p.theoryMass === null ? "" : fmtMass(p.theoryMass), p.isoMass === null ? "" : fmtMass(p.isoMass), p.yieldPct === null ? "" : `${p.yieldPct.toFixed(1)}%`])),
    str(d.procedure).trim() ? `<h2>Procedure</h2><p>${esc(plain(resolve(str(d.procedure), d, calc)).trim()).replace(/\n/g, "<br>")}</p>` : "",
    `<h2>Original note (Markdown)</h2><pre>${esc(text)}</pre>`,
  ].filter(Boolean).join("\n");
}

function values(d: ElnData, calc: ElnCalc): CrateValue[] {
  const v: CrateValue[] = [], add = (id: string, name: string, x: string | number | null | undefined, unit?: string) => { if (x !== null && x !== undefined && x !== "") v.push({ id, name, value: x, ...(unit ? { unit } : {}) }); };
  for (const k of ["status", "project", "date", "solvent", "temperature", "duration", "atmosphere"] as const) add(k, k, str(d[k]));
  add("scale", "scale", calc.refMmol, "mmol"); add("concentration", "concentration", calc.concentration, "mol/L");
  calc.rows.forEach((r, i) => { const p = `reagents.${i}`, n = str(r.src.name) || r.formula || `reagent ${i + 1}`; add(`${p}.name`, `${n}: name`, str(r.src.name)); add(`${p}.role`, `${n}: role`, r.role); add(`${p}.smiles`, `${n}: SMILES`, str(r.src.smiles)); add(`${p}.cas`, `${n}: CAS number`, str(r.src.cas)); add(`${p}.equivalents`, `${n}: equivalents`, r.role === "solvent" ? null : r.eq); add(`${p}.amount`, `${n}: amount`, r.mmol, "mmol"); add(`${p}.mass`, `${n}: mass`, r.mass, "mg"); add(`${p}.volume`, `${n}: volume`, r.volume, "mL"); });
  calc.products.forEach((q, i) => { const p = `products.${i}`, n = str(q.src.name) || q.formula || `product ${i + 1}`; add(`${p}.name`, `${n}: name`, str(q.src.name)); add(`${p}.smiles`, `${n}: SMILES`, str(q.src.smiles)); add(`${p}.isolated_mass`, `${n}: isolated mass`, q.isoMass, "mg"); add(`${p}.yield`, `${n}: yield`, q.yieldPct, "%"); });
  return v;
}

async function item(plugin: ChemEditPlugin, note: TFile, room: { left: number }): Promise<CrateItem | null> {
  const app = plugin.app, text = await app.vault.read(note), d = await readEln(app, note);
  if (!d) return null;
  const calc = calculateEln(d), code = str(d.code) || note.basename, how = explainEln(d, calc), files: CrateFile[] = [];
  const add = (f: CrateFile) => { room.left -= f.data.length; if (room.left < 0) throw new Error("the files are larger than 400 MB together. Export fewer experiments at once"); files.push(f); };
  add({ name: note.name, data: bytes(text), type: "text/markdown", description: "The original note" });
  add({ name: "experiment.yaml", data: bytes(stringifyYaml(d)), type: "application/yaml", description: "Reagent table as data. Masses in mg, volumes in mL, amounts in mmol" });
  if (how.length) add({ name: "calculation.md", data: bytes(explainMarkdown(how, `Calculation of ${code}`)), type: "text/markdown", description: "Every number with its formula" });
  const mols = [...calc.rows, ...calc.products].flatMap((r) => {
    if (!r.src.smiles) return [];
    try { return [{ doc: parseAny(String(r.src.smiles)), name: str(r.src.name) || r.formula, fields: { ROLE: "role" in r ? r.role : "product", SMILES: String(r.src.smiles), ...(r.src.cas ? { CAS: str(r.src.cas) } : {}) } }]; } catch { return []; }
  });
  if (mols.length) try { add({ name: "structures.sdf", data: bytes(writeSdf(mols)), type: "chemical/x-mdl-sdfile", description: "All compounds of the table" }); } catch (e) { logError("open export: structures", e); }
  for (const f of filesOf(plugin, note, text)) {
    if (f.stat.size > room.left) throw new Error("the files are larger than 400 MB together. Export fewer experiments at once");
    add({ name: f.name, data: new Uint8Array(await app.vault.readBinary(f)), type: TYPES[f.extension.toLowerCase()] ?? "application/octet-stream" });
  }
  return { id: code, name: [code, str(d.title)].filter(Boolean).join(" · "), html: html(d, calc, text), created: new Date(note.stat.ctime), modified: new Date(note.stat.mtime), keywords: [str(d.project), str(d.status)].filter(Boolean), values: values(d, calc), files };
}

/** The archive itself, and how many experiments are in it; null when there is no experiment table. */
export async function packEln(plugin: ChemEditPlugin, notes: TFile[], name: string | ((first: string) => string)): Promise<{ name: string; data: Uint8Array; count: number } | null> {
  const items: CrateItem[] = [], room = { left: MAX }, m = plugin.manifest;
  for (const n of notes) { const x = await item(plugin, n, room); if (x) items.push(x); }
  if (!items.length) return null;
  const as = typeof name === "string" ? name : name(items[0].id);
  return { name: as, count: items.length, data: await writeElnFile(as, items, { author: plugin.settings.userName, program: m.name, version: m.version, url: m.id === "chemedit" ? "https://github.com/ruzx/obsidian-chemedit" : "https://github.com/ruzx/ChemEdit-Universal" }) };
}

/** One archive for the given experiments, saved next to a single one or in the experiments folder. */
export async function exportEln(plugin: ChemEditPlugin, notes: TFile[]): Promise<TFile | null> {
  const wait = notes.length > 1 ? new Notice(`Exporting ${notes.length} experiments…`, 0) : null;
  try {
    const one = notes.length === 1, p = await packEln(plugin, notes, (first) => `${safeName(one ? first : "Experiments")} ${isoDate()}.eln`);
    if (!p) { new Notice("No experiment table found"); return null; }
    const f = await saveBinary(plugin.app, one ? where(plugin, notes[0]) : plugin.settings.elnFolder, p.name, new Blob([p.data as Uint8Array<ArrayBuffer>], { type: "application/vnd.eln+zip" }));
    new Notice(`Saved ${f.path}`, 10000);
    return f;
  } catch (e) { logError("open export", e); new Notice(`Could not export: ${errMsg(e)}`, 10000); return null; }
  finally { wait?.hide(); }
}

/** Every note of the vault with an experiment table, also outside the experiments folder. */
export async function allExperiments(plugin: ChemEditPlugin): Promise<TFile[]> {
  const out: TFile[] = [];
  for (const f of plugin.app.vault.getMarkdownFiles())
    if (hasExperiment(plugin.app, f) && /^[\s>]*(?:`{3,}|~{3,})\s*eln\s*$/m.test(await plugin.app.vault.cachedRead(f))) out.push(f);
  return out;
}

export async function exportAll(plugin: ChemEditPlugin) {
  const notes = await allExperiments(plugin);
  if (!notes.length) { new Notice("No experiment table found"); return; }
  if (await askConfirm(plugin.app, `Export ${notes.length} experiments with their notes, files and structures as one .eln file? It is saved in the experiments folder; your notes are not changed.`, "Export")) await exportEln(plugin, notes);
}
