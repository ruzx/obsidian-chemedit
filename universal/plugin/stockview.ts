// Stock lists: a CSV, Excel or DataWarrior file in the inventory (or library) folder, shown and searched as one table.
// The file stays as it is; no note is made per bottle unless you ask for one.
import { Component, FileView, Menu, Notice, TFile, WorkspaceLeaf, normalizePath, setIcon, stringifyYaml } from "obsidian";
import type ChemEditPlugin from "./main";
import { readStock, searchStock, stockDoc, stockProps, stockReagents, stockSmiles, STOCK_EXT, type StockList, type StockRow } from "../chem/stock";
import { parseLabQuery, type StructMode } from "../chem/search";
import type { ChemDoc } from "../chem/model";
import type { Reagent } from "../chem/reagents";
import { setSvg } from "../render/dom";
import { errMsg } from "../chem/util";
import { askConfirm } from "./attachments";
import { ensureFolder } from "./photocode";
import { isoDate } from "./dates";

export const STOCK_VIEW = "chemedit-stock-view";
type StockPage = "inventory" | "compounds";
const FOLDER: Record<StockPage, string> = { inventory: "Inventory", compounds: "Library" };
export const stockFolder = (plugin: ChemEditPlugin, page: StockPage) => (plugin.settings.labFolders?.[page] ?? FOLDER[page]).replace(/^\/|\/$/g, "");

/** The list files of a folder. */
export function stockFiles(plugin: ChemEditPlugin, page: StockPage, folder = stockFolder(plugin, page)): TFile[] {
  if (plugin.settings.stockLists === false || !folder) return [];
  return plugin.app.vault.getFiles().filter((f) => STOCK_EXT.test(f.name) && !/\.txt$/i.test(f.name) && f.path.startsWith(folder + "/")).sort((a, b) => a.path.localeCompare(b.path));
}

const read = new Map<string, { stamp: string; list: Promise<StockList>; reagents?: Reagent[] }>();
/** Each file is read once, and again only after it has changed. */
export function loadStock(plugin: ChemEditPlugin, f: TFile): Promise<StockList> {
  const stamp = `${f.stat.mtime}/${f.stat.size}`, was = read.get(f.path);
  if (was?.stamp === stamp) return was.list;
  const list = plugin.app.vault.readBinary(f).then((d) => readStock(f.name, d));
  read.set(f.path, { stamp, list });
  list.catch(() => { read.delete(f.path); });
  return list;
}

/** What the lists add to the suggestions in an experiment. */
export async function stockSuggestions(plugin: ChemEditPlugin): Promise<Reagent[]> {
  const out: Reagent[] = [];
  for (const page of ["inventory", "compounds"] as const) for (const f of stockFiles(plugin, page)) {
    try {
      const l = await loadStock(plugin, f), e = read.get(f.path);
      const r = e?.reagents ?? stockReagents(l).map((x) => (page === "compounds" ? Object.defineProperty(x, "src", { value: "Library", enumerable: true }) : x));
      if (e) e.reagents = r;
      out.push(...r);
    } catch { /* the table itself says what is wrong with the file */ }
  }
  return out;
}

const STEP = 60;

/** Search box, drawn structure, place filter and table for one list. */
export class StockPanel extends Component {
  private q = ""; private struct: ChemDoc | null = null; private mode: StructMode = "substructure"; private place = "";
  private run = 0; private seen: IntersectionObserver | null = null;
  constructor(private plugin: ChemEditPlugin, private host: HTMLElement, private file: TFile, start: { q?: string; struct?: ChemDoc | null; draw?: boolean } = {}) {
    super();
    this.q = start.q ?? ""; this.struct = start.struct ?? null; this.askNow = !!start.draw;
  }
  private askNow: boolean;
  onload() {
    this.registerEvent(this.plugin.app.vault.on("modify", (f) => { if (f.path === this.file.path) void this.draw(); }));
    void this.draw();
  }
  onunload() { this.run++; this.seen?.disconnect(); this.host.empty(); }

