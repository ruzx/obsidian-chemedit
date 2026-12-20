// "Supporting Information draft": builds an SI note from the experiments of one project (or all completed ones).
import { FuzzySuggestModal, Notice, TFile, normalizePath } from "obsidian";
import type ChemEditPlugin from "./main";
import { parseElnYaml } from "./eln";
import { buildSupportingInfo, type SiExperiment } from "../chem/si";
import { isoDate } from "./dates";

const ALL = "All completed experiments";

async function experiments(plugin: ChemEditPlugin): Promise<Array<SiExperiment & { file: TFile; project: string; status: string }>> {
  const folder = plugin.settings.elnFolder;
  const out: Array<SiExperiment & { file: TFile; project: string; status: string }> = [];
  for (const f of plugin.app.vault.getMarkdownFiles()) {
    if (folder && !f.path.startsWith(folder + "/")) continue;
    const txt = await plugin.app.vault.cachedRead(f);
    const m = /```eln\s*\n([\s\S]*?)\n```/.exec(txt);
    if (!m) continue;
    try {
      const data = parseElnYaml(m[1]);
      out.push({ code: String(data.code ?? f.basename), data, body: txt.slice((m.index ?? 0) + m[0].length), file: f, project: String(data.project ?? "").trim(), status: String(data.status ?? "") });
    } catch { /* not an experiment */ }
  }
  return out.sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

/** Write the SI note for a project ("" = all completed experiments) and open it. */
export async function createSiNote(plugin: ChemEditPlugin, project: string): Promise<TFile | null> {
  const all = await experiments(plugin);
  const list = all.filter((e) => (project ? e.project === project : true) && /complete/i.test(e.status));
  if (!list.length) { new Notice(project ? `No completed experiments in “${project}”` : "No completed experiments yet"); return null; }
  const md = buildSupportingInfo(list, { title: `Supporting Information${project ? ": " + project : ""}`, author: plugin.settings.userName || undefined, date: isoDate() });
  const app = plugin.app;
  if (!app.vault.getAbstractFileByPath("SI")) await app.vault.createFolder("SI").catch(() => {});
  const base = `SI/SI ${project || "all"} ${isoDate()}`.replace(/[\\:*?"<>|#^[\]]/g, "-");
  let path = normalizePath(base + ".md"), n = 2;
  while (app.vault.getAbstractFileByPath(path)) path = normalizePath(`${base} ${n++}.md`);
  const f = await app.vault.create(path, md);
  await app.workspace.getLeaf(false).openFile(f);
  new Notice(`SI draft with ${list.length} experiment${list.length > 1 ? "s" : ""}: fill in the [ ] gaps`);
  return f;
}

export class SiProjectModal extends FuzzySuggestModal<string> {
  private items: string[] = [ALL];
  constructor(private plugin: ChemEditPlugin) { super(plugin.app); this.setPlaceholder("Supporting Information for which project?"); }
  async load() {
    const ps = new Set((await experiments(this.plugin)).map((e) => e.project).filter(Boolean));
    this.items = [...[...ps].sort(), ALL];
    this.open();
  }
  getItems() { return this.items; }
  getItemText(i: string) { return i; }
  onChooseItem(i: string) { void createSiNote(this.plugin, i === ALL ? "" : i); }
}
