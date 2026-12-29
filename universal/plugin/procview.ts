// The procedure under the ELN table: ordinary prose whose names, amounts and conditions come from the table.
// It is written in a dialog that shows the same values, so nobody has to read or type placeholders.
import { Menu, Modal, Notice, TFile } from "obsidian";
import type ChemEditPlugin from "./main";
import type { ElnCalc, ElnData } from "../chem/eln";
import { Part, Piece, Target, draft, escapeText, fromLabBook, plain, resolve, targets, token, unused } from "../chem/procedure";
import { procedureProse, sectionText } from "../chem/si";
import { str } from "../chem/util";
import { PHRASES, chips, insertIntoNote, label, reagentPhrase } from "./labbook";

interface Ctx { file: TFile; locked: boolean; commit: (text: string) => Promise<void> }

/** Text that was open when the dialog was closed without saving, by note. */
const drafts = new Map<string, string>();
const folded = new Set<string>();

const PART_NAMES: Array<[Part, string]> = [["all", "Name with amounts"], ["name", "Name only"], ["mass", "Mass"], ["mmol", "Amount (mmol)"], ["equiv", "Equivalents"], ["volume", "Volume"], ["yield", "Yield"]];
const partsFor = (t: Target | undefined) => PART_NAMES.filter(([p]) => (t?.type === "product" ? !["equiv", "volume"].includes(p) : p !== "yield"));
const cls = (p: Piece) => "ce-proc-v" + (p.kind === "value" ? "" : ` is-${p.kind}`);
const tip = (p: Piece) => (p.kind === "lost" ? "This compound is no longer in the table" : p.kind === "gap" ? "Still empty in the table" : "From the table");

