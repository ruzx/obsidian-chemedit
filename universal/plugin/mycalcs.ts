// "My calculators": custom calculators kept as notes in a folder of the vault. Each note holds one ```chem-calc
// block with type: custom. They appear in the calculator pickers beside the built-in ones.

import { App, Notice, TFile, normalizePath, parseYaml, stringifyYaml, debounce } from "obsidian";
import type ChemEditPlugin from "./main";
import { blocksOf } from "../chem/block";
import { CustomDef } from "../chem/customcalc";
import { isRecord, str, errMsg } from "../chem/util";

export interface MyCalc { path: string; title: string; desc: string; icon: string; def: CustomDef }

let cache: MyCalc[] = [];

/** The calculators found last time. Safe to call on every render. */
export const myCalcs = (): MyCalc[] => cache;
export const myCalcFolder = (plugin: ChemEditPlugin): string => (plugin.settings.calcFolder || "ChemEdit/Calculators").replace(/^\/|\/$/g, "");

/** The first chem-calc block of a note, when it is a custom calculator. */
export function customOf(text: string): CustomDef | null {
  for (const b of blocksOf(text)) {
    if (!/^`{3,}\s*chem-calc\s*$/.test(b.open.trim())) continue;
    try {
      const v: unknown = parseYaml(b.body);
      if (isRecord(v) && str(v.type) === "custom") return v;
    } catch { /* a note that does not parse is simply not a calculator */ }
  }
  return null;
}

async function scan(plugin: ChemEditPlugin): Promise<void> {
  const dir = myCalcFolder(plugin);
  const files = dir ? plugin.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(dir + "/")) : [];
  const out: MyCalc[] = [];
  for (const f of files) {
    try {
      const def = customOf(await plugin.app.vault.cachedRead(f));
      if (def) out.push({ path: f.path, title: str(def.title) || f.basename, desc: str(def.desc), icon: str(def.icon) || "calculator", def });
    } catch { /* unreadable file: skip it */ }
  }
  out.sort((a, b) => a.title.localeCompare(b.title));
  cache = out;
}

/** Watch the folder: the list is read at start and whenever a note in it changes. */
export function registerMyCalcs(plugin: ChemEditPlugin): void {
  const run = debounce(() => { void scan(plugin); }, 1500, true);
  const mine = (path: string) => { const d = myCalcFolder(plugin); return !!d && path.startsWith(d + "/"); };
  const watch = (f: { path: string }, old?: string) => { if (mine(f.path) || (typeof old === "string" && mine(old))) run(); };
  plugin.registerEvent(plugin.app.vault.on("create", (f) => watch(f)));
  plugin.registerEvent(plugin.app.vault.on("modify", (f) => watch(f)));
  plugin.registerEvent(plugin.app.vault.on("delete", (f) => watch(f)));
  plugin.registerEvent(plugin.app.vault.on("rename", (f, old) => watch(f, old)));
  plugin.app.workspace.onLayoutReady(() => { void scan(plugin); });
}

/** Read the folder again now (after the folder setting changed, or before a picker opens). */
export const refreshMyCalcs = (plugin: ChemEditPlugin): Promise<void> => scan(plugin);

/** The block text of a custom calculator, with the values cleared so it is ready to fill in. */
export function blockOfCustom(def: CustomDef, keepValues = false): string {
  const copy = JSON.parse(JSON.stringify(def)) as CustomDef;
  delete copy.edit; delete copy.steps;
  for (const i of copy.inputs ?? []) {
    if (!keepValues || str(i.v) === "") delete i.v;
    for (const k of ["l", "u", "ph"] as const) if (str(i[k]) === "") delete i[k];
    if (i.t !== "text") delete i.t;
  }
  if (!str(copy.desc)) delete copy.desc;
  if (!str(copy.icon)) delete copy.icon;
  const { type: _t, ...rest } = copy;
  const yaml = stringifyYaml({ type: "custom", ...rest }).replace(/\n$/, "");
  return "```chem-calc\n" + yaml + "\n```\n";
}

/** Save this calculator as a note in the folder, so it shows up in the pickers. Returns the note. */
export async function saveMyCalc(plugin: ChemEditPlugin, def: CustomDef): Promise<TFile | null> {
  const app: App = plugin.app;
  const dir = myCalcFolder(plugin);
  const title = str(def.title).trim() || "My calculator";
  try {
    if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => { /* someone else just made it */ });
    const safe = title.replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim();
    let path = normalizePath(`${dir}/${safe}.md`), k = 2;
    while (app.vault.getAbstractFileByPath(path)) path = normalizePath(`${dir}/${safe} ${k++}.md`);
    const body = `---\ntags: [chemedit-calculator]\n---\n\n# ${title}\n\n${str(def.desc) ? str(def.desc) + "\n\n" : ""}${blockOfCustom(def, true)}`;
    const f = await app.vault.create(path, body);
    await scan(plugin);
    new Notice(`Saved to ${path}. It is now in “Insert calculator”.`);
    return f;
  } catch (e) {
    new Notice(`Could not save the calculator: ${errMsg(e)}`);
    return null;
  }
}
