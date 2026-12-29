// Dated copies of all experiments, made on their own when that is switched on. Each copy is an open export (.eln, a ZIP)
// with the original notes and files, so it can be opened without ChemEdit or Obsidian.
import { Notice, Platform, TFile, TFolder, normalizePath } from "obsidian";
import type ChemEditPlugin from "./main";
import { allExperiments, packEln } from "./openexport";
import { saveBinary } from "./labbook";
import { logError } from "./feedback";
import { nowHM, isoDate } from "./dates";
import { errMsg, str } from "../chem/util";
import { sha256 } from "../chem/timestamp";
import { zipEntries } from "../spec/mnova";
import { due, surplus, stampOf } from "../chem/backupplan";

export const BACKUPS = { off: "Off", day: "Once a day", week: "Once a week" };
const FOLDER = "ChemEdit backups", KEEP = 5;
const running = new WeakSet<ChemEditPlugin>();

const folderOf = (plugin: ChemEditPlugin) => normalizePath(str(plugin.settings.backupFolder).trim() || FOLDER);
export function backupsOf(plugin: ChemEditPlugin): TFile[] {
  const dir = plugin.app.vault.getAbstractFileByPath(folderOf(plugin));
  return dir instanceof TFolder ? dir.children.filter((f): f is TFile => f instanceof TFile && stampOf(f.name) !== null).sort((a, b) => a.name.localeCompare(b.name)) : [];
}

/** Write one backup, read it back, and only then move the oldest ones to the trash. */
export async function backupNow(plugin: ChemEditPlugin, quiet = false): Promise<TFile | null> {
  if (running.has(plugin)) return null;
  running.add(plugin);
  const wait = quiet ? null : new Notice("Backing up your experiments…", 0);
  try {
    const notes = await allExperiments(plugin), name = `ChemEdit backup ${isoDate()} ${nowHM().replace(":", "")}.eln`;
    const p = notes.length ? await packEln(plugin, notes, name) : null;
    if (!p) { if (!quiet) new Notice("No experiment table found"); return null; }
    const f = await saveBinary(plugin.app, folderOf(plugin), name, new Blob([p.data as Uint8Array<ArrayBuffer>], { type: "application/vnd.eln+zip" }));
    const back = await plugin.app.vault.readBinary(f);
    if (await sha256(new Uint8Array(back)) !== await sha256(p.data) || zipEntries(back).length < p.count) throw new Error("the saved file is not the same as what was written");
    for (const old of surplus(backupsOf(plugin).map((x) => x.name), KEEP)) { const o = plugin.app.vault.getAbstractFileByPath(`${folderOf(plugin)}/${old}`); if (o instanceof TFile) await plugin.app.fileManager.trashFile(o); }
    if (!quiet) new Notice(`Saved ${f.path}`, 10000);
    return f;
  } catch (e) { logError("backup", e); new Notice(`The backup of your experiments failed: ${errMsg(e)}`, 15000); return null; }
  finally { wait?.hide(); running.delete(plugin); }
}

/** Called after the start and once an hour: a backup when it is time and an experiment changed since the last one. */
export async function backupIfDue(plugin: ChemEditPlugin) {
  const every = plugin.settings.backupEvery;
  if (Platform.isMobile || (every !== "day" && every !== "week")) return;
  const last = backupsOf(plugin).pop(), before = last ? stampOf(last.name) : null, now = Date.now();
  if (!due(every, before, Infinity, now)) return; // too early: no need to look at the notes
  const changed = (await allExperiments(plugin)).reduce((t, f) => Math.max(t, f.stat.mtime), 0);
  if (due(every, before, changed, now)) await backupNow(plugin, true);
}
