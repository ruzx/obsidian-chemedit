// "Lab photo": take a picture with a paper that shows the experiment code (RS253); the picture goes to that
// experiment. When the experiment has no note yet, its folder is made and the pictures wait there.
import { App, Modal, Notice, TFile, TFolder, normalizePath, setIcon } from "obsidian";
import type ChemEditPlugin from "./main";
import { calculateEln } from "../chem/eln";
import { codeNumbersIn, formatCode, lastNumber, matchExperiment } from "../attach/inbox";
import { readCodes, type CodeHit } from "../attach/ocr";
import { errMsg } from "../chem/util";
import { experimentNotes } from "./attachments";
import { isFolderNote, mediaFolderFor } from "./eln";
import { ElnCtx, chips, compressImage, elnCtxForFile, fileStamp, insertIntoNote, label, loadImage, nowHM, pickImage, saveBinary } from "./labbook";
import { TlcModal } from "./tlc";

export interface Place { code: string; note: TFile | null; folder: string; folderExists: boolean }

/** Note that keeps the captions and Rf values of pictures taken before the experiment has its own note. */
export const waitingName = (code: string) => `Photos ${code}`;

function elnFolders(app: App, root: string): TFolder[] {
  return app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && (!root || f.path.startsWith(root + "/")));
}

