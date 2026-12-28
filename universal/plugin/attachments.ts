// Attachments in experiment notes (Obsidian side): ```chem-attach blocks and ![[x.jdx / x.xlsx / x.csv]] embeds
// (reading view) show spectra and tables; "Attach" on the lab book saves files next to the experiment;
// images can be annotated (a new PNG is saved, the original is kept).
import { App, FuzzySuggestModal, MarkdownPostProcessorContext, MarkdownRenderChild, Modal, Notice, TFile, normalizePath } from "obsidian";
import type ChemEditPlugin from "./main";
import { renderAttachment, attachKind, type AttachActions } from "../attach/view";
import { codeNumbersIn, parseAttachBlock, attachMarkdown, matchExperiment, splitEmbed, parseEmbedSize } from "../attach/inbox";
import { mountAnnotator, type Annotator } from "../attach/annotate";
import { mediaFolderFor } from "./eln";
import { ensureFolder, placeFor } from "./photocode";
import { StockPanel } from "./stockview";
import { insertIntoNote, pictureFolder, type ElnCtx, type SectionKey } from "./labbook";

/** Open with the computer's own program (Excel, a PDF reader …): Obsidian's own command for this. */
export function openExternally(app: App, file: TFile) {
  const a = app as unknown as { openWithDefaultApp?: (path: string) => void };
  if (a.openWithDefaultApp) a.openWithDefaultApp(file.path);
  else new Notice("Opening files in other programs is not available here");
}

function actionsFor(plugin: ChemEditPlugin, file: TFile, sourcePath: string): AttachActions {
  return {
    open: () => openExternally(plugin.app, file),
    annotate: attachKind(file.name) === "image" ? () => new AnnotateModal(plugin.app, file, sourcePath).open() : undefined,
    copied: (m) => new Notice(m + ". Paste it into Excel."),
  };
}

export class AttachBlock extends MarkdownRenderChild {
  constructor(private plugin: ChemEditPlugin, el: HTMLElement, private src: string, private ctx: MarkdownPostProcessorContext) { super(el); }
  onload() { void this.draw(); }
  private async draw() {
    const o = parseAttachBlock(this.src);
    const f = this.plugin.app.metadataCache.getFirstLinkpathDest(o.file, this.ctx.sourcePath);
    if (!f) { this.containerEl.createDiv({ cls: "ce-nmr-err", text: `chem-attach: “${o.file}” not found` }); return; }
    const data = await this.plugin.app.vault.readBinary(f);
    await renderAttachment(this.containerEl.createDiv(), f.name, data, actionsFor(this.plugin, f, this.ctx.sourcePath), { caption: o.caption, height: o.height, width: o.width });
    this.registerEvent(this.plugin.app.vault.on("modify", (m) => { if (m.path === f.path) { this.containerEl.empty(); void this.draw(); } }));
  }
}

/** A DataWarrior file inside a note. */
class StockEmbed extends MarkdownRenderChild {
  constructor(el: HTMLElement, private plugin: ChemEditPlugin, private file: TFile) { super(el); }
  onload() { this.addChild(new StockPanel(this.plugin, this.containerEl.createDiv(), this.file)); }
}

/** Reading view: ![[x.jdx]], ![[x.xlsx]], ![[x.csv]] embeds that Obsidian cannot show by itself. */
export function upgradeEmbeds(plugin: ChemEditPlugin, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
  for (const em of Array.from(el.querySelectorAll<HTMLElement>(".internal-embed[src]"))) {
    const src = em.getAttribute("src") ?? "";
    const link = splitEmbed(src);
    if (!/\.(jdx|dx|jcamp|xlsx|xlsm|csv|tsv|dwar|mnova|spc)$/i.test(link.file)) continue;
    // ChemSpec shows these itself, with more tools
    if (/\.(mnova|spc)$/i.test(link.file) && (plugin.app as unknown as { plugins?: { enabledPlugins?: Set<string> } }).plugins?.enabledPlugins?.has("chemspec")) continue;
    const f = plugin.app.metadataCache.getFirstLinkpathDest(link.file, ctx.sourcePath);
    if (!f) continue;
    const size = { ...parseEmbedSize(em.getAttribute("alt")), ...link };
    const host = createDiv({ cls: "ce-attach-embed" });
    em.replaceWith(host);
    if (f.extension.toLowerCase() === "dwar") { ctx.addChild(new StockEmbed(host, plugin, f)); continue; }
    void plugin.app.vault.readBinary(f).then((d) => renderAttachment(host, f.name, d, actionsFor(plugin, f, ctx.sourcePath), { width: size.width, height: size.height }));
  }
}