export function procedurePanel(plugin: ChemEditPlugin, box: HTMLElement, d: ElnData, calc: ElnCalc, ctx: Ctx) {
  const saved = str(d.procedure).trim(), text = saved || draft(d, calc);
  if (!text) return;
  const pieces = resolve(text, d, calc);
  const host = box.createEl("details", { cls: "ce-proc" });
  host.open = !folded.has(ctx.file.path);
  host.ontoggle = () => { if (host.open) folded.delete(ctx.file.path); else folded.add(ctx.file.path); };
  const sum = host.createEl("summary");
  sum.createSpan({ cls: "ce-proc-title", text: "Procedure" });
  sum.createSpan({ cls: "ce-proc-note", text: saved ? "Coloured values follow the table" : "Written from the table. Edit it to add what you did." });
  const p = host.createDiv({ cls: "ce-proc-text" });
  for (const x of pieces) {
    if (x.kind === "text") { p.appendText(x.text); continue; }
    const s = p.createSpan({ cls: cls(x), text: x.text, attr: { "aria-label": tip(x) } });
    const row = x.target && x.target.type !== "condition" ? box.querySelector<HTMLElement>(`tr[data-src="${x.target.type}${x.target.index}"]`) : null;
    if (!row) continue;
    s.onmouseenter = () => row.addClass("ce-proc-src");
    s.onmouseleave = () => row.removeClass("ce-proc-src");
    s.onclick = () => row.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  const left = saved ? unused(pieces, calc) : [];
  if (left.length) host.createDiv({ cls: "ce-proc-left", text: `In the table but not in the text: ${left.map((t) => t.key).join(", ")}` });
  const bar = host.createDiv({ cls: "ce-eln-bar" });
  const btn = (name: string, fn: (e: MouseEvent) => void) => { bar.createEl("button", { text: name }).onclick = fn; };
  if (!ctx.locked) btn("Edit text", () => new ProcedureModal(plugin, d, calc, ctx, text).open());
  btn("Copy", () => void navigator.clipboard.writeText(plain(pieces)).then(() => {
    const open = pieces.filter((x) => x.kind !== "value" && x.kind !== "text").length;
    new Notice(open ? `Copied. ${open} gap${open > 1 ? "s" : ""} in [ ] to fill in.` : "Procedure copied");
  }));
  if (!ctx.locked) btn("Copy into the lab book", () => void insertIntoNote(plugin.app, ctx.file, plain(pieces), "experimental"));
}

class ProcedureModal extends Modal {
  private box!: HTMLElement;
  private caret: Range | null = null;
  private start = "";
  private kept = false;
  private pop: HTMLElement | null = null;
  private hits: Target[] = [];
  private at = 0;
  constructor(private plugin: ChemEditPlugin, private d: ElnData, private calc: ElnCalc, private ctx: Ctx, private text: string) { super(plugin.app); }

  onOpen() {
    this.modalEl.addClass("ce-lb-modal");
    this.titleEl.setText("Procedure");
    const c = this.contentEl;
    c.createDiv({ cls: "ce-proc-note", text: "Write as usual. Type @ or use a button to put in a compound or condition; it then follows the table. Click a coloured value to choose what it shows." });
    this.box = c.createDiv({ cls: "ce-proc-edit", attr: { contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Procedure text", spellcheck: "true" } });
    const old = drafts.get(this.ctx.file.path);
    drafts.delete(this.ctx.file.path);
    this.start = this.text;
    this.show(old ?? this.text);
    if (old !== undefined) c.createDiv({ cls: "ce-proc-note", text: "This is your unsaved text from before." });
    this.listen();

    const ins = c.createDiv({ cls: "ce-proc-insert" });
    label(ins, "Put in from the table");
    const list = targets(this.d, this.calc);
    chips(ins, list.map((t) => (t.type === "condition" ? t.key[0].toUpperCase() + t.key.slice(1) : t.key)), (_v, el) => this.insert(list[Array.from(el.parentElement!.children).indexOf(el)]));
    const ph = c.createEl("details", { cls: "ce-proc-phrases" });
    ph.createEl("summary", { text: "Phrases" });
    chips(ph, [...PHRASES.experimental, ...PHRASES.workup], (v) => this.put(this.box.ownerDocument.createTextNode(v)));

    const foot = c.createDiv({ cls: "ce-lb-buttons" });
    const again = foot.createEl("button", { text: "Start again from…" });
    again.onclick = (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("The table").onClick(() => this.show(draft(this.d, this.calc))));
      m.addItem((i) => i.setTitle("My lab book notes").onClick(() => void this.fromNotes()));
      m.showAtMouseEvent(e);
    };
    const no = foot.createEl("button", { text: "Cancel" });
    no.onclick = () => { this.kept = true; this.close(); };
    const ok = foot.createEl("button", { text: "Save", cls: "mod-cta" });
    ok.onclick = async () => {
      const t = this.read().trim();
      // text that is still the automatic one stays automatic, so later rows appear in it by themselves
      this.kept = true;
      this.close();
      await this.ctx.commit(t === draft(this.d, this.calc) ? "" : t);
    };
  }

  onClose() {
    this.closeList();
    const t = this.read();
    if (!this.kept && t !== this.start) { drafts.set(this.ctx.file.path, t); new Notice("Not saved. Your text is kept until Obsidian closes: use “Edit text” to go on."); }
    this.contentEl.empty();
  }

  private async fromNotes() {
    const body = (await this.plugin.app.vault.cachedRead(this.ctx.file)).replace(/^```eln[ \t]*\r?\n[\s\S]*?^```/m, "");
    const prose = [/experimental|procedure/i, /work-?up|purification/i].map((re) => procedureProse(sectionText(body, re))).filter(Boolean).join("\n");
    if (!prose) { new Notice("There is no text under Experimental or Work-up yet"); return; }
    this.show(fromLabBook(prose, this.calc, reagentPhrase));
  }

  // ---------------------------------------------------------------- text <-> note

  private chip(ref: string, part: Part): HTMLElement {
    const doc = this.box.ownerDocument, s = doc.body.createSpan(); s.remove();
    const draw = (now: Part) => {
      const p = resolve(token(ref, now), this.d, this.calc)[0];
      s.className = cls(p); s.textContent = p.text; s.dataset.ref = ref; s.dataset.part = now;
      s.setAttribute("aria-label", tip(p));
      return p;
    };
    const target = draw(part).target;
    s.contentEditable = "false";
    s.onclick = (e) => {
      e.preventDefault();
      const m = new Menu();
      if (target && target.type !== "condition") for (const [k, name] of partsFor(target)) m.addItem((i) => i.setTitle(name).setChecked(s.dataset.part === k).onClick(() => { draw(k); this.behind(s); }));
      m.addItem((i) => i.setTitle("Turn into plain text").setIcon("text-cursor").onClick(() => s.replaceWith(doc.createTextNode(s.textContent ?? ""))));
      m.addItem((i) => i.setTitle("Remove").setIcon("trash").onClick(() => s.remove()));
      m.showAtMouseEvent(e);
    };
    return s;
  }

  private show(template: string) {
    this.box.empty();
    this.caret = null;
    for (const p of resolve(template, this.d, this.calc)) this.box.append(p.kind === "text" ? p.text : this.chip(p.ref!, p.part ?? "all"));
  }

  private read(): string {
    const walk = (n: Node): string => {
      if (n.nodeType === Node.TEXT_NODE) return escapeText(n.textContent ?? "");
      if (n.nodeType !== Node.ELEMENT_NODE) return "";
      const el = n as HTMLElement;
      if (el.dataset.ref) return token(el.dataset.ref, el.dataset.part as Part);
      if (el.tagName === "BR") return "\n";
      const inner = Array.from(n.childNodes).map(walk).join("");
      return /^(DIV|P)$/.test(el.tagName) ? "\n" + inner : inner;
    };
    return Array.from(this.box.childNodes).map(walk).join("").replace(/\u200b/g, "").replace(/\u00a0/g, " ").replace(/`{3,}/g, "").replace(/\n{3,}/g, "\n\n");
  }

  // ---------------------------------------------------------------- typing

  private listen() {
    const doc = this.box.ownerDocument, keep = () => {
      const s = doc.getSelection();
      if (s?.rangeCount && this.box.contains(s.getRangeAt(0).startContainer)) this.caret = s.getRangeAt(0).cloneRange();
    };
    this.box.addEventListener("keyup", keep);
    this.box.addEventListener("mouseup", keep);
    this.box.addEventListener("input", () => { keep(); this.suggest(); });
    this.box.addEventListener("blur", () => this.closeList());
    this.box.addEventListener("paste", (e) => { e.preventDefault(); this.put(doc.createTextNode(e.clipboardData?.getData("text/plain").replace(/\r/g, "") ?? "")); });
    this.box.addEventListener("drop", (e) => e.preventDefault());
    this.box.addEventListener("keydown", (e) => {
      if (this.pop && ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        if (e.key === "Escape") this.closeList();
        else if (e.key.startsWith("Arrow")) this.mark((this.at + (e.key === "ArrowDown" ? 1 : -1) + this.hits.length) % this.hits.length);
        else this.pick(this.hits[this.at]);
      } else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); this.put(doc.createTextNode("\n")); }
    });
  }

  /** Cursor behind a node, so that typing goes on there. */
  private behind(node: Node) {
    const doc = this.box.ownerDocument, sel = doc.getSelection();
    // the cursor needs a character to stand on after a value or a line break at the very end
    if (!node.nextSibling || !(node.nextSibling.textContent ?? "")) node.parentNode!.insertBefore(doc.createTextNode("\u200b"), node.nextSibling);
    const r = doc.createRange();
    r.setStartAfter(node); r.collapse(true);
    this.box.focus();
    sel?.removeAllRanges(); sel?.addRange(r);
    this.caret = r.cloneRange();
  }

  /** Put something at the cursor (or at the end) and leave the cursor behind it. */
  private put(node: Node) {
    const doc = this.box.ownerDocument;
    let r = this.caret && this.box.contains(this.caret.startContainer) ? this.caret : null;
    if (!r) { r = doc.createRange(); r.selectNodeContents(this.box); r.collapse(false); }
    r.deleteContents();
    r.insertNode(node);
    this.behind(node);
  }

  private insert(t: Target) {
    const r = this.caret, before = r && r.startContainer.nodeType === Node.TEXT_NODE ? (r.startContainer.textContent ?? "").slice(0, r.startOffset).replace(/\u200b/g, "") : r ? "" : this.box.textContent ?? "";
    if (before && !/[\s(\-–]$/.test(before)) this.put(this.box.ownerDocument.createTextNode(" "));
    this.put(this.chip(t.key, "all"));
  }

  /** "@" and the start of a name before the cursor */
  private query(): { range: Range; text: string } | null {
    const r = this.caret;
    if (!r || !r.collapsed || r.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const m = /@([^@\n]{0,40})$/.exec((r.startContainer.textContent ?? "").slice(0, r.startOffset));
    if (!m) return null;
    const q = r.cloneRange();
    q.setStart(r.startContainer, r.startOffset - m[0].length);
    return { range: q, text: m[1].toLowerCase() };
  }

  private suggest() {
    this.closeList();
    const q = this.query();
    if (!q) return;
    this.hits = targets(this.d, this.calc).filter((t) => t.key.toLowerCase().includes(q.text)).slice(0, 12);
    if (!this.hits.length) return;
    const doc = this.box.ownerDocument, win = doc.defaultView ?? window;
    this.pop = doc.body.createDiv({ cls: "ce-eln-suggest ce-proc-suggest", attr: { role: "listbox" } });
    for (const t of this.hits) {
      const o = this.pop.createDiv({ cls: "ce-eln-sugg", attr: { role: "option" } });
      o.createDiv({ cls: "ce-eln-suggname", text: t.key });
      o.createDiv({ cls: "ce-eln-suggsub", text: resolve(token(t.key), this.d, this.calc)[0].text });
      o.addEventListener("mousedown", (e) => { e.preventDefault(); this.pick(t); });
    }
    this.mark(0);
    const b = q.range.getBoundingClientRect(), h = this.pop.offsetHeight;
    this.pop.setCssStyles({ left: `${Math.max(4, Math.min(b.left, win.innerWidth - this.pop.offsetWidth - 4))}px`, top: `${b.bottom + h + 8 > win.innerHeight ? Math.max(4, b.top - h - 4) : b.bottom + 4}px` });
  }

  private mark(i: number) {
    this.at = i;
    Array.from(this.pop?.children ?? []).forEach((c, k) => { c.classList.toggle("is-selected", k === i); c.setAttribute("aria-selected", String(k === i)); if (k === i) c.scrollIntoView({ block: "nearest" }); });
  }

  private pick(t: Target) {
    const q = this.query();
    this.closeList();
    if (q) this.caret = q.range;
    this.put(this.chip(t.key, "all"));
  }

  private closeList() { this.pop?.remove(); this.pop = null; }
}
