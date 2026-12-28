// Files that lie in an experiment's own folder, shown under its table: photos, TLC plates, spectra, tables.
import { MarkdownRenderChild, TAbstractFile, TFile, TFolder, debounce, setIcon } from "obsidian";
import type ChemEditPlugin from "./main";
import { attachMarkdown } from "../attach/inbox";
import { attachKind } from "../attach/view";
import { isFolderNote } from "./eln";
import { insertIntoNote } from "./labbook";

const ICONS: Record<string, string> = { pdf: "file-text", jdx: "activity", dx: "activity", mnova: "activity", xlsx: "table", csv: "table", md: "file-text" };
const FIRST = 24;

/** The experiment's folder: the one of a folder note, or one next to the note with the same name. */
export function ownFolder(note: TFile): TFolder | null {
  if (isFolderNote(note)) return note.parent;
  const f = note.parent?.children.find((c) => c instanceof TFolder && c.name.toLowerCase() === note.basename.toLowerCase());
  return f instanceof TFolder ? f : null;
}
export function filesIn(d: TFolder, note: TFile): TFile[] {
  const out: TFile[] = [];
  for (const c of d.children) if (c instanceof TFolder) out.push(...filesIn(c, note)); else if (c instanceof TFile && c.path !== note.path) out.push(c);
  return out;
}

export class FolderFiles extends MarkdownRenderChild {
  constructor(private plugin: ChemEditPlugin, el: HTMLElement, private note: TFile, private open = { more: false }) { super(el); }
  onload() {
    void this.draw();
    const again = debounce(() => void this.draw(), 400, true);
    const inside = (f: TAbstractFile, old?: string) => { const d = ownFolder(this.note); if (d && [f.path, old ?? ""].some((p) => p.startsWith(d.path + "/") && p !== this.note.path)) again(); };
    this.registerEvent(this.plugin.app.vault.on("create", (f) => inside(f)));
    this.registerEvent(this.plugin.app.vault.on("delete", (f) => inside(f)));
    this.registerEvent(this.plugin.app.vault.on("rename", (f, old) => inside(f, old)));
  }

  private async draw() {
    const el = this.containerEl, app = this.plugin.app, dir = ownFolder(this.note);
    const files = dir ? filesIn(dir, this.note) : [];
    let text = files.length ? await app.vault.cachedRead(this.note) : "";
    // what a note embedded from this folder shows counts as shown
    for (const f of files) if (f.extension === "md" && text.includes(`[[${f.basename}`)) text += await app.vault.cachedRead(f);
    el.empty();
    if (!files.length) return;
    const shown = (f: TFile) => text.includes(f.name) || (f.extension === "md" && text.includes(`[[${f.basename}`));
    files.sort((a, b) => Number(shown(a)) - Number(shown(b)) || b.stat.ctime - a.stat.ctime);
    const missing = files.filter((f) => !shown(f)).length;
    const box = el.createEl("details", { cls: "ce-files" });
    box.open = missing > 0 || this.open.more;
    const sum = box.createEl("summary");
    sum.createSpan({ cls: "ce-proc-title", text: `Files in this experiment's folder (${files.length})` });
    sum.createSpan({ cls: "ce-proc-note", text: missing ? `${missing} not in the note yet` : "all are in the note" });
    const grid = box.createDiv({ cls: "ce-files-grid" });
    for (const f of files.slice(0, this.open.more ? files.length : FIRST)) {
      const card = grid.createDiv({ cls: "ce-files-card" + (shown(f) ? "" : " is-new") });
      const a = card.createEl("button", { cls: "ce-files-open", attr: { "aria-label": `Open ${f.name}` } });
      if (attachKind(f.name) === "image") { const im = a.createEl("img", { attr: { loading: "lazy", alt: f.basename } }); im.src = app.vault.getResourcePath(f); }
      else setIcon(a.createSpan({ cls: "ce-files-icon" }), ICONS[f.extension.toLowerCase()] ?? "file");
      a.createSpan({ cls: "ce-files-name", text: f.name });
      a.onclick = () => void app.workspace.getLeaf("tab").openFile(f);
      if (shown(f)) continue;
      const image = attachKind(f.name) === "image";
      card.createEl("button", { cls: "ce-files-add", text: "Add to note" }).onclick = async () => {
        await insertIntoNote(app, this.note, f.extension === "md" ? `![[${f.basename}]]` : attachMarkdown(f.name), image && !this.locked() ? "experimental" : "analytical", { date: true });
        void this.draw();
      };
    }
    if (files.length > FIRST && !this.open.more) box.createEl("button", { text: `Show all ${files.length}` }).onclick = () => { this.open.more = true; void this.draw(); };
  }
  private locked() { return !!this.containerEl.closest(".is-locked"); }
}