  private async draw() {
    const host = this.host, mine = ++this.run;
    host.empty(); host.addClass("ce-stock");
    const wait = host.createDiv({ cls: "ce-lab-muted", text: `Reading ${this.file.name}…` });
    let list: StockList;
    try { list = await loadStock(this.plugin, this.file); }
    catch (e) { if (mine === this.run) wait.setText(`⚠ ${this.file.name} could not be read: ${errMsg(e)}`); return; }
    if (mine !== this.run) return;
    wait.remove();
    if (!list.rows.length) { host.createDiv({ cls: "ce-lab-empty", text: "This file has no rows." }); return; }

    const bar = host.createDiv({ cls: "ce-lab-gsearchbar" });
    setIcon(bar.createSpan({ cls: "ce-lab-gsearchicon" }), "search");
    const inp = bar.createEl("input", { type: "search", cls: "ce-lab-gsearchin", value: this.q, attr: { placeholder: list.structures ? "Name, CAS, barcode, SMILES, formula (C9H8O4) or mass (180.16)" : "Name, CAS, barcode or any other word", "aria-label": "Search this list" } });
    const chip = bar.createDiv({ cls: "ce-lab-gquery" });
    let drawBtn: HTMLButtonElement | null = null;
    if (list.structures) {
      drawBtn = bar.createEl("button", { cls: "ce-lab-quickbtn mod-cta" });
      setIcon(drawBtn.createSpan(), "hexagon"); drawBtn.createSpan({ text: "Search by structure" });
      const mode = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "Structure match" } });
      mode.createEl("option", { value: "substructure", text: "Contains it" }); mode.createEl("option", { value: "exact", text: "Exactly it" }); mode.createEl("option", { value: "similar", text: "Similar to it" });
      mode.value = this.mode;
      mode.onchange = () => { this.mode = mode.value as StructMode; void go(); };
    }
    if (list.places.length > 1) {
      const sel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": "Room" } });
      sel.createEl("option", { value: "", text: "All rooms" });
      for (const p of list.places) sel.createEl("option", { value: p, text: p });
      sel.value = list.places.includes(this.place) ? this.place : (this.place = "");
      sel.onchange = () => { this.place = sel.value; void go(); };
    }
    const count = host.createDiv({ cls: "ce-lab-muted ce-stock-count", attr: { "aria-live": "polite" } });
    const body = host.createDiv();

    const go = async () => {
      const n = ++this.run;
      chip.empty(); chip.toggleClass("is-empty", !this.struct);
      if (this.struct) {
        try { setSvg(chip.createDiv({ cls: "ce-lab-gqsvg" }), this.plugin.svgFor(this.struct, { maxHeight: 34, padding: 2 })); } catch { /* the search still works */ }
        const x = chip.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Clear structure" } }); setIcon(x, "x");
        x.onclick = () => { this.struct = null; void go(); };
      }
      const q = parseLabQuery(this.q, this.struct);
      const late = window.setTimeout(() => { if (n === this.run) count.setText("Searching…"); }, 150);
      const t = await searchStock(list, q, this.mode, { place: this.place, stop: () => n !== this.run, pause: () => new Promise((r) => { window.setTimeout(r, 0); }) });
      window.clearTimeout(late);
      if (!t || n !== this.run) return;
      const all = !q.words.length && !q.struct && !q.pattern && !this.place;
      count.setText(all ? `${list.rows.length} entries, ${list.structures} with a structure`
        : `${t.rows.length} of ${list.rows.length} entries${t.kind ? ` · ${t.compounds} compounds · by ${t.kind === "exact" ? "exact structure" : t.kind === "similar" ? "similarity, the most similar first" : t.kind === "pattern" ? "SMARTS pattern" : t.kind}` : ""}${t.unreadable ? ` · ${t.unreadable} structures could not be read` : ""}${q.problem ? ` · ${q.problem}` : ""}`);
      this.table(body, list, t.rows);
    };
    let timer = 0;
    inp.oninput = () => { this.q = inp.value; window.clearTimeout(timer); timer = window.setTimeout(() => void go(), 180); };
    const ask = () => this.plugin.openEditor(this.struct, (r) => { this.struct = r.doc.atoms.length ? r.doc : null; void go(); }, { title: "Structure to search for", saveLabel: "Search" });
    if (drawBtn) drawBtn.onclick = ask;
    void go();
    if (this.askNow) { this.askNow = false; if (drawBtn) ask(); }
  }

  private table(body: HTMLElement, list: StockList, rows: StockRow[]) {
    body.empty(); this.seen?.disconnect();
    if (!rows.length) { body.createDiv({ cls: "ce-lab-empty", text: "Nothing found." }); return; }
    const win = body.ownerDocument.defaultView ?? window, drawn = new WeakMap<Element, StockRow>();
    this.seen = new win.IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) {
      const s = e.target as HTMLElement, r = drawn.get(s); this.seen?.unobserve(s);
      const d = r ? stockDoc(r) : null;
      if (d) try { setSvg(s, this.plugin.svgFor(d, { maxHeight: 54, padding: 2 })); continue; } catch { /* below */ }
      s.addClass("is-error"); s.setText("not readable");
    } }, { rootMargin: "300px" });
    const has = (f: (r: StockRow) => string) => rows.some((r) => f(r));
    const cols: Array<[string, (r: StockRow) => string]> = ([["CAS", (r) => r.cas], ["Formula · MW", (r) => { const p = stockProps(r); return p ? `${p.formula} · ${p.mw.toFixed(2)}` : r.mw ? r.mw.toFixed(2) : ""; }], ["Amount", (r) => r.amount], ["Location", (r) => r.location], ["Barcode", (r) => r.barcode]] as Array<[string, (r: StockRow) => string]>).filter(([l, f]) => l === "Formula · MW" ? list.structures || has((r) => (r.mw ? "1" : "")) : has(f));
    // a list with other columns (a DataWarrior file, say) shows its own first ones
    if (cols.length < 3) for (let k = 0; k < list.columns.length && cols.length < 6; k++) { const at = k; if (list.columns[k] && !rows.every((r) => !r.cells[at] || r.cells[at] === r.name || r.cells[at] === r.smiles)) cols.push([list.columns[k], (r) => (r.cells[at] ?? "").slice(0, 80)]); }
    const t = body.createDiv({ cls: "ce-lab-tablewrap" }).createEl("table", { cls: "ce-lab-table" });
    const hr = t.createEl("thead").createEl("tr"), named = has((r) => r.name);
    if (list.structures) hr.createEl("th", { text: "Structure" });
    if (named) hr.createEl("th", { text: "Name" });
    for (const [l] of cols) hr.createEl("th", { text: l });
    const tb = t.createEl("tbody"), more = body.createEl("button", { cls: "ce-lab-more" });
    let at = 0;
    const span = cols.length + (list.structures ? 1 : 0) + (named ? 1 : 0);
    const add = () => {
      for (const r of rows.slice(at, at + STEP)) {
        const tr = tb.createEl("tr", { attr: { tabindex: "0", "aria-expanded": "false" } });
        if (list.structures) {
          const s = tr.createEl("td", { cls: "ce-lab-tdstruct" }).createDiv({ cls: "ce-lab-struct" });
          if (r.smiles || r.code) { drawn.set(s, r); this.seen?.observe(s); } else { s.addClass("is-empty"); setIcon(s, "hexagon"); }
        }
        if (named) tr.createEl("td", { cls: "ce-lab-strong", text: r.name });
        for (const [, f] of cols) tr.createEl("td", { text: f(r) });
        const flip = () => {
          const nx = tr.nextElementSibling;
          if (nx?.classList.contains("ce-stock-detail")) { nx.remove(); tr.setAttribute("aria-expanded", "false"); return; }
          const d = createEl("tr", { cls: "ce-stock-detail" }); tr.after(d); tr.setAttribute("aria-expanded", "true");
          this.detail(d.createEl("td", { attr: { colspan: String(span) } }), list, r);
        };
        tr.onclick = flip;
        tr.onkeydown = (e) => { if (e.key === "Enter" && e.target === tr) flip(); };
      }
      at += STEP;
      more.toggleClass("ce-hidden", at >= rows.length);
      more.setText(`Show ${Math.min(STEP, rows.length - at)} more (${Math.max(0, rows.length - at)} left)`);
    };
    more.onclick = add;
    add();
  }

  private detail(el: HTMLElement, list: StockList, r: StockRow) {
    const g = el.createDiv({ cls: "ce-stock-fields" });
    list.columns.forEach((c, k) => { const v = r.cells[k]; if (v) { g.createSpan({ cls: "ce-lab-muted", text: c || `Column ${k + 1}` }); g.createSpan({ cls: v === r.smiles ? "ce-lab-smiles" : "", text: v }); } });
    const acts = el.createDiv({ cls: "ce-lab-quick" });
    const b = (icon: string, l: string, fn: () => void) => { const x = acts.createEl("button", { cls: "ce-lab-quickbtn" }); setIcon(x.createSpan(), icon); x.createSpan({ text: l }); x.onclick = fn; };
    const smi = stockSmiles(r);
    if (smi) {
      b("copy", "Copy SMILES", () => { void navigator.clipboard.writeText(smi).then(() => new Notice("SMILES copied")); });
      b("flask-conical", "New experiment with it", () => this.plugin.newExperiment(undefined, { reactants: [{ name: r.name, smiles: smi, ...(r.cas ? { cas: r.cas } : {}), eq: 1, is_limiting: true }], products: [] }));
      b("search", "Other bottles of it", () => { const d = stockDoc(r); if (!d) return; this.struct = d; this.mode = "exact"; this.q = ""; void this.draw(); });
    }
    b("file-plus", "Make a note for it", () => { void this.note(r, smi); });
  }

  private async note(r: StockRow, smiles: string) {
    const app = this.plugin.app, dir = normalizePath(stockFolder(this.plugin, "inventory") || "Inventory");
    await ensureFolder(app, dir);
    const base = `${r.name || "Item"}${r.barcode ? ` (${r.barcode})` : ""}`.replace(/[\\/:*?"<>|#^[\]]/g, "-").slice(0, 120);
    const path = normalizePath(`${dir}/${base}.md`), old = app.vault.getAbstractFileByPath(path);
    const fm: Record<string, unknown> = { tags: ["inventory"], name: r.name };
    for (const [k, v] of [["cas", r.cas], ["smiles", smiles], ["mw", r.mw], ["amount", r.amount], ["location", r.location], ["barcode", r.barcode], ["lot", r.lot]] as const) if (v) fm[k] = v;
    fm.list = `[[${this.file.path}]]`; fm.imported = isoDate();
    const f = old instanceof TFile ? old : await app.vault.create(path, `---\n${stringifyYaml(fm)}---\n`);
    await app.workspace.getLeaf("tab").openFile(f);
  }
}

/** Copy a list from this device into the folder. A file of the same name is replaced only after asking. */
export function addStockFile(plugin: ChemEditPlugin, page: StockPage, done: (f: TFile) => void): void {
  const inp = createEl("input", { type: "file", attr: { accept: ".csv,.tsv,.dwar,.xlsx,.xlsm" } });
  inp.onchange = async () => {
    const file = inp.files?.[0];
    if (!file) return;
    try {
      const data = await file.arrayBuffer(), list = await readStock(file.name, data);
      if (!list.rows.length) { new Notice(`${file.name} has no rows`); return; }
      const dir = normalizePath(stockFolder(plugin, page) || FOLDER[page]);
      await ensureFolder(plugin.app, dir);
      const path = normalizePath(`${dir}/${file.name.replace(/[\\/:*?"<>|#^[\]]/g, "-")}`), old = plugin.app.vault.getAbstractFileByPath(path);
      if (old instanceof TFile) {
        if (!(await askConfirm(plugin.app, `Replace the list ${old.name} with this newer file?`, "Replace"))) return;
        await plugin.app.vault.modifyBinary(old, data);
        done(old);
      } else done(await plugin.app.vault.createBinary(path, data));
      new Notice(`${file.name}: ${list.rows.length} entries, ${list.structures} with a structure`);
    } catch (e) { new Notice(`Could not read ${file.name}: ${errMsg(e)}`); }
  };
  inp.click();
}

/** A .dwar file (or any other list) in a tab of its own. */
export class StockFileView extends FileView {
  private panel: StockPanel | null = null;
  constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); }
  getViewType() { return STOCK_VIEW; }
  getDisplayText() { return this.file?.basename ?? "Compound list"; }
  getIcon() { return "table"; }
  canAcceptExtension(ext: string) { return STOCK_EXT.test("." + ext); }
  onLoadFile(file: TFile): Promise<void> {
    if (this.panel) this.removeChild(this.panel);
    this.panel = this.addChild(new StockPanel(this.plugin, this.contentEl.createDiv(), file));
    return Promise.resolve();
  }
  onUnloadFile(): Promise<void> {
    if (this.panel) this.removeChild(this.panel);
    this.panel = null; this.contentEl.empty();
    return Promise.resolve();
  }
}
export function stockMenu(plugin: ChemEditPlugin, menu: Menu, file: unknown) {
  if (plugin.settings.stockLists !== false && file instanceof TFile && STOCK_EXT.test(file.name)) menu.addItem((i) => i.setTitle("Open as compound list (search by structure)").setIcon("table").onClick(() => {
    void plugin.app.workspace.getLeaf("tab").setViewState({ type: STOCK_VIEW, active: true, state: { file: file.path } });
  }));
}