/** Lab-book "Attach": choose files, keep them with the experiment, show them in Analytical Data. */
export function attachToExperiment(lc: ElnCtx, section: SectionKey = "analytical") {
  const inp = createEl("input", { type: "file", attr: { multiple: "" } });
  inp.onchange = async () => {
    const files = Array.from(inp.files ?? []);
    if (!files.length) return;
    const app = lc.plugin.app;
    const dir = pictureFolder(lc);
    if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
    const parts: string[] = [];
    for (const file of files) {
      try {
        const name = file.name.replace(/[\\/:*?"<>|#^[\]]/g, "-");
        const dot = name.lastIndexOf(".");
        let path = normalizePath(`${dir ? dir + "/" : ""}${name}`), n = 1;
        while (app.vault.getAbstractFileByPath(path)) path = normalizePath(`${dir ? dir + "/" : ""}${dot > 0 ? `${name.slice(0, dot)}-${n++}${name.slice(dot)}` : `${name}-${n++}`}`);
        const f = await app.vault.createBinary(path, await file.arrayBuffer());
        parts.push(attachMarkdown(f.name));
      } catch (e) { new Notice(`Could not attach ${file.name}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    if (parts.length) await insertIntoNote(app, lc.file, parts.join("\n\n"), section, { date: true });
  };
  inp.click();
}

/** Draw on a copy of an image (arrows, circles, numbered spots, text). Saves NAME-annotated.png next to it. */
export class AnnotateModal extends Modal {
  private ann: Annotator | null = null;
  constructor(app: App, private file: TFile, private sourcePath?: string, private onSaved?: (f: TFile) => void) { super(app); }
  onOpen() { void this.build(); }
  private async build() {
    this.modalEl.addClass("ce-annotate-modal");
    this.titleEl.setText(`Annotate ${this.file.name} (the original is kept)`);
    const host = this.contentEl.createDiv();
    const blob = new Blob([await this.app.vault.readBinary(this.file)]);
    this.ann = await mountAnnotator(host, blob, (label) => askText(this.app, label));
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const ok = row.createEl("button", { text: "Save annotated copy", cls: "mod-cta" });
    ok.onclick = () => { void this.save(); };
  }
  private async save() {
    if (!this.ann?.changed()) { this.close(); return; }
    const data = await (await this.ann.toBlob()).arrayBuffer();
    const dir = this.file.parent && this.file.parent.path !== "/" ? this.file.parent.path + "/" : "";
    let path = normalizePath(`${dir}${this.file.basename}-annotated.png`), n = 1;
    while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${dir}${this.file.basename}-annotated-${n++}.png`);
    const f = await this.app.vault.createBinary(path, data);
    // put the new image right after the original in the note it was opened from
    const note = this.sourcePath ? this.app.vault.getAbstractFileByPath(this.sourcePath) : null;
    if (note instanceof TFile && note.extension === "md") {
      await this.app.vault.process(note, (t) => {
        const re = new RegExp(`!\\[\\[${this.file.name.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}(\\|[^\\]]*)?\\]\\]`);
        const m = re.exec(t);
        return m ? t.slice(0, m.index + m[0].length) + `\n![[${f.name}]]` + t.slice(m.index + m[0].length) : t + `\n![[${f.name}]]\n`;
      });
      new Notice(`Saved ${f.name} and added it to the note`);
    } else {
      await navigator.clipboard.writeText(`![[${f.name}]]`).catch(() => {});
      new Notice(`Saved ${f.name}; its link is on the clipboard`);
    }
    this.onSaved?.(f);
    this.close();
  }
  onClose() { this.ann?.destroy(); this.contentEl.empty(); }
}

/** A one-line text prompt as an Obsidian modal; resolves null when closed without OK. */
export function askText(app: App, label: string, initial = ""): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const m = new (class extends Modal {
      onOpen() {
        this.titleEl.setText(label);
        const inp = this.contentEl.createEl("input", { type: "text", value: initial, cls: "ce-full-width" });
        const row = this.contentEl.createDiv({ cls: "modal-button-container" });
        row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
        const go = () => { done = true; resolve(inp.value); this.close(); };
        row.createEl("button", { text: "OK", cls: "mod-cta" }).onclick = go;
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
        window.setTimeout(() => inp.focus(), 20);
      }
      onClose() { this.contentEl.empty(); if (!done) resolve(null); }
    })(app);
    m.open();
  });
}

/** Yes/no question as an Obsidian modal. */
export function askConfirm(app: App, message: string, yes = "OK"): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const m = new (class extends Modal {
      onOpen() {
        this.contentEl.createEl("p", { text: message });
        const row = this.contentEl.createDiv({ cls: "modal-button-container" });
        row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
        row.createEl("button", { text: yes, cls: "mod-cta" }).onclick = () => { done = true; resolve(true); this.close(); };
      }
      onClose() { this.contentEl.empty(); if (!done) resolve(false); }
    })(app);
    m.open();
  });
}