/** Where pictures of an experiment belong. The code may be typed loosely: "253", "rs 253", "RS253". null = no code. */
export function placeFor(plugin: ChemEditPlugin, typed: string): Place | null {
  const app = plugin.app, root = plugin.settings.elnFolder.replace(/^\/|\/$/g, ""), prefix = plugin.settings.elnPrefix || "EXP";
  const raw = typed.trim().replace(/[\\/:*?"<>|#^[\]]/g, "-");
  if (!raw) return null;
  const notes = experimentNotes(plugin), folders = elnFolders(app, root).map((f) => ({ code: f.name, folder: f }));
  const names = [...notes.map((n) => n.code), ...folders.map((f) => f.code)];
  const n = /^\d+$/.test(raw) ? parseInt(raw) : codeNumbersIn(raw, prefix)[0];
  const same = (x: { code: string }) => x.code.toLowerCase() === raw.toLowerCase();
  const as = n === undefined ? raw : `${prefix}${n}`;
  const note = notes.find(same) ?? matchExperiment(as, prefix, notes), dir = folders.find(same) ?? matchExperiment(as, prefix, folders);
  if (note) {
    const own = isFolderNote(note.file) || !dir;
    const folder = own ? mediaFolderFor(note.file, plugin.settings.elnMediaFolder) : dir.folder.path;
    return { code: note.code, note: note.file, folder, folderExists: true };
  }
  if (dir) return { code: dir.code, note: null, folder: dir.folder.path, folderExists: true };
  const code = n === undefined ? raw : formatCode(n, prefix, names);
  return { code, note: null, folder: normalizePath(root ? `${root}/${code}` : code), folderExists: false };
}

/** Make a folder and the folders above it. */
export async function ensureFolder(app: App, path: string) {
  let at = "";
  for (const part of normalizePath(path).split("/")) {
    at = at ? `${at}/${part}` : part;
    if (part && !app.vault.getAbstractFileByPath(at)) await app.vault.createFolder(at).catch(() => {});
  }
}

/** What the photo and TLC dialogs need: the experiment note, or the waiting note in the experiment's folder. */
async function contextFor(plugin: ChemEditPlugin, p: Place): Promise<ElnCtx> {
  if (p.note) return { ...(await elnCtxForFile(plugin, p.note)), folder: p.folder };
  await ensureFolder(plugin.app, p.folder);
  const path = normalizePath(`${p.folder}/${waitingName(p.code)}.md`), old = plugin.app.vault.getAbstractFileByPath(path);
  const file = old instanceof TFile ? old : await plugin.app.vault.create(path, `Pictures taken before ${p.code} had a note. They appear in the experiment when it is created.\n`);
  const data = { code: p.code, reactants: [], products: [] };
  return { plugin, file, data, calc: calculateEln(data), folder: p.folder };
}

type Kind = "photo" | "tlc";
/** The experiment of the last picture, offered for the next one. */
let last: { code: string; at: number } | null = null;

export class LabPhotoModal extends Modal {
  private photo: File | null = null;
  private code = "";
  private caption = "";
  private source: "read" | "typed" | "" = "";
  private reading = false;
  private sure = false;
  private hits: CodeHit[] = [];
  private turn = 0;
  constructor(private plugin: ChemEditPlugin, private kind: Kind = "photo") { super(plugin.app); }

  private get prefix() { return this.plugin.settings.elnPrefix || "EXP"; }
  private get canRead() { return this.plugin.settings.elnPhotoOcr !== false; }

  onOpen() { this.modalEl.addClass("ce-lb-modal"); this.draw(); }
  onClose() { this.turn++; this.contentEl.empty(); }

  private draw() {
    const c = this.contentEl, example = this.example();
    c.empty();
    this.titleEl.setText(this.kind === "tlc" ? "TLC photo" : "Lab photo");
    chips(c, ["Photo", "TLC plate"], (v) => { this.kind = v === "Photo" ? "photo" : "tlc"; this.draw(); }, { selected: this.kind === "tlc" ? "TLC plate" : "Photo" });
    if (!this.photo) {
      c.createDiv({ cls: "ce-lb-hint", text: this.canRead ? `Put a piece of paper with the code (for example ${example}) next to it. ChemEdit reads the code and puts the picture in that experiment's folder.` : "Take the picture, then say which experiment it belongs to." });
      const row = c.createDiv({ cls: "ce-lb-buttons" });
      row.createEl("button", { text: "📷 Take photo", cls: "mod-cta" }).onclick = () => void this.take(true);
      row.createEl("button", { text: "🖼 Choose image" }).onclick = () => void this.take(false);
      return;
    }
    const im = c.createDiv({ cls: "ce-lb-photo" }).createEl("img");
    im.src = URL.createObjectURL(this.photo);
    im.onload = () => URL.revokeObjectURL(im.src);

    label(c, "Which experiment?");
    const inp = c.createEl("input", { type: "text", cls: "ce-lb-wide ce-photo-code", value: this.code, placeholder: this.reading ? "Reading the code…" : example, attr: { "aria-label": "Experiment code", autocapitalize: "characters", autocomplete: "off" } });
    const say = c.createDiv({ cls: "ce-photo-say" });
    const others = this.choices();
    if (others.length) chips(c, others, (v) => { inp.value = v; this.typed(v); show(); });
    if (this.kind === "photo") {
      label(c, "Caption (optional)");
      const cap = c.createEl("input", { type: "text", cls: "ce-lb-wide", value: this.caption, placeholder: "e.g. reaction mixture after 2 h" });
      cap.oninput = () => { this.caption = cap.value; };
      chips(c, ["reaction set-up", "colour change", "crude product", "after work-up", "pure product", "crystals"], (v) => { cap.value = cap.value ? `${cap.value}, ${v}` : v; this.caption = cap.value; });
    }
    const row = c.createDiv({ cls: "ce-lb-buttons" });
    row.createEl("button", { text: "Another picture" }).onclick = () => { this.photo = null; this.turn++; this.draw(); };
    const go = row.createEl("button", { cls: "mod-cta" });
    go.onclick = () => void this.save();
    const show = () => {
      const p = placeFor(this.plugin, this.code);
      go.disabled = !p;
      go.setText(this.kind === "tlc" ? "Next: mark the spots" : p ? `Save to ${p.code}` : "Save");
      say.empty();
      const line = (icon: string, text: string, cls = "") => { const l = say.createDiv({ cls }); setIcon(l.createSpan({ cls: "ce-photo-icon" }), icon); l.createSpan({ text }); };
      if (this.reading) line("scan-text", "Reading the code from the photo…");
      else if (this.source === "read") line(this.sure ? "scan-text" : "alert-triangle", this.sure ? "Read from the photo. Please check it." : "Hard to read, this is a guess. Please check it.", this.sure ? "" : "ce-photo-warn");
      else if (!this.code && this.canRead) line("scan-text", "No code found in the photo. Type it or pick one.");
      if (!p) return;
      const top = this.highest(), n = codeNumbersIn(p.code, this.prefix)[0] ?? 0;
      if (p.note) line("file-text", `Goes into the note ${p.note.basename}${p.folder ? `, file in ${p.folder}` : ""}`);
      else line("folder", `${p.folderExists ? `Goes to the folder ${p.folder}` : `Makes the folder ${p.folder}`}. ${p.code} has no note yet: the picture will be in it when you create the experiment.`);
      if (!p.note && !p.folderExists && top && n > top + 20) line("alert-triangle", `Your newest experiment is number ${top}. Is ${p.code} right?`, "ce-photo-warn");
    };
    inp.oninput = () => { this.typed(inp.value); show(); };
    inp.onkeydown = (e) => { if (e.key === "Enter" && !go.disabled) { e.preventDefault(); void this.save(); } };
    show();
  }

  private typed(v: string) { this.code = v; this.source = "typed"; this.reading = false; }
  private names() { return [...experimentNotes(this.plugin).map((e) => e.code), ...elnFolders(this.app, this.plugin.settings.elnFolder).map((f) => f.name)]; }
  private highest() { return lastNumber(this.names(), this.prefix); }
  private example() { const n = this.names(); return formatCode(lastNumber(n, this.prefix) || 1, this.prefix, n); }

  /** One tap instead of typing: other readings, the last picture's experiment, what is running now. */
  private choices(): string[] {
    const names = this.names(), out = this.hits.map((h) => formatCode(h.number, this.prefix, names));
    if (last && Date.now() - last.at < 3600e3) out.push(last.code);
    const active = experimentNotes(this.plugin).filter((e) => /running|work|purif/i.test(e.status)).sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
    out.push(...active.slice(0, 5).map((e) => e.code));
    return [...new Set(out)].filter((x) => x !== this.code).slice(0, 7);
  }

  private async take(camera: boolean) {
    const f = await pickImage(camera);
    if (!f) return;
    this.photo = f; this.code = ""; this.source = ""; this.hits = [];
    const mine = ++this.turn;
    this.reading = this.canRead;
    this.draw();
    if (!this.reading) return;
    let hits: CodeHit[] = [];
    try { hits = await readPhoto(f, this.prefix); } catch { /* the code can be typed */ }
    if (mine !== this.turn || !this.reading) return; // another picture, or the user typed first
    this.reading = false;
    const names = this.names(), known = new Set(names.flatMap((n) => codeNumbersIn(n, this.prefix))), top = lastNumber(names, this.prefix);
    // a number that exists, or comes next, is more likely than one that is far away
    const likely = (h: CodeHit) => h.score + (known.has(h.number) ? 0.12 : h.number > top && h.number <= top + 3 ? 0.1 : 0);
    this.hits = hits.sort((a, b) => likely(b) - likely(a));
    // in tests with made-up photos 97 of 100 readings above these limits were right, and most wrong ones were below
    this.sure = this.hits.length > 0 && this.hits[0].score >= 0.8 && this.hits.every((h, i) => !i || this.hits[0].score - h.score > 0.04);
    if (this.hits.length) { this.code = formatCode(this.hits[0].number, this.prefix, names); this.source = "read"; }
    this.draw();
  }

  private async save() {
    const p = placeFor(this.plugin, this.code), f = this.photo;
    if (!p || !f) return;
    this.turn++;
    try {
      const ctx = await contextFor(this.plugin, p);
      last = { code: p.code, at: Date.now() };
      if (this.kind === "tlc") { this.close(); new TlcModal(ctx, undefined, f).open(); return; }
      const blob = await compressImage(f, this.plugin.settings.photoMaxPx || 1600);
      const saved = await saveBinary(this.app, p.folder, `Photo_${p.code.replace(/\s/g, "_")}_${fileStamp()}.jpg`, blob);
      await insertIntoNote(this.app, ctx.file, `![[${saved.name}|320]]\n*${nowHM()}${this.caption ? " — " + this.caption : ""}*`, "experimental", { date: true });
      new Notice(`Saved in ${p.folder || "the vault"}`);
      this.close();
    } catch (e) { new Notice(`Could not save the photo: ${errMsg(e)}`); }
  }
}

/** Read the code in a photo. Nothing leaves the device. */
async function readPhoto(f: Blob, prefix: string): Promise<CodeHit[]> {
  const im = await loadImage(f), k = Math.min(1, 1400 / Math.max(im.naturalWidth, im.naturalHeight)), c = createEl("canvas");
  c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  const g = c.getContext("2d")!;
  g.drawImage(im, 0, 0, c.width, c.height);
  URL.revokeObjectURL(im.src);
  return readCodes(g.getImageData(0, 0, c.width, c.height), prefix, 5, () => new Promise((ok) => window.setTimeout(ok, 0)));
}