/** One line per list with its number of hits, for the search over the whole lab. */
export async function stockSummary(plugin: ChemEditPlugin, el: HTMLElement, text: string, struct: ChemDoc | null, mode: StructMode, open: (page: StockPage, f: TFile) => void) {
  const q = parseLabQuery(text, struct);
  if (!q.words.length && !q.struct && !q.pattern) return;
  for (const page of ["inventory", "compounds"] as const) for (const f of stockFiles(plugin, page)) {
    let hits;
    try { hits = await searchStock(await loadStock(plugin, f), q, mode, { stop: () => !el.isConnected, pause: () => new Promise((r) => { window.setTimeout(r, 0); }) }); } catch { continue; }
    if (!hits || !el.isConnected) return;
    if (!hits.rows.length) continue;
    const row = el.createDiv({ cls: "ce-lab-recent" });
    setIcon(row.createDiv({ cls: "ce-stock-icon" }), "table");
    const tx = row.createDiv({ cls: "ce-lab-recentt" });
    tx.createDiv({ cls: "ce-lab-strong", text: `${f.name}: ${hits.rows.length} ${hits.rows.length === 1 ? "entry" : "entries"}` });
    tx.createDiv({ cls: "ce-lab-muted ce-lab-ellipsis", text: [...new Set(hits.rows.slice(0, 12).map((r) => r.name))].slice(0, 4).join(", ") });
    row.onclick = () => open(page, f);
  }
}