// ---------------------------------------------------------------- inbox and quick photo
/** Experiment notes (in the ELN folder or tagged #experiment) with their code: the eln code, else the file name. */
export function experimentNotes(plugin: ChemEditPlugin): Array<{ code: string; file: TFile; status: string }> {
  const folder = plugin.settings.elnFolder;
  const out: Array<{ code: string; file: TFile; status: string }> = [];
  for (const f of plugin.app.vault.getMarkdownFiles()) {
    const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
    const tags: unknown = fm?.tags;
    const tagged = (Array.isArray(tags) ? (tags as unknown[]) : typeof tags === "string" ? tags.split(/[\s,]+/) : []).some((t) => String(t).replace(/^#/, "") === "experiment");
    if (!(folder && f.path.startsWith(folder + "/")) && !tagged) continue;
    out.push({ code: String(fm?.code ?? f.basename), file: f, status: String(fm?.status ?? "") });
  }
  return out;
}

/**
 * Move inbox files whose name holds an experiment code (EXP-450_1H.jdx, "IMG EXP450.jpg") into that experiment
 * (its own folder, or the photo folder) and show them in the note. With one folder per experiment, files of an
 * experiment that has no note yet wait in its folder. Notes (.md) and files without a code stay.
 */
export async function fileInbox(plugin: ChemEditPlugin, quiet = false): Promise<number> {
  const app = plugin.app;
  const dir = (plugin.settings.elnInboxFolder || "").replace(/^\/|\/$/g, "");
  if (!dir) return 0;
  const files = app.vault.getFiles().filter((f) => f.parent?.path === dir && f.extension !== "md");
  if (!files.length) return 0;
  const exps = experimentNotes(plugin);
  const prefix = plugin.settings.elnPrefix || "EXP";
  const byNote = new Map<TFile, string[]>();
  let waiting = 0;
  for (const f of files) {
    const hit = matchExperiment(f.name, prefix, exps);
    if (!hit) {
      const n = plugin.settings.elnFolderNotes ? codeNumbersIn(f.name, prefix)[0] : undefined, p = n === undefined ? null : placeFor(plugin, `${prefix}${n}`);
      if (!p || p.note) continue;
      await ensureFolder(app, p.folder);
      if (app.vault.getAbstractFileByPath(`${p.folder}/${f.name}`)) continue;
      try { await app.fileManager.renameFile(f, `${p.folder}/${f.name}`); waiting++; } catch { /* stays in the inbox */ }
      continue;
    }
    const target = mediaFolderFor(hit.file, plugin.settings.elnMediaFolder);
    if (target && !app.vault.getAbstractFileByPath(target)) await app.vault.createFolder(target).catch(() => {});
    let path = normalizePath(`${target ? target + "/" : ""}${f.name}`), n = 1;
    while (app.vault.getAbstractFileByPath(path)) path = normalizePath(`${target ? target + "/" : ""}${f.basename}-${n++}.${f.extension}`);
    try { await app.fileManager.renameFile(f, path); } catch { continue; }
    (byNote.get(hit.file) ?? byNote.set(hit.file, []).get(hit.file)!).push(path.split("/").pop()!);
  }
  let count = 0;
  for (const [note, names] of byNote) {
    const imgs = names.filter((x) => attachKind(x) === "image"), rest = names.filter((x) => attachKind(x) !== "image");
    if (imgs.length) await insertIntoNote(app, note, imgs.map((x) => attachMarkdown(x, "from the inbox")).join("\n\n"), "experimental", { date: true });
    if (rest.length) await insertIntoNote(app, note, rest.map((x) => attachMarkdown(x)).join("\n\n"), "analytical", { date: true });
    count += names.length;
  }
  if (waiting) new Notice(`Moved ${waiting} file${waiting > 1 ? "s" : ""} into folders of experiments that have no note yet`);
  if (count || (!quiet && !waiting)) new Notice(count ? `Filed ${count} file${count > 1 ? "s" : ""} from ${dir} into ${byNote.size} experiment${byNote.size > 1 ? "s" : ""}` : `Nothing to file in ${dir} (no file name with an experiment code)`);
  return count + waiting;
}

/** Pick an experiment (in progress first), then the usual photo dialog. */
export class PhotoToExperimentModal extends FuzzySuggestModal<{ code: string; file: TFile; status: string }> {
  constructor(private plugin: ChemEditPlugin, private run: (f: TFile) => void) { super(plugin.app); this.setPlaceholder("Photo for which experiment?"); }
  getItems() {
    const rank = (s: string) => (/running|work|purif/i.test(s) ? 0 : /planned/i.test(s) ? 1 : 2);
    return experimentNotes(this.plugin).sort((a, b) => rank(a.status) - rank(b.status) || b.file.stat.mtime - a.file.stat.mtime);
  }
  getItemText(i: { code: string; file: TFile; status: string }) { return `${i.code}${i.status ? " · " + i.status : ""}`; }
  onChooseItem(i: { code: string; file: TFile; status: string }) { this.run(i.file); }
}
