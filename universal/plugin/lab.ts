// ChemEdit Lab — one workspace view with a sidebar, like a standalone LIMS/ELN:
// Overview · Experiments · Compounds · Inventory · Orders · Equipment · Protocols · Analytics · Gallery · Calculators.
// Records are ordinary Markdown notes with YAML front matter (folder or tag), so everything stays in the vault.

import { UNITS_BLOCK } from "../units/block";
import { SavedView, rowPasses, yieldColor, newViewId } from "../chem/views";
import { App, Component, FuzzySuggestModal, ItemView, Menu, Modal, Notice, Setting, TFile, WorkspaceLeaf, ViewStateResult, debounce, setIcon, stringifyYaml, normalizePath, MarkdownView } from "obsidian";
import { tDate } from "../i18n/i18n";
import type ChemEditPlugin from "./main";
import { parseElnYaml, updateElnInFile, STATUSES, PromptModal } from "./eln";
import { lookupCas } from "./names";
import { searchVault, VaultHit, type VaultQuery } from "./vaultsearch";
import { parseSmarts } from "../chem/smarts";
import { askConfirm } from "./attachments";
import { StockPanel, addStockFile, stockFiles, stockSummary, loadStock, stockSuggestions } from "./stockview";
import { openFeedback, logError } from "./feedback";
import { nmrBlock } from "./nmrview";
import { SYNTH_PLAN_EXAMPLE } from "./synthplan";
import { calculateEln, ElnData, ElnCalc, fmtMass } from "../chem/eln";
import { parseAny, docToSmiles, formatForExtension } from "../chem/index";
import { computeProperties, substructureMatch } from "../chem/props";
import { CALCS, CALC_BY_ID } from "../chem/calcs";
import { stripCarbonHydrogens, type ChemDoc } from "../chem/model";
import { SynthesisMap } from "./synthmap";
import { calcBlock } from "./calcview";
import { myCalcs, refreshMyCalcs } from "./mycalcs";
import { setSvg } from "../render/dom";
import { str, isRecord } from "../chem/util";
import { isoDate, longDate, inYears } from "./dates";
import { pageShown } from "./simple";
import type { Format } from "../chem/index";

export const LAB_VIEW = "chemedit-lab";
export type PageId = "overview" | "experiments" | "board" | "synthesis" | "compounds" | "inventory" | "orders" | "equipment" | "protocols" | "analytics" | "gallery" | "calculators";

interface MField { k: string; l: string; t?: "text" | "num" | "date" | "select" | "smiles"; opts?: string[]; col?: boolean; ph?: string }
/** Front matter of a record note. */
export type Fm = Record<string, unknown>;
interface MAction { l: string; icon: string; when: (fm: Fm) => boolean; run: (fm: Fm, ctx: ActCtx) => void | Promise<void>; fm?: boolean }
interface ActCtx { plugin: ChemEditPlugin; user: string; today: string; rec: Rec; view: LabCore }
interface ModuleDef {
  id: PageId; title: string; sub: string; icon: string; folder: string; tags: string[]; newLabel: string;
  statuses?: string[]; fields: MField[]; structure?: boolean; actions?: MAction[];
  alert?: (fm: Fm, today: string) => string | null; body: (fm: Fm) => string;
}
export interface Rec { file: TFile; fm: Fm; title: string; status: string; smiles: string; search: string; module: PageId }

const today = () => isoDate();
const daysBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;
const hasTag = (fm: Fm | null | undefined, tags: string[]) => { const t = fm?.tags; const arr: unknown[] = Array.isArray(t) ? t : typeof t === "string" ? t.split(/[\s,]+/) : []; return arr.some((x) => tags.includes(str(x).replace(/^#/, "").toLowerCase())); };

/** Record action: fill in a missing CAS number. */
const FIND_CAS: MAction = { l: "Find CAS number online", icon: "search", when: (fm) => !fm.cas && !!(fm.smiles || fm.name), run: async (fm, c) => {
  const cas = await lookupCas({ name: str(fm.name), smiles: str(fm.smiles) });
  if (!cas) { new Notice("No CAS number found"); return; }
  await c.plugin.app.fileManager.processFrontMatter(c.rec.file, (x: Fm) => { x.cas = cas; });
  new Notice(`CAS ${cas} (PubChem). Please check it against the bottle.`);
} };

export const MODULES: ModuleDef[] = [
  {
    id: "compounds", title: "Compounds", sub: "Reference structures, building blocks and your products", icon: "hexagon", folder: "Library", tags: ["library", "compound"], newLabel: "Add compound", structure: true,
    fields: [{ k: "name", l: "Name", col: true }, { k: "smiles", l: "Structure (SMILES)", t: "smiles" }, { k: "code", l: "Code", col: true, ph: "RS-012" }, { k: "cas", l: "CAS", col: true }, { k: "project", l: "Project", col: true }, { k: "notes", l: "Notes" }],
    actions: [
      { l: "Copy SMILES", icon: "copy", when: (fm) => !!fm.smiles, run: async (fm) => { await navigator.clipboard.writeText(str(fm.smiles)); new Notice("SMILES copied"); } },
      FIND_CAS,
      { l: "Add to inventory", icon: "package-plus", when: () => true, run: (fm, c) => c.view.newRecord("inventory", { name: fm.name, smiles: fm.smiles, cas: fm.cas }) },
    ],
    body: (fm) => `# ${str(fm.name)}\n\n\`\`\`smiles\n${str(fm.smiles)}\n\`\`\`\n\n## Properties & data\n\n\n## Used in\n\n`,
  },
  {
    id: "inventory", title: "Inventory", sub: "Reagents, stock levels, locations and expiry", icon: "package", folder: "Inventory", tags: ["inventory"], newLabel: "Add item", structure: true,
    statuses: ["Available", "Low", "Empty", "Checked out"],
    fields: [{ k: "name", l: "Name", col: true }, { k: "smiles", l: "Structure (SMILES)", t: "smiles" }, { k: "cas", l: "CAS", col: true }, { k: "supplier", l: "Supplier", col: true }, { k: "catalog", l: "Catalog #" }, { k: "lot", l: "Lot" }, { k: "location", l: "Location", col: true, ph: "Cabinet B / shelf 2" }, { k: "amount", l: "Amount", col: true, ph: "25 g" }, { k: "purity", l: "Purity", ph: "98%" }, { k: "expiry", l: "Expiry", t: "date" }, { k: "hazards", l: "Hazards (GHS)", ph: "H225, H314" }],
    actions: [
      { l: "Check out", icon: "log-out", when: (fm) => (fm.status ?? "Available") !== "Checked out", fm: true, run: (fm, c) => { fm.status = "Checked out"; fm.checked_out_by = c.user; fm.last_updated = c.today; } },
      { l: "Return", icon: "log-in", when: (fm) => fm.status === "Checked out", fm: true, run: (fm, c) => { fm.status = "Available"; fm.checked_out_by = ""; fm.last_updated = c.today; } },
      { l: "Mark low", icon: "battery-low", when: (fm) => fm.status !== "Low", fm: true, run: (fm, c) => { fm.status = "Low"; fm.last_updated = c.today; } },
      { l: "Find structure online (CAS/name)", icon: "search", when: (fm) => !fm.smiles, run: async (fm, c) => { const s = await c.plugin.resolveName(str(fm.cas) || str(fm.name)); if (!s) { new Notice("Not found"); return; } await c.plugin.app.fileManager.processFrontMatter(c.rec.file, (x: Fm) => { x.smiles = s; const p = propsOf(s); if (p && !x.mw) x.mw = +p.mw.toFixed(3); }); new Notice("Structure added"); } },
      FIND_CAS,
      { l: "Reorder", icon: "shopping-cart", when: () => true, run: (fm, c) => c.view.newRecord("orders", { name: fm.name, supplier: fm.supplier, catalog: fm.catalog, type: "Chemical", amount: fm.amount }) },
    ],
    alert: (fm, t) => fm.status === "Empty" ? "Empty — reorder" : fm.status === "Low" ? "Low stock" : fm.expiry && daysBetween(t, str(fm.expiry)) < 0 ? "Expired" : fm.expiry && daysBetween(t, str(fm.expiry)) < 30 ? "Expires soon" : null,
    body: (fm) => `# ${str(fm.name)}\n\n\`\`\`smiles\n${str(fm.smiles)}\n\`\`\`\n\n## Safety\n- Hazards: ${str(fm.hazards)}\n- SDS: \n\n## Usage log\n- ${today()}: added to inventory\n`,
  },
  {
    id: "orders", title: "Orders", sub: "Requests, purchases and deliveries", icon: "shopping-cart", folder: "Orders", tags: ["order"], newLabel: "New request",
    statuses: ["Planned", "Ordered", "Received", "Cancelled"],
    fields: [{ k: "name", l: "Item", col: true }, { k: "type", l: "Type", t: "select", opts: ["Chemical", "Consumable", "Equipment"], col: true }, { k: "supplier", l: "Supplier", col: true }, { k: "catalog", l: "Catalog #", col: true }, { k: "amount", l: "Amount", col: true }, { k: "price", l: "Price", col: true }, { k: "requester", l: "Requester" }, { k: "project", l: "Project / grant" }],
    actions: [
      { l: "Mark ordered", icon: "send", when: (fm) => (fm.status ?? "Planned") === "Planned", fm: true, run: (fm, c) => { fm.status = "Ordered"; fm.order_date = c.today; } },
      { l: "Mark received", icon: "package-check", when: (fm) => fm.status === "Ordered", fm: true, run: (fm, c) => { fm.status = "Received"; fm.receive_date = c.today; } },
      { l: "Add to inventory", icon: "package-plus", when: (fm) => fm.status === "Received" && (fm.type ?? "Chemical") === "Chemical", run: (fm, c) => c.view.newRecord("inventory", { name: fm.name, supplier: fm.supplier, catalog: fm.catalog, amount: fm.amount }) },
    ],
    alert: (fm, t) => fm.status === "Ordered" && fm.order_date && daysBetween(str(fm.order_date), t) > 21 ? "Ordered > 3 weeks ago" : null,
    body: (fm) => `# ${str(fm.name)}\n\n## Quote / links\n- \n\n## Notes\n- Why is this needed?\n`,
  },
  {
    id: "equipment", title: "Equipment", sub: "Instruments, bookings and maintenance", icon: "microscope", folder: "Equipment", tags: ["equipment"], newLabel: "Add instrument",
    statuses: ["Available", "In use", "Maintenance"],
    fields: [{ k: "name", l: "Instrument", col: true }, { k: "location", l: "Location", col: true }, { k: "contact", l: "Responsible", col: true }, { k: "next_maintenance", l: "Next maintenance", t: "date", col: true }, { k: "manual", l: "Manual link" }],
    actions: [
      { l: "Book", icon: "calendar-plus", when: (fm) => (fm.status ?? "Available") === "Available", fm: true, run: (fm, c) => { fm.status = "In use"; fm.booked_by = c.user; fm.booked_at = c.today; } },
      { l: "Release", icon: "calendar-check", when: (fm) => fm.status === "In use", fm: true, run: (fm) => { fm.status = "Available"; fm.booked_by = ""; } },
      { l: "Maintenance", icon: "wrench", when: (fm) => fm.status !== "Maintenance", fm: true, run: (fm) => { fm.status = "Maintenance"; } },
      { l: "Back in service", icon: "check-circle", when: (fm) => fm.status === "Maintenance", fm: true, run: (fm, c) => { fm.status = "Available"; fm.last_maintenance = c.today; fm.next_maintenance = inYears(1); } },
    ],
    alert: (fm, t) => fm.status === "Maintenance" ? "In maintenance" : fm.next_maintenance && daysBetween(t, str(fm.next_maintenance)) < 0 ? "Maintenance overdue" : fm.next_maintenance && daysBetween(t, str(fm.next_maintenance)) < 14 ? "Maintenance due soon" : null,
    body: (fm) => `# ${str(fm.name)}\n\n## Standard operating procedure\n1. \n\n## Links\n- Manual: ${str(fm.manual)}\n\n## Service log\n- ${today()}: added\n`,
  },
  {
    id: "protocols", title: "Protocols", sub: "SOPs, methods and safety procedures", icon: "file-text", folder: "Protocols", tags: ["protocol", "sop"], newLabel: "New protocol",
    statuses: ["Draft", "Approved", "Obsolete"],
    fields: [{ k: "name", l: "Title", col: true }, { k: "author", l: "Author", col: true }, { k: "version", l: "Version", col: true, ph: "1.0" }, { k: "category", l: "Category", t: "select", opts: ["Synthesis", "Analytics", "Safety", "Instrument", "Waste", "Other"], col: true }, { k: "last_reviewed", l: "Last reviewed", t: "date", col: true }],
    actions: [
      { l: "Approve / reviewed", icon: "badge-check", when: (fm) => fm.status !== "Obsolete", fm: true, run: (fm, c) => { fm.status = "Approved"; fm.last_reviewed = c.today; fm.reviewed_by = c.user; } },
      { l: "Mark obsolete", icon: "archive", when: (fm) => fm.status !== "Obsolete", fm: true, run: (fm) => { fm.status = "Obsolete"; } },
    ],
    alert: (fm, t) => fm.status === "Approved" && fm.last_reviewed && daysBetween(str(fm.last_reviewed), t) > 365 ? "Review overdue (> 1 year)" : fm.status === "Draft" ? "Draft — needs approval" : null,
    body: (fm) => `# ${str(fm.name)}\n\n## Scope\n\n## Safety precautions\n- PPE: lab coat, goggles, gloves\n\n## Materials\n- \n\n## Procedure\n1. \n\n## Waste disposal\n- \n\n## Revision history\n| Version | Date | Author | Change |\n|---|---|---|---|\n| ${str(fm.version) || "1.0"} | ${today()} | ${str(fm.author)} | Created |\n`,
  },
  {
    id: "analytics", title: "Analytics", sub: "Characterisation status of your compounds — publication readiness", icon: "bar-chart-3", folder: "Characterization", tags: ["characterization", "compound"], newLabel: "Add compound", structure: true,
    fields: [{ k: "name", l: "Compound", col: true }, { k: "smiles", l: "Structure (SMILES)", t: "smiles" }, { k: "code", l: "Code" }],
    body: (fm) => `# ${str(fm.name)}\n\n\`\`\`smiles\n${str(fm.smiles)}\n\`\`\`\n\n## Spectra\n- ¹H NMR: \n- ¹³C NMR: \n- HRMS: \n`,
  },
];
const MOD = new Map(MODULES.map((m) => [m.id, m]));

const NAV: Array<{ id: PageId; l: string; icon: string; sep?: string }> = [
  { id: "overview", l: "Overview", icon: "layout-dashboard" },
  { id: "experiments", l: "Experiments", icon: "flask-conical", sep: "Notebook" },
  { id: "board", l: "Status board", icon: "kanban" },
  { id: "synthesis", l: "Synthesis map", icon: "git-fork" },
  { id: "compounds", l: "Compounds", icon: "hexagon" },
  { id: "analytics", l: "Analytics", icon: "bar-chart-3" },
  { id: "gallery", l: "Gallery", icon: "images" },
  { id: "inventory", l: "Inventory", icon: "package", sep: "Lab management" },
  { id: "orders", l: "Orders", icon: "shopping-cart" },
  { id: "equipment", l: "Equipment", icon: "microscope" },
  { id: "protocols", l: "Protocols", icon: "file-text" },
  { id: "calculators", l: "Calculators", icon: "calculator", sep: "Tools" },
];

interface ExpRow { f: TFile; d: ElnData; calc: ElnCalc; text: string }

/** Options for an embedded Lab page (code blocks such as ```chem-db``` / ```chem-gallery``` / ```eln-gallery```). */
export interface LabEmbedOpts { page: PageId; folder?: string; mode?: "cards" | "table"; filter?: string; query?: string; limit?: number; title?: string; savedView?: SavedView }

/** ChemEdit Lab as a full workspace view (sidebar + pages). */
export class LabView extends ItemView {
  core: LabCore;
  constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); this.core = new LabCore(plugin); }
  getViewType() { return LAB_VIEW; }
  getDisplayText() { return "ChemEdit Lab"; }
  getIcon() { return "flask-conical"; }
  getState() { return { page: this.core.page, focus: this.core.focus }; }
  async setState(s: unknown, r: ViewStateResult) { if (isRecord(s)) { if (typeof s.page === "string") this.core.page = s.page as PageId; this.core.focus = typeof s.focus === "string" ? s.focus : undefined; } this.core.refreshAll(); return super.setState(s, r); }
  async onOpen() { this.addChild(this.core); this.core.mount(this.contentEl); }
  async onClose() { this.removeChild(this.core); }
  go(p: PageId, focus?: string) { this.core.go(p, focus); }
}

/** The Lab engine. Used by the workspace view (with navigation) and embedded in notes (single page, fixed folder). */
export class LabCore extends Component {
  page: PageId = "overview";
  app: App;
  private main!: HTMLElement;
  private nav: HTMLElement | null = null;
  private observer: IntersectionObserver | null = null;
  private q = "";
  private filter = "";
  private mode: "cards" | "table" = "table";
  private subQuery: ChemDoc | null = null;
  private expCache: ExpRow[] | null = null;
  private lastMd: MarkdownView | null = null;
  private vs: { q: string; hits: VaultHit[] | null; busy: boolean; doc?: ChemDoc; similar?: boolean } = { q: "", hits: null, busy: false };
  private findInput: HTMLInputElement | null = null;
  focus: string | undefined;
  /** project the synthesis map opens on (from a project card) */
  mapProject = "";
  /** project shown on the status board ("" = all) */
  private boardProject = "";
  /** experiment list: project, minimum yield and colouring (set by the controls or a saved view) */
  private expProject = "";
  private minYield: number | undefined;
  private colorBy: "yield" | undefined;

  constructor(public plugin: ChemEditPlugin, public embed: LabEmbedOpts | null = null) {
    super();
    this.app = plugin.app;
    if (embed) { this.page = embed.page; this.mode = embed.mode ?? (MOD.get(embed.page)?.structure || embed.page === "experiments" ? "cards" : "table"); this.filter = embed.filter ?? ""; this.q = (embed.query ?? "").toLowerCase(); if (embed.savedView) this.applyView(embed.savedView, false); }
  }
  /** folder for a module: the embed's folder for its own page, otherwise the settings */
  folderOf(id: PageId | "gallery"): string {
    if (this.embed?.folder !== undefined && this.embed.page === id) return this.embed.folder.replace(/\/$/, "");
    if (id === "experiments") return this.plugin.settings.elnFolder;
    return (this.plugin.settings.labFolders?.[id] ?? MOD.get(id)?.folder ?? "").replace(/\/$/, "");
  }
  private get fixedFolder() { return this.embed?.folder !== undefined; }
  refreshAll() { if (this.main) { this.drawNav(); void this.renderPage(); } }

  mount(c: HTMLElement) {
    c.empty();
    c.addClass("ce-lab");
    if (this.embed) c.addClass("is-embed");
    else this.nav = c.createDiv({ cls: "ce-lab-nav" });
    this.main = c.createDiv({ cls: "ce-lab-main" });
    this.drawNav();
    const live = (p: PageId) => p !== "gallery" && p !== "synthesis" && p !== "calculators";
    const refresh = debounce(() => { this.expCache = null; if (live(this.page)) void this.renderPage(true); }, 1500, true);
    this.registerEvent(this.app.metadataCache.on("changed", () => refresh()));
    this.registerEvent(this.app.vault.on("delete", () => refresh()));
    this.registerEvent(this.app.vault.on("rename", () => refresh()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf: WorkspaceLeaf | null) => { if (leaf?.view instanceof MarkdownView) this.lastMd = leaf.view; }));
    void this.renderPage();
  }
  onunload() { this.observer?.disconnect(); }

  /** Stock list shown on the inventory or library page; "" = the notes. */
  private stock: string | undefined;
  private stockPanel: { path: string; panel: StockPanel } | null = null;
  private stockStart: { q?: string; struct?: ChemDoc | null; draw?: boolean } | null = null;
  openStock(page: PageId, path: string, start: { q?: string; struct?: ChemDoc | null } = {}) { this.go(page, undefined, { path, start }); }

  go(p: PageId, focus?: string, stock?: { path: string; start: { q?: string; struct?: ChemDoc | null } }) { this.stock = stock?.path; this.stockStart = stock?.start ?? null; this.focus = focus; this.page = p; this.q = ""; this.filter = ""; this.expProject = ""; this.minYield = undefined; this.colorBy = undefined; this.subQuery = null; this.mode = MOD.get(p)?.structure ? "cards" : "table"; this.drawNav(); void this.renderPage(); }

  private drawNav() {
    const n = this.nav;
    if (!n) return;
    n.empty();
    const brand = n.createDiv({ cls: "ce-lab-brand" });
    setIcon(brand.createSpan({ cls: "ce-lab-logo" }), "hexagon");
    brand.createSpan({ text: "ChemEdit Lab" });
    let sep = ""; // the heading waits for its first page that is shown
    for (const it of NAV) {
      if (it.sep) sep = it.sep;
      if (!pageShown(this.plugin, it.id, this.page)) continue;
      if (sep) { n.createDiv({ cls: "ce-lab-sep", text: sep }); sep = ""; }
      const b = n.createDiv({ cls: "ce-lab-navitem" + (it.id === this.page ? " is-active" : ""), attr: { role: "button", tabindex: "0" } });
      setIcon(b.createSpan({ cls: "ce-lab-navicon" }), it.icon);
      b.createSpan({ cls: "ce-lab-navlabel", text: it.l });
      b.onclick = () => this.go(it.id);
    }
    const foot = n.createDiv({ cls: "ce-lab-navfoot" });
    const s = foot.createDiv({ cls: "ce-lab-navitem", attr: { role: "button" } });
    setIcon(s.createSpan({ cls: "ce-lab-navicon" }), "settings");
    s.createSpan({ cls: "ce-lab-navlabel", text: "Settings" });
    s.onclick = () => openSettings(this.app, this.plugin.manifest.id);
    const fb = foot.createDiv({ cls: "ce-lab-navitem ce-lab-navsmall", attr: { role: "button", tabindex: "0" } });
    setIcon(fb.createSpan({ cls: "ce-lab-navicon" }), "message-square-warning");
    fb.createSpan({ cls: "ce-lab-navlabel", text: "Report a problem" });
    fb.onclick = () => openFeedback(this.plugin);
  }

  // ---------------------------------------------------------------- data

  records(id: PageId): Rec[] {
    const m = MOD.get(id)!;
    const folder = this.folderOf(id);
    const tagsToo = !(this.fixedFolder && this.embed!.page === id);
    const out: Rec[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = (this.app.metadataCache.getFileCache(f)?.frontmatter ?? null);
      const inFolder = folder && f.path.startsWith(folder + "/");
      if (!inFolder && !(tagsToo && fm && hasTag(fm, m.tags))) continue;
      const d: Fm = fm ?? {};
      const title = str(d.name) || str(d.title) || f.basename;
      out.push({ file: f, fm: d, title, status: str(d.status) || m.statuses?.[0] || "", smiles: str(d.smiles), module: id, search: [title, f.basename, ...m.fields.map((x) => str(d[x.k])), str(d.status)].join(" ").toLowerCase() });
    }
    return out.sort((a, b) => a.title.localeCompare(b.title));
  }

  private async experiments(): Promise<ExpRow[]> {
    if (this.expCache) return this.expCache;
    const folder = this.folderOf("experiments");
    const tagsToo = !(this.fixedFolder && this.embed!.page === "experiments");
    const out: ExpRow[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!(folder && f.path.startsWith(folder + "/")) && !(tagsToo && fm && hasTag(fm, ["experiment"]))) continue;
      const txt = await this.app.vault.cachedRead(f);
      const m = /```eln\s*\n([\s\S]*?)\n```/.exec(txt);
      if (!m) continue;
      try { const d = parseElnYaml(m[1]); out.push({ f, d, calc: calculateEln(d), text: (f.basename + " " + txt.slice(0, 4000)).toLowerCase() }); } catch { /* skip */ }
    }
    out.sort((a, b) => (b.d.date ?? "").localeCompare(a.d.date ?? "") || b.f.stat.mtime - a.f.stat.mtime);
    return (this.expCache = out);
  }

  // ---------------------------------------------------------------- page chrome

  private async renderPage(soft = false) {
    if (!this.main) return;
    // a stock list reads its own file again when that changes; what you typed and opened there stays
    if (soft && this.stockPanel && this.stock === this.stockPanel.path) return;
    if (this.stockPanel) { this.removeChild(this.stockPanel.panel); this.stockPanel = null; }
    const scroll = soft ? this.main.scrollTop : 0;
    this.observer?.disconnect();
    this.queue = [];
    this.observer = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) this.lazyRender(e.target as HTMLElement); }), { root: this.embed ? null : this.main, rootMargin: "200px" });
    this.main.empty();
    this.main.removeClass("is-full");
    const p = this.page;
    if (p === "overview") await this.pageOverview();
    else if (p === "experiments") await this.pageExperiments();
    else if (p === "gallery") await this.pageGallery();
    else if (p === "board") await this.pageBoard();
    else if (p === "synthesis") { this.main.addClass("is-full"); const m = new SynthesisMap(this.plugin, this.main.createDiv(), { focus: this.focus, project: this.mapProject || undefined }); this.mapProject = ""; await m.load(); }
    else if (p === "calculators") this.pageCalculators();
    else if (p === "analytics") this.pageAnalytics();
    else this.pageModule(MOD.get(p)!);
    this.main.scrollTop = scroll;
  }

  private head(title: string, sub: string, action?: { l: string; run: () => void }, extra?: (el: HTMLElement) => void) {
    if (this.embed) { title = this.embed.title ?? title; const fo = this.folderOf(this.embed.page); sub = fo ? `📁 ${fo}` : sub; }
    const h = this.main.createDiv({ cls: "ce-lab-head" });
    const t = h.createDiv({ cls: "ce-lab-titles" });
    t.createEl("h2", { text: title });
    t.createDiv({ cls: "ce-lab-sub", text: sub });
    const a = h.createDiv({ cls: "ce-lab-headactions" });
    extra?.(a);
    if (action) { const b = a.createEl("button", { cls: "mod-cta", text: "+ " + action.l }); b.onclick = action.run; }
  }

  private toolbar(opts: { statuses?: string[]; counts?: Map<string, number>; placeholder: string; modes?: boolean; onChange: () => void; extra?: (el: HTMLElement) => void }) {
    const tb = this.main.createDiv({ cls: "ce-lab-toolbar" });
    if (opts.statuses?.length) {
      const chips = tb.createDiv({ cls: "ce-lab-chips" });
      for (const s of ["", ...opts.statuses]) {
        const c = chips.createEl("button", { cls: "ce-lab-chip" + (this.filter === s ? " is-on" : ""), text: (s || "All") + (opts.counts ? ` ${s ? opts.counts.get(s) ?? 0 : [...opts.counts.values()].reduce((a, b) => a + b, 0)}` : "") });
        c.onclick = () => { this.filter = s; chips.querySelectorAll(".ce-lab-chip").forEach((x) => (x as HTMLElement).removeClass("is-on")); c.addClass("is-on"); opts.onChange(); };
      }
    }
    const right = tb.createDiv({ cls: "ce-lab-tbright" });
    opts.extra?.(right);
    const s = right.createEl("input", { type: "search", cls: "ce-lab-search", value: this.q, attr: { placeholder: opts.placeholder } });
    s.oninput = () => { this.q = s.value.toLowerCase(); opts.onChange(); };
    if (opts.modes) {
      const mb = right.createEl("button", { cls: "clickable-icon", attr: { "aria-label": this.mode === "cards" ? "Table view" : "Card view" } });
      setIcon(mb, this.mode === "cards" ? "table-2" : "layout-grid");
      mb.onclick = () => { this.mode = this.mode === "cards" ? "table" : "cards"; void this.renderPage(); };
    }
  }

  private badge(el: HTMLElement, status: string, onClick?: (e: MouseEvent) => void) {
    const b = el.createSpan({ cls: `ce-lab-badge ce-st-${status.toLowerCase().replace(/[^a-z]/g, "")}`, text: status || "–" });
    if (onClick) { b.addClass("is-click"); b.onclick = (e) => { e.stopPropagation(); onClick(e); }; }
    return b;
  }

  private structSlot(el: HTMLElement, data: string, h = 90) {
    const s = el.createDiv({ cls: "ce-lab-struct" });
    if (!data.trim()) { s.addClass("is-empty"); setIcon(s, "hexagon"); return s; }
    s.dataset.struct = data;
    s.dataset.h = String(h);
    this.observer?.observe(s);
    return s;
  }
  private queue: HTMLElement[] = [];
  private pumping = false;
  private lazyRender(el: HTMLElement) {
    if (el.dataset.done) return;
    el.dataset.done = "1";
    this.observer?.unobserve(el);
    this.queue.push(el);
    if (!this.pumping) { this.pumping = true; window.requestAnimationFrame(() => this.pump()); }
  }
  /** render a few structures per frame (≤ 10 ms) so big vaults never block the UI */
  private pump() {
    const t0 = performance.now();
    while (this.queue.length && performance.now() - t0 < 10) {
      const el = this.queue.shift()!;
      if (!el.isConnected) continue;
      if (el.dataset.file && !el.dataset.struct) { void this.loadFileStruct(el); continue; }
      this.drawStruct(el);
    }
    if (this.queue.length) window.requestAnimationFrame(() => this.pump()); else this.pumping = false;
  }
  private drawStruct(el: HTMLElement) {
    const key = (el.dataset.key ?? el.dataset.struct!) + "|" + el.dataset.h;
    let svg = SVG_CACHE.get(key);
    if (svg === undefined) {
      try {
        const doc = parseAny(el.dataset.struct!, (el.dataset.fmt as Format | undefined) ?? "auto");
        if (!doc.atoms.length) throw new Error("no atoms");
        svg = this.plugin.svgFor(stripCarbonHydrogens(doc), { maxHeight: +(el.dataset.h ?? 90), padding: 3 });
      } catch { svg = ""; }
      if (SVG_CACHE.size > 3000) SVG_CACHE.clear();
      SVG_CACHE.set(key, svg);
    }
    delete el.dataset.struct;
    el.removeClass("is-loading");
    if (svg) setSvg(el, svg);
    else { el.addClass("is-empty", "is-error"); el.setText("no preview (open file)"); }
  }
  private async loadFileStruct(el: HTMLElement) {
    const tf = this.app.vault.getAbstractFileByPath(el.dataset.file!);
    if (!(tf instanceof TFile)) return;
    const key = tf.path + "@" + tf.stat.mtime;
    el.dataset.key = key;
    if (SVG_CACHE.has(key + "|" + el.dataset.h)) { el.dataset.struct = "cached"; this.queue.unshift(el); return; }
    if (tf.stat.size > 400_000) { el.removeClass("is-loading"); el.addClass("is-empty"); el.setText("large file — open to view"); return; }
    let t = await this.app.vault.cachedRead(tf);
    const ext = tf.extension.toLowerCase();
    if (ext === "sdf" || ext === "sd") { const i = t.indexOf("$$$$"); if (i > 0) t = t.slice(0, i); }
    el.dataset.struct = t;
    el.dataset.fmt = ext === "sdf" || ext === "sd" ? "mol" : formatForExtension(ext);
    this.queue.unshift(el);
    if (!this.pumping) { this.pumping = true; window.requestAnimationFrame(() => this.pump()); }
  }

  openNote(f: TFile) { void this.app.workspace.getLeaf(false).openFile(f); }

  // ---------------------------------------------------------------- overview

  private async pageOverview() {
    const t = today();
    const hour = new Date().getHours();
    this.head(`${hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}${this.plugin.settings.userName ? ", " + this.plugin.settings.userName : ""}`, tDate(new Date(), longDate()), { l: "New experiment", run: () => this.plugin.newExperiment() });
    const exps = await this.experiments();
    const recs = Object.fromEntries(MODULES.map((m) => [m.id, this.records(m.id)])) as Record<string, Rec[]>;
    const month = t.slice(0, 7);
    // yields above ~100 % are data-entry errors (wrong mass or scale) and would distort the average
    const yields = exps.map((e) => e.calc.products[0]?.yieldPct).filter((y): y is number => typeof y === "number" && isFinite(y) && y >= 0 && y <= 105);
    const kpi = this.main.createDiv({ cls: "ce-lab-kpis" });
    const tile = (icon: string, v: string | number, l: string, go?: PageId, tone = "") => {
      const k = kpi.createDiv({ cls: "ce-lab-kpi " + tone });
      setIcon(k.createDiv({ cls: "ce-lab-kpiicon" }), icon);
      k.createDiv({ cls: "ce-lab-kpiv", text: String(v) });
      k.createDiv({ cls: "ce-lab-kpil", text: l });
      if (go) { k.addClass("is-click"); k.onclick = () => this.go(go); }
    };
    const active = exps.filter((e) => /running|work|purif/i.test(e.d.status ?? "")).length;
    tile("flask-conical", active, "experiments in progress", "experiments", active ? "is-accent" : "");
    tile("check-circle-2", exps.filter((e) => e.d.status === "Completed" && String(e.d.date ?? "").startsWith(month)).length, "completed this month", "experiments");
    tile("percent", yields.length ? (yields.reduce((a, b) => a + b, 0) / yields.length).toFixed(0) + "%" : "–", "average isolated yield", "experiments");
    tile("hexagon", recs.compounds.length, "compounds", "compounds");
    const low = recs.inventory.filter((r) => /low|empty/i.test(r.status)).length;
    tile("package", recs.inventory.length, low ? `inventory items · ${low} low` : "inventory items", "inventory", low ? "is-warn" : "");
    const pend = recs.orders.filter((r) => r.status === "Planned" || r.status === "Ordered").length;
    tile("shopping-cart", pend, "open orders", "orders");

    const cols = this.main.createDiv({ cls: "ce-lab-cols" });
    // attention
    const att = cols.createDiv({ cls: "ce-lab-panel" });
    att.createDiv({ cls: "ce-lab-panelh", text: "Needs attention" });
    const alerts: Array<{ r: Rec; msg: string; icon: string }> = [];
    for (const m of MODULES) if (m.alert) for (const r of recs[m.id]) { const a = m.alert(r.fm, t); if (a) alerts.push({ r, msg: a, icon: m.icon }); }
    for (const e of exps) if (e.d.status === "Running" && e.d.started && daysBetween(str(e.d.started).slice(0, 10), t) > 3) alerts.push({ r: { file: e.f, title: e.d.code ?? e.f.basename } as Rec, msg: "Running > 3 days", icon: "flask-conical" });
    if (!alerts.length) att.createDiv({ cls: "ce-lab-empty", text: "All good — nothing needs attention." });
    for (const a of alerts.slice(0, 12)) {
      const row = att.createDiv({ cls: "ce-lab-alert" });
      setIcon(row.createSpan({ cls: "ce-lab-alerticon" }), a.icon);
      row.createSpan({ cls: "ce-lab-alertt", text: a.r.title });
      row.createSpan({ cls: "ce-lab-alertm", text: a.msg });
      row.onclick = () => this.openNote(a.r.file);
    }
    // recent experiments
    const rec = cols.createDiv({ cls: "ce-lab-panel" });
    const rh = rec.createDiv({ cls: "ce-lab-panelh" });
    rh.createSpan({ text: "Recent experiments" });
    const all = rh.createEl("a", { text: "View all →" }); all.onclick = () => this.go("experiments");
    if (!exps.length) rec.createDiv({ cls: "ce-lab-empty", text: `No experiments yet in “${this.plugin.settings.elnFolder}”.` });
    for (const e of exps.slice(0, 6)) {
      const row = rec.createDiv({ cls: "ce-lab-recent" });
      const smi = e.calc.products.find((p) => p.src.smiles)?.src.smiles;
      this.structSlot(row, smi ? String(smi) : "", 46);
      const tx = row.createDiv({ cls: "ce-lab-recentt" });
      tx.createDiv({ cls: "ce-lab-strong", text: `${e.d.code ?? e.f.basename}${e.d.title ? " · " + e.d.title : ""}` });
      tx.createDiv({ cls: "ce-lab-muted", text: [e.d.date, e.d.project].filter(Boolean).join(" · ") });
      this.badge(row, e.d.status ?? "Planned");
      row.onclick = () => this.openNote(e.f);
    }
    this.overviewFind();
    // quick actions
    const qa = this.main.createDiv({ cls: "ce-lab-panel ce-lab-gap" });
    qa.createDiv({ cls: "ce-lab-panelh", text: "Quick actions" });
    const qr = qa.createDiv({ cls: "ce-lab-quick" });
    const q = (icon: string, l: string, run: () => void) => { const b = qr.createEl("button", { cls: "ce-lab-quickbtn" }); setIcon(b.createSpan(), icon); b.createSpan({ text: l }); b.onclick = run; };
    q("flask-conical", "New experiment", () => this.plugin.newExperiment());
    q("pen-tool", "Experiment from drawing", () => runCommand(this.app, `${this.plugin.manifest.id}:new-experiment-from-drawing`));
    q("hexagon", "Add compound", () => this.newRecord("compounds"));
    q("package-plus", "Add inventory item", () => this.newRecord("inventory"));
    q("shopping-cart", "New order", () => this.newRecord("orders"));
    q("kanban", "Status board", () => this.go("board"));
    q("git-fork", "Synthesis map", () => this.go("synthesis"));
    q("calculator", "Calculators", () => this.go("calculators"));
    q("message-square-warning", "Report a problem", () => openFeedback(this.plugin));
    this.overviewFeatures();
  }
  // ---- "Find in vault": substructure search over every structure in the vault
  private overviewFind() {
    const panel = this.main.createDiv({ cls: "ce-lab-panel ce-lab-find ce-lab-gap" });
    const h = panel.createDiv({ cls: "ce-lab-panelh" });
    h.createSpan({ text: "Find in vault — structure search" });
    panel.createDiv({ cls: "ce-lab-muted", text: "Paste a SMILES or draw a fragment: lists every note whose experiments, compounds, structure blocks or structure files contain it. A pattern also works, e.g. smarts:[NX3;H2]." });
    const row = panel.createDiv({ cls: "ce-lab-findrow" });
    const inp = row.createEl("input", { type: "text", cls: "ce-lab-findinp", value: this.vs.q, attr: { placeholder: "SMILES, e.g. c1ccc2ccccc2c1 (naphthalene)", "aria-label": "Substructure SMILES" } });
    const mode = row.createEl("select", { cls: "dropdown", attr: { "aria-label": "Structure match" } });
    mode.createEl("option", { value: "substructure", text: "Substructure" }); mode.createEl("option", { value: "similar", text: "Similar structure" });
    mode.value = this.vs.similar ? "similar" : "substructure";
    const go = row.createEl("button", { cls: "mod-cta", text: "Search" });
    const draw = row.createEl("button", { text: "Draw…" });
    setIcon(draw.createSpan({ cls: "ce-lab-btnicon" }), "pen-tool");
    const out = panel.createDiv({ cls: "ce-lab-findout" });
    this.findInput = inp;
    const show = () => {
      out.empty();
      if (this.vs.busy) { out.createDiv({ cls: "ce-lab-muted", text: "Searching the vault…" }); return; }
      const hits = this.vs.hits;
      if (!hits) return;
      const q = this.vs.doc;
      if (q) void stockSummary(this.plugin, out.createDiv(), "", q, this.vs.similar ? "similar" : "substructure", (page, f) => this.openStock(page, f.path, { struct: q }));
      if (!hits.length) { out.createDiv({ cls: "ce-lab-empty", text: this.vs.similar ? "No similar structure in the vault." : "No structure in the vault contains this fragment." }); return; }
      out.createDiv({ cls: "ce-lab-muted", text: this.vs.similar ? `${hits.length} note${hits.length === 1 ? "" : "s"} with a similar structure, most similar first` : `${hits.length} note${hits.length === 1 ? "" : "s"} contain this substructure` });
      const list = out.createDiv({ cls: "ce-lab-findlist" });
      for (const hit of hits.slice(0, 40)) {
        const r = list.createDiv({ cls: "ce-lab-recent" });
        const slot = this.structSlot(r, hit.data, 46);
        slot.dataset.fmt = hit.fmt;
        const tx = r.createDiv({ cls: "ce-lab-recentt" });
        tx.createDiv({ cls: "ce-lab-strong ce-lab-ellipsis", text: hit.file.basename });
        tx.createDiv({ cls: "ce-lab-muted ce-lab-ellipsis", text: `${hit.like !== undefined ? `${Math.round(hit.like * 100)} % · ` : ""}${hit.where} · ${hit.file.parent?.path && hit.file.parent.path !== "/" ? hit.file.parent.path : "vault root"}` });
        r.onclick = () => this.openNote(hit.file);
      }
      if (hits.length > 40) out.createDiv({ cls: "ce-lab-muted", text: `…and ${hits.length - 40} more — narrow the fragment to see fewer.` });
    };
    const run = async (doc?: ChemDoc) => {
      const q = inp.value.trim();
      const similar = mode.value === "similar";
      let query: VaultQuery | null = doc ? { doc, similar } : null;
      if (!query) {
        if (!q) { new Notice("Enter a SMILES or click Draw"); return; }
        const pattern = /^smarts:\s*(.+)$/i.exec(q)?.[1];
        if (!pattern) try { query = { doc: parseAny(q), similar }; } catch { /* maybe a SMARTS pattern */ }
        if (!query) try { query = { smarts: parseSmarts(pattern ?? q) }; } catch (e) { new Notice(pattern ? `SMARTS: ${e instanceof Error ? e.message : String(e)}` : "Could not read this SMILES"); return; }
      }
      const qd = "doc" in query ? query.doc : undefined;
      if (qd && !qd.atoms.length) { new Notice("The query has no atoms"); return; }
      this.vs = { q, hits: null, busy: true, doc: qd, similar: similar && !!qd };
      show();
      try { this.vs.hits = await searchVault(this.app, query); } catch (e) { logError("vault search failed", e); this.vs.hits = []; new Notice("Search failed — see Report a problem"); }
      this.vs.busy = false;
      if (out.isConnected) show();
    };
    go.onclick = () => void run();
    inp.onkeydown = (e) => { if (e.key === "Enter") void run(); };
    draw.onclick = () => this.plugin.openEditor(inp.value.trim() || null, (res) => { inp.value = res.smiles; void run(res.doc); }, { title: "Draw substructure query", saveLabel: "Search" });
    show();
  }

  // ---- "What ChemEdit can do": one tile per feature (collapsible)
  private overviewFeatures() {
    const open = this.plugin.settings.labFeaturesOpen !== false;
    const det = this.main.createEl("details", { cls: "ce-lab-features" });
    det.open = open;
    const sum = det.createEl("summary", { text: "What ChemEdit can do" });
    sum.createSpan({ cls: "ce-lab-muted", text: " — click a tile to open it or insert an example" });
    det.ontoggle = () => { this.plugin.settings.labFeaturesOpen = det.open; void this.plugin.saveSettings(); };
    const grid = det.createDiv({ cls: "ce-lab-featgrid" });
    const tile = (icon: string, title: string, desc: string, run: () => void) => {
      const t = grid.createDiv({ cls: "ce-lab-feat", attr: { role: "button", tabindex: "0" } });
      setIcon(t.createDiv({ cls: "ce-lab-featicon" }), icon);
      t.createDiv({ cls: "ce-lab-strong", text: title });
      t.createDiv({ cls: "ce-lab-muted", text: desc });
      t.onclick = run;
      t.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); run(); } };
    };
    const blk = (title: string, desc: string, code: string, extra?: { l: string; run: () => void }) => () => new FeatureModal(this, title, desc, code, extra).open();
    tile("flask-conical", "Experiments (ELN)", "Lab-book notes with reaction scheme, stoichiometry, yield and status.", () => this.go("experiments"));
    tile("kanban", "Status board", "Drag experiments between Planned, Running, Work-up… columns; also as an eln-board block.", () => this.go("board"));
    tile("git-fork", "Synthesis map", "Route map built automatically from your experiments.", () => this.go("synthesis"));
    tile("network", "Synthesis plans", "Mind-map a route with [[links]], SMILES and labels in any note.", blk("Synthesis plan", "A synthesis-plan block draws a route as a mind map. Link experiment notes with [[ ]] and connect them with ->.", SYNTH_PLAN_EXAMPLE.replace("path: ELN", "path: " + this.plugin.settings.elnFolder)));
    tile("hexagon", "Compounds", "Reference structures and your products, searchable by substructure.", () => this.go("compounds"));
    tile("package", "Inventory, orders, equipment, protocols", "Stock and expiry, requests, instrument bookings, SOPs.", () => this.go("inventory"));
    tile("bar-chart-3", "Analytics", "Characterisation status per compound — publication readiness.", () => this.go("analytics"));
    tile("images", "Gallery", "Every structure in the vault at a glance.", () => this.go("gallery"));
    tile("calculator", "Calculators", "Molarity, dilutions, HTE planner and more — insert into a note.", () => this.go("calculators"));
    tile("activity", "NMR prediction", "Predicted 1H / 13C spectrum, peak table and ACS text from a structure.", blk("NMR prediction block", "A chem-nmr block predicts the 1H / 13C spectrum of a structure, with peak table and ACS-style text.", nmrBlock("CC(=O)Oc1ccccc1C(=O)O")));
    tile("search", "Substructure search", "Find every note that contains a fragment (see Find in vault above).", () => { det.scrollIntoView?.({ block: "nearest" }); this.findInput?.scrollIntoView({ block: "center", behavior: "smooth" }); this.findInput?.focus(); });
    tile("paperclip", "Attachments & inbox", "Spectra, photos and Excel files next to each experiment; drop files into the inbox folder.", blk("Attachments", "A chem-attach block shows a spectrum (JCAMP-DX), an Excel / CSV table or an image from the vault. Files dropped into the inbox folder are filed into the experiment named in their file name. Right-click an image to annotate a copy.", "```chem-attach\nfile: ELN/EXP-001/1H NMR.jdx\ncaption: 1H NMR, CDCl3\n```\n", { l: "File the inbox now", run: () => runCommand(this.app, `${this.plugin.manifest.id}:eln-file-inbox`) }));
    tile("camera", "Lab photo", "Put a paper with the experiment code in the picture: the photo goes to that experiment.", () => runCommand(this.app, `${this.plugin.manifest.id}:lab-photo`));
    tile("scan-line", "TLC photo", "The same for a TLC plate, with Rf values.", () => runCommand(this.app, `${this.plugin.manifest.id}:lab-photo-tlc`));
    tile("file-text", "Supporting information", "Draft the SI of a project from its experiments.", () => runCommand(this.app, `${this.plugin.manifest.id}:eln-supporting-info`));
    tile("pen-tool", "Structure blocks", "Type SMILES in a smiles block, or draw — rendered in ACS style.", blk("Structure block", "Any ```smiles, ```mol or ```chemedit block renders as a structure; double-click it to edit. Inline: $smiles=CCO.", "```smiles\nCC(=O)Oc1ccccc1C(=O)O\n```\n", { l: "Draw a structure…", run: () => this.plugin.openEditor(null, (r) => void this.insertBlockText("```smiles\n" + r.smiles + "\n```\n", "Structure"), { title: "New structure", saveLabel: "Insert" }) }));
  }



  // ---------------------------------------------------------------- status board

  /** Kanban of the experiments by status (drag a card to change it), project cards and a to-do list. */
  private async pageBoard() {
    this.head("Status board", "Drag a card to another column, or click its status, to change it", { l: "New experiment", run: () => this.plugin.newExperiment() });
    const all = await this.experiments();
    const proj = (e: ExpRow) => str(e.d.project).trim();
    const projects = [...new Set(all.map(proj).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (this.boardProject && !projects.includes(this.boardProject)) this.boardProject = "";
    const tb = this.main.createDiv({ cls: "ce-lab-toolbar" });
    const chips = tb.createDiv({ cls: "ce-lab-chips" });
    const right = tb.createDiv({ cls: "ce-lab-tbright" });
    const search = right.createEl("input", { type: "search", cls: "ce-lab-search", value: this.q, attr: { placeholder: "Filter by code, title, reagent…" } });
    const boardEl = this.main.createDiv({ cls: "ce-board" });
    const projEl = this.main.createDiv();
    const yieldOf = (e: ExpRow) => { const y = e.calc.products[0]?.yieldPct; return typeof y === "number" && isFinite(y) ? y : null; };
    const st = (e: ExpRow) => e.d.status ?? "Planned";
    const setStatus = async (e: ExpRow, s: string) => {
      if (st(e) === s) return;
      await updateElnInFile(this.app, e.f, (d) => { d.status = s; }, this.plugin.settings.elnLockCompleted !== false).then((ok) => { if (ok) e.d.status = s; });
      draw();
    };
    const statusMenu = (e: ExpRow, ev: MouseEvent) => {
      const m = new Menu();
      for (const s of STATUSES) m.addItem((i) => i.setTitle(s).setChecked(st(e) === s).onClick(() => { void setStatus(e, s); }));
      m.showAtMouseEvent(ev);
    };
    const draw = () => {
      for (const p of ["", ...projects]) {
        const c = chips.querySelector<HTMLElement>(`[data-p="${CSS.escape(p)}"]`);
        c?.toggleClass("is-on", this.boardProject === p);
      }
      const list = all.filter((e) => (!this.boardProject || proj(e) === this.boardProject) && (!this.q || e.text.includes(this.q)));
      boardEl.empty();
      const known = new Set(STATUSES.map((s) => s.toLowerCase()));
      for (const s of STATUSES) {
        const items = list.filter((e) => st(e).toLowerCase() === s.toLowerCase() || (s === "On hold" && !known.has(st(e).toLowerCase())));
        const col = boardEl.createDiv({ cls: "ce-board-col" });
        const hd = col.createDiv({ cls: "ce-board-head" });
        this.badge(hd, s);
        hd.createSpan({ cls: "ce-lab-muted", text: String(items.length) });
        col.ondragover = (ev) => { ev.preventDefault(); col.addClass("is-over"); };
        col.ondragleave = () => col.removeClass("is-over");
        col.ondrop = (ev) => {
          ev.preventDefault(); col.removeClass("is-over");
          const path = ev.dataTransfer?.getData("text/x-chemedit-exp");
          const e = all.find((x) => x.f.path === path);
          if (e) void setStatus(e, s);
        };
        for (const e of items.slice(0, 60)) {
          const card = col.createDiv({ cls: "ce-board-card", attr: { draggable: "true" } });
          card.ondragstart = (ev) => { ev.dataTransfer?.setData("text/x-chemedit-exp", e.f.path); card.addClass("is-drag"); };
          card.ondragend = () => card.removeClass("is-drag");
          const top = card.createDiv({ cls: "ce-board-top" });
          top.createSpan({ cls: "ce-board-code", text: e.d.code ?? e.f.basename });
          this.badge(top, st(e), (ev) => statusMenu(e, ev));
          if (e.d.title) card.createDiv({ cls: "ce-board-title", text: e.d.title });
          const y = yieldOf(e);
          const meta = [proj(e), e.d.date, y !== null ? y.toFixed(0) + "%" : ""].filter(Boolean).join(" · ");
          if (meta) card.createDiv({ cls: "ce-lab-muted ce-board-meta", text: meta });
          card.onclick = () => this.openNote(e.f);
        }
        if (items.length > 60) col.createDiv({ cls: "ce-lab-muted", text: `+ ${items.length - 60} more` });
      }
      drawProjects(list);
    };
    const drawProjects = (list: ExpRow[]) => {
      projEl.empty();
      const by = new Map<string, ExpRow[]>();
      for (const e of list) { const p = proj(e) || "(no project)"; (by.get(p) ?? by.set(p, []).get(p)!).push(e); }
      if (by.size) {
        projEl.createEl("h3", { cls: "ce-board-h", text: "Projects" });
        const grid = projEl.createDiv({ cls: "ce-board-projects" });
        for (const [name, l] of [...by].sort((a, b) => b[1].length - a[1].length)) {
          const n = (re: RegExp) => l.filter((e) => re.test(st(e))).length;
          const done = n(/complete/i), act = n(/running|work|purif/i), bad = n(/fail/i);
          const ys = l.map(yieldOf).filter((y): y is number => y !== null);
          const last = Math.max(...l.map((e) => e.f.stat.mtime));
          const c = grid.createDiv({ cls: "ce-lab-panel ce-board-proj" });
          c.createDiv({ cls: "ce-lab-strong", text: name });
          c.createDiv({ cls: "ce-lab-muted", text: `${l.length} experiments · best yield ${ys.length ? Math.max(...ys).toFixed(0) + "%" : "–"} · last change ${new Date(last).toLocaleDateString()}` });
          const bar = c.createDiv({ cls: "ce-board-bar", attr: { "aria-label": `${done} completed · ${act} in progress · ${bad} failed` } });
          for (const [cls, k] of [["ok", done], ["act", act], ["bad", bad]] as const) bar.createSpan({ cls, attr: { style: `width:${(100 * k) / l.length}%` } });
          const noYield = l.filter((e) => /complete/i.test(st(e)) && yieldOf(e) === null).length;
          if (noYield) c.createDiv({ cls: "ce-board-warn", text: `${noYield} completed without a yield` });
          const acts = c.createDiv({ cls: "ce-board-actions" });
          if (name !== "(no project)") {
            const f = acts.createEl("button", { text: "Only this project" }); f.onclick = () => { this.boardProject = name; draw(); };
            if (!this.embed) { const m = acts.createEl("button", { text: "Route map" }); m.onclick = () => { this.mapProject = name; this.go("synthesis"); }; }
            const si = acts.createEl("button", { text: "SI draft", attr: { "aria-label": "Supporting Information draft from the completed experiments of this project" } });
            si.onclick = () => { void import("./sinote").then(({ createSiNote }) => createSiNote(this.plugin, name)); };
          }
        }
      }
      // to do
      const week = Date.now() - 7 * 864e5, twoWeeks = Date.now() - 14 * 864e5;
      const todo: Array<{ e: ExpRow; msg: string }> = [];
      for (const e of list) {
        const s = st(e);
        if (/complete/i.test(s) && yieldOf(e) === null) todo.push({ e, msg: "Completed: add the product mass (no yield yet)" });
        else if (/running|work|purif/i.test(s) && e.f.stat.mtime < week) todo.push({ e, msg: "In progress, unchanged for over a week: update the status?" });
        else if (/planned/i.test(s) && e.f.stat.mtime < twoWeeks) todo.push({ e, msg: "Planned over two weeks ago: start it, or put it on hold?" });
      }
      if (todo.length) {
        projEl.createEl("h3", { cls: "ce-board-h", text: "To do" });
        const p = projEl.createDiv({ cls: "ce-lab-panel" });
        for (const t of todo.slice(0, 30)) {
          const row = p.createDiv({ cls: "ce-lab-alert" });
          setIcon(row.createSpan({ cls: "ce-lab-alerticon" }), "flask-conical");
          row.createSpan({ cls: "ce-lab-alertt", text: `${t.e.d.code ?? t.e.f.basename}${t.e.d.title ? " · " + t.e.d.title : ""}` });
          row.createSpan({ cls: "ce-lab-alertm", text: t.msg });
          row.onclick = () => this.openNote(t.e.f);
        }
      }
    };
    for (const p of ["", ...projects]) {
      const c = chips.createEl("button", { cls: "ce-lab-chip", text: p || "All projects", attr: { "data-p": p } });
      c.onclick = () => { this.boardProject = p; draw(); };
    }
    search.oninput = () => { this.q = search.value.toLowerCase(); draw(); };
    draw();
  }

  // ---------------------------------------------------------------- experiments

  private async pageExperiments() {
    this.head("Experiments", "Your electronic lab notebook", { l: "New experiment", run: () => this.plugin.newExperiment() });
    const rows = await this.experiments();
    const sts = ["Planned", "Running", "Work-up", "Purification", "Completed", "Failed"];
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.d.status ?? "Planned", (counts.get(r.d.status ?? "Planned") ?? 0) + 1);
    const projects = [...new Set(rows.map((r) => r.d.project).filter(Boolean))] as string[];
    let lim = this.embed?.limit ?? Infinity;
    let listToken = 0;
    const list = () => {
      body.empty();
      const fAll = rows.filter((r) => rowPasses({ status: this.filter, project: this.expProject, minYield: this.minYield, search: this.q }, { status: r.d.status ?? "Planned", project: r.d.project ?? "", yieldPct: r.calc.products[0]?.yieldPct ?? null, text: r.text }));
      const f = fAll.slice(0, lim);
      const tok = ++listToken;
      if (fAll.length > lim) window.setTimeout(() => { if (listToken !== tok) return; const more = body.createEl("button", { cls: "ce-lab-more", text: `Show more (${fAll.length - lim} left)` }); more.onclick = () => { lim += Math.max(6, this.embed?.limit ?? 12); list(); }; }, 0);
      if (!f.length) { body.createDiv({ cls: "ce-lab-empty", text: rows.length ? "Nothing matches the filter." : `No experiments in “${this.folderOf("experiments")}” yet. Create one with “+ New experiment”.` }); return; }
      const yld = (r: ExpRow) => { const p = r.calc.products[0]; return p?.yieldPct !== null && p?.yieldPct !== undefined && isFinite(p.yieldPct) ? `${p.yieldPct.toFixed(0)}%` : "–"; };
      const scheme = (r: ExpRow) => { const rs = (r.d.reactants ?? []).filter((c) => c.smiles && (c.role ?? "reactant") === "reactant").map((c) => c.smiles).join("."); const ps = (r.d.products ?? []).filter((c) => c.smiles).map((c) => c.smiles).join("."); return rs || ps ? `${rs}>>${ps}` : ""; };
      const setStatus = (r: ExpRow, e: MouseEvent) => { const m = new Menu(); for (const s of sts) m.addItem((i) => i.setTitle(s).onClick(() => this.setElnStatus(r.f, s))); m.showAtMouseEvent(e); };
      if (this.mode === "cards") {
        const g = body.createDiv({ cls: "ce-lab-grid" });
        for (const r of f) {
          const c = g.createDiv({ cls: "ce-lab-card" });
          c.onclick = () => this.openNote(r.f);
          const yc = this.colorBy === "yield" ? yieldColor(r.calc.products[0]?.yieldPct ?? null) : null;
          if (yc) { c.addClass("has-yield-color"); c.style.setProperty("--ce-yield", yc); }
          const h = c.createDiv({ cls: "ce-lab-cardh" });
          h.createSpan({ cls: "ce-lab-code", text: r.d.code ?? r.f.basename });
          this.badge(h, r.d.status ?? "Planned", (e) => setStatus(r, e));
          this.structSlot(c, scheme(r), 80);
          c.createDiv({ cls: "ce-lab-strong", text: r.d.title ?? r.calc.products[0]?.src.name ?? "" });
          c.createDiv({ cls: "ce-lab-muted", text: [r.d.date, r.d.project, `yield ${yld(r)}`].filter(Boolean).join(" · ") });
        }
      } else {
        const t = body.createDiv({ cls: "ce-lab-tablewrap" }).createEl("table", { cls: "ce-lab-table" });
        const hr = t.createEl("thead").createEl("tr");
        for (const x of ["Code", "Reaction", "Title", "Project", "Scale", "Yield", "Date", "Status"]) hr.createEl("th", { text: x });
        const tb = t.createEl("tbody");
        for (const r of f) {
          const tr = tb.createEl("tr");
          tr.onclick = () => this.openNote(r.f);
          tr.createEl("td", { cls: "ce-lab-code", text: r.d.code ?? r.f.basename });
          this.structSlot(tr.createEl("td", { cls: "ce-lab-tdstruct is-wide" }), scheme(r), 56);
          tr.createEl("td", { text: r.d.title ?? "" });
          tr.createEl("td", { text: r.d.project ?? "" });
          tr.createEl("td", { text: r.calc.refMmol !== null ? `${+r.calc.refMmol.toFixed(2)} mmol` : "" });
          const ytd = tr.createEl("td", { cls: "ce-lab-num", text: yld(r) });
          const ytc = this.colorBy === "yield" ? yieldColor(r.calc.products[0]?.yieldPct ?? null) : null;
          if (ytc) { ytd.addClass("ce-lab-yield-colored"); ytd.style.setProperty("background", ytc); }
          tr.createEl("td", { cls: "ce-lab-muted", text: r.d.date ?? "" });
          this.badge(tr.createEl("td"), r.d.status ?? "Planned", (e) => setStatus(r, e));
        }
      }
    };
    this.toolbar({ statuses: sts, counts, placeholder: "Search code, compound, solvent, text…", modes: true, onChange: list, extra: (el) => {
      if (!this.embed) this.viewControls(el);
      if (projects.length) {
        const s = el.createEl("select", { cls: "dropdown" });
        s.createEl("option", { value: "", text: "All projects" });
        for (const p of projects) s.createEl("option", { value: p, text: p });
        s.value = this.expProject;
        s.onchange = () => { this.expProject = s.value; list(); };
      }
      const my = el.createEl("input", { type: "number", cls: "ce-lab-minyield", value: this.minYield !== undefined ? String(this.minYield) : "", attr: { placeholder: "yield ≥ %", min: "0", max: "100", "aria-label": "Only experiments with at least this yield" } });
      my.oninput = () => { const v = parseFloat(my.value); this.minYield = isFinite(v) ? v : undefined; list(); };
      const cb = el.createEl("button", { cls: "clickable-icon" + (this.colorBy ? " is-active" : ""), attr: { "aria-label": "Colour by yield" } });
      setIcon(cb, "percent");
      cb.onclick = () => { this.colorBy = this.colorBy ? undefined : "yield"; cb.toggleClass("is-active", !!this.colorBy); list(); };
    } });
    const body = this.main.createDiv({ cls: "ce-lab-body" });
    list();
  }

  // ---------------------------------------------------------------- saved views

  private views(): SavedView[] {
    const st = this.plugin.settings as unknown as { savedViews?: SavedView[] };
    if (!Array.isArray(st.savedViews)) st.savedViews = [];
    return st.savedViews;
  }
  private currentView(name: string): SavedView {
    return { id: newViewId(this.views()), name, ...(this.filter ? { status: this.filter } : {}), ...(this.expProject ? { project: this.expProject } : {}), ...(this.minYield !== undefined ? { minYield: this.minYield } : {}), ...(this.q.trim() ? { search: this.q.trim() } : {}), ...(this.colorBy ? { colorBy: this.colorBy } : {}) };
  }
  applyView(v: SavedView, redraw = true) {
    this.filter = v.status ?? ""; this.expProject = v.project ?? ""; this.minYield = v.minYield; this.q = (v.search ?? "").toLowerCase(); this.colorBy = v.colorBy;
    if (redraw) void this.renderPage();
  }
  /** "Views" menu + "Save view" in the experiment toolbar */
  private viewControls(el: HTMLElement) {
    const b = el.createEl("button", { cls: "ce-lab-viewbtn", text: "Views ▾", attr: { "aria-label": "Saved views" } });
    b.onclick = (e) => {
      const m = new Menu();
      const vs = this.views();
      if (!vs.length) m.addItem((i) => i.setTitle("No saved views yet"));
      for (const v of vs) m.addItem((i) => i.setTitle(v.name).setIcon("sliders-horizontal").onClick(() => this.applyView(v)));
      m.addSeparator();
      m.addItem((i) => i.setTitle("Save the current filters as a view…").setIcon("check-circle").onClick(() => {
        new PromptModal(this.app, "Save view", "Name, e.g. Good yields", this.filter || this.expProject || "My view", (name) => {
          const list = this.views();
          const old = list.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
          const nv = this.currentView(name);
          if (old >= 0) { nv.id = list[old].id; list[old] = nv; } else list.push(nv);
          void this.plugin.saveSettings();
          new Notice(`Saved view “${nv.name}”`);
        }).open();
      }));
      if (vs.length) m.addItem((i) => i.setTitle("Delete a view…").setIcon("trash-2").onClick(() => {
        const dm = new Menu();
        for (const v of vs) dm.addItem((j) => j.setTitle(`Delete “${v.name}”`).onClick(() => { const k = this.views().findIndex((x) => x.id === v.id); if (k >= 0) this.views().splice(k, 1); void this.plugin.saveSettings(); new Notice(`Deleted “${v.name}”`); }));
        dm.showAtMouseEvent(e);
      }));
      m.showAtMouseEvent(e);
    };
  }

  private async setElnStatus(f: TFile, s: string) {
    if (!await updateElnInFile(this.app, f, (d) => { d.status = s; }, this.plugin.settings.elnLockCompleted !== false)) return;
    new Notice(`Status → ${s}`);
  }

  // ---------------------------------------------------------------- generic record module

  private pageModule(m: ModuleDef) {
    const recs = this.records(m.id);
    const extra = (el: HTMLElement) => {
      const fb = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": `Folder: ${this.folderOf(m.id)}` } });
      setIcon(fb, "folder-open");
      if (this.fixedFolder) fb.remove();
      fb.onclick = () => new FolderPrompt(this.app, m.title, this.folderOf(m.id), async (v) => { this.plugin.settings.labFolders = { ...(this.plugin.settings.labFolders ?? {}), [m.id]: v }; await this.plugin.saveSettings(); void this.renderPage(); }).open();
      if (m.id === "inventory" || m.id === "compounds") {
        const ib = el.createEl("button", { cls: "ce-lab-importbtn", attr: { "aria-label": "Add a list from another program: a CSV, Excel or DataWarrior file" } });
        setIcon(ib.createSpan(), "file-up"); ib.createSpan({ text: "Add a list…" });
        ib.onclick = (e) => {
          const mm = new Menu();
          if (this.plugin.settings.stockLists !== false) mm.addItem((i) => i.setTitle("Keep it as one list (fast, any size; .csv, .xlsx, .dwar)").setIcon("table").onClick(() => addStockFile(this.plugin, m.id as "inventory" | "compounds", (f) => { this.stock = f.path; void this.renderPage(); })));
          mm.addItem((i) => i.setTitle("Make one note per row (.csv, small lists)").setIcon("files").onClick(() => perRow()));
          mm.showAtMouseEvent(e);
        };
        const perRow = () => {
          const inp = createEl("input"); inp.type = "file"; inp.accept = ".csv,.tsv,.txt"; inp.multiple = true;
          inp.onchange = async () => {
            let total = 0, skipped = 0;
            for (const file of Array.from(inp.files ?? [])) {
              const text = await file.text(), n = text.split("\n").length - 1;
              if (n > 300 && !(await askConfirm(this.app, `${file.name} has about ${n} rows. This makes ${n} notes, which can slow Obsidian down. “Keep it as one list” does not.`, "Make the notes"))) continue;
              const r = await importCsv(this.plugin, m, this.folderOf(m.id), text); total += r.created; skipped += r.skipped; }
            new Notice(`Imported ${total} item(s)${skipped ? `, ${skipped} already present` : ""}`);
            window.setTimeout(() => void this.renderPage(), 800);
          };
          inp.click();
        };
      }
      const ex = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Copy table (Excel)" } });
      setIcon(ex, "sheet");
      ex.onclick = async () => {
        const cols = m.fields.filter((f) => f.t !== "smiles" || m.structure);
        const lines = [["file", "status", ...cols.map((c) => c.l)].join("\t"), ...recs.map((r) => [r.file.basename, r.status, ...cols.map((c) => str(r.fm[c.k]))].join("\t"))];
        await navigator.clipboard.writeText(lines.join("\n")); new Notice(`${recs.length} rows copied`);
      };
    };
    this.head(m.title, m.sub, { l: m.newLabel, run: () => this.newRecord(m.id) }, extra);
    if (this.stockTabs(m.id, recs.length)) return;
    const counts = new Map<string, number>();
    for (const r of recs) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
    const list = () => {
      body.empty();
      let f = recs.filter((r) => (!this.filter || r.status === this.filter) && (!this.q || this.q.split(/\s+/).every((w) => r.search.includes(w))));
      if (this.subQuery) f = f.filter((r) => { try { return r.smiles && substructureMatch(parseAny(r.smiles), this.subQuery!); } catch { return false; } });
      if (!f.length) {
        const e = body.createDiv({ cls: "ce-lab-emptybig" });
        setIcon(e.createDiv({ cls: "ce-lab-emptyicon" }), m.icon);
        e.createDiv({ text: recs.length ? "Nothing matches the filter." : `No ${m.title.toLowerCase()} yet.` });
        if (!recs.length) { e.createDiv({ cls: "ce-lab-muted", text: `Notes in “${this.folderOf(m.id)}/” or tagged #${m.tags[0]} appear here.` }); const b = e.createEl("button", { cls: "mod-cta", text: "+ " + m.newLabel }); b.onclick = () => this.newRecord(m.id); }
        return;
      }
      const t0 = today();
      const statusMenu = (r: Rec, e: MouseEvent) => { if (!m.statuses) return; const mm = new Menu(); for (const s of m.statuses) mm.addItem((i) => i.setTitle(s).onClick(() => this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { fm.status = s; fm.last_updated = t0; }))); mm.showAtMouseEvent(e); };
      const actions = (el: HTMLElement, r: Rec) => {
        const acts = (m.actions ?? []).filter((a) => a.when(r.fm));
        const wrap = el.createDiv({ cls: "ce-lab-acts" });
        for (const a of acts.slice(0, 2)) {
          const b = wrap.createEl("button", { cls: "ce-lab-act", attr: { "aria-label": a.l } });
          setIcon(b.createSpan(), a.icon); b.createSpan({ cls: "ce-lab-actl", text: a.l });
          b.onclick = (e) => { e.stopPropagation(); void this.runAction(a, r); };
        }
        const more = wrap.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "More" } });
        setIcon(more, "more-horizontal");
        more.onclick = (e) => {
          e.stopPropagation();
          const mm = new Menu();
          for (const a of acts) mm.addItem((i) => i.setTitle(a.l).setIcon(a.icon).onClick(() => this.runAction(a, r)));
          mm.addSeparator();
          mm.addItem((i) => i.setTitle("Open note").setIcon("file").onClick(() => this.openNote(r.file)));
          mm.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => void this.app.workspace.getLeaf("tab").openFile(r.file)));
          if (m.structure) mm.addItem((i) => i.setTitle("Edit structure…").setIcon("hexagon").onClick(() => this.plugin.openEditor(r.smiles || null, (res) => this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { fm.smiles = res.smiles; }), { title: r.title })));
          mm.showAtMouseEvent(e);
        };
      };
      const alertOf = (r: Rec) => m.alert?.(r.fm, t0);
      if (this.mode === "cards" && m.structure) {
        const g = body.createDiv({ cls: "ce-lab-grid" });
        for (const r of f) {
          const c = g.createDiv({ cls: "ce-lab-card" });
          c.onclick = () => this.openNote(r.file);
          const h = c.createDiv({ cls: "ce-lab-cardh" });
          h.createSpan({ cls: "ce-lab-strong ce-lab-ellipsis", text: r.title });
          if (m.statuses) this.badge(h, r.status, (e) => statusMenu(r, e));
          this.structSlot(c, r.smiles, 100);
          const p = r.smiles ? propsOf(r.smiles) : null;
          c.createDiv({ cls: "ce-lab-muted", text: [p?.formula, p?.mw ? p.mw.toFixed(2) + " g/mol" : "", r.fm.cas ? "CAS " + str(r.fm.cas) : "", r.fm.location].filter(Boolean).join(" · ") });
          const a = alertOf(r);
          if (a) c.createDiv({ cls: "ce-lab-flag", text: "⚠ " + a });
          actions(c, r);
        }
      } else {
        const cols = m.fields.filter((x) => x.col);
        const t = body.createDiv({ cls: "ce-lab-tablewrap" }).createEl("table", { cls: "ce-lab-table" });
        const hr = t.createEl("thead").createEl("tr");
        if (m.structure) hr.createEl("th", { text: "Structure" });
        for (const c of cols) hr.createEl("th", { text: c.l });
        if (m.structure) hr.createEl("th", { text: "Formula / MW" });
        if (m.statuses) hr.createEl("th", { text: "Status" });
        hr.createEl("th");
        const tb = t.createEl("tbody");
        for (const r of f) {
          const tr = tb.createEl("tr");
          tr.onclick = () => this.openNote(r.file);
          if (m.structure) this.structSlot(tr.createEl("td", { cls: "ce-lab-tdstruct" }), r.smiles, 54);
          cols.forEach((c, i) => {
            const td = tr.createEl("td", { text: str(r.fm[c.k]) || (i === 0 ? r.title : "") });
            if (i === 0) { td.addClass("ce-lab-strong"); const a = alertOf(r); if (a) td.createDiv({ cls: "ce-lab-flag", text: "⚠ " + a }); }
            if (c.t === "date" && r.fm[c.k] && daysBetween(t0, str(r.fm[c.k])) < 0 && c.k !== "last_reviewed") td.addClass("is-overdue");
          });
          if (m.structure) { const p = r.smiles ? propsOf(r.smiles) : null; tr.createEl("td", { cls: "ce-lab-muted", text: p ? `${p.formula} · ${p.mw.toFixed(2)}` : "" }); }
          if (m.statuses) { const td = tr.createEl("td"); this.badge(td, r.status, (e) => statusMenu(r, e)); const who = r.fm.checked_out_by || r.fm.booked_by; if (who) td.createDiv({ cls: "ce-lab-muted", text: str(who) }); }
          actions(tr.createEl("td", { cls: "ce-lab-tdacts" }), r);
        }
      }
    };
    this.toolbar({ statuses: m.statuses, counts, placeholder: `Search ${m.title.toLowerCase()}…`, modes: m.structure, onChange: list, extra: m.structure ? (el) => {
      const sb = el.createEl("button", { cls: "ce-lab-chip" + (this.subQuery ? " is-on" : ""), text: this.subQuery ? "Substructure ✕" : "Substructure…" });
      setIcon(sb.createSpan({ cls: "ce-lab-chipicon" }), "search");
      sb.onclick = () => {
        if (this.subQuery) { this.subQuery = null; void this.renderPage(); return; }
        this.drawQuery();
      };
    } : undefined });
    const body = this.main.createDiv({ cls: "ce-lab-body" });
    list();
  }

  /** Notes or one of the list files of this folder. True when a list is shown. */
  private stockTabs(id: PageId, notes: number): boolean {
    if (id !== "inventory" && id !== "compounds") return false;
    const files = stockFiles(this.plugin, id, this.folderOf(id)), draw = this.focus === "structure";
    this.focus = undefined;
    if (draw && !files.length) { window.setTimeout(() => this.drawQuery(), 0); return false; }
    if (!files.length) return false;
    if (this.stock === undefined || (this.stock && !files.some((f) => f.path === this.stock))) this.stock = draw || !notes ? files[0].path : "";
    const tabs = this.main.createDiv({ cls: "ce-lab-toolbar" }).createDiv({ cls: "ce-lab-chips" });
    const tab = (path: string, text: string) => { const b = tabs.createEl("button", { cls: "ce-lab-chip" + (this.stock === path ? " is-on" : ""), text }); b.onclick = () => { this.stock = path; this.stockStart = null; void this.renderPage(); }; return b; };
    tab("", `Notes ${notes}`);
    for (const f of files) { const b = tab(f.path, f.name); void loadStock(this.plugin, f).then((l) => { if (b.isConnected) b.setText(`${f.name} ${l.rows.length}`); }, () => { /* said in the list */ }); }
    const file = files.find((f) => f.path === this.stock);
    if (!file) return false;
    const panel = new StockPanel(this.plugin, this.main.createDiv(), file, { ...this.stockStart, draw });
    this.stockStart = null;
    this.stockPanel = { path: file.path, panel: this.addChild(panel) };
    return true;
  }
  private drawQuery() { this.plugin.openEditor(null, (res) => { this.subQuery = res.doc; void this.renderPage(); }, { title: "Draw substructure query", saveLabel: "Search" }); }

  private async runAction(a: MAction, r: Rec) {
    const ctx: ActCtx = { plugin: this.plugin, user: this.plugin.settings.userName || "me", today: today(), rec: r, view: this };
    if (a.fm) { await this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { void a.run(fm, ctx); }); new Notice(`${r.title}: ${a.l}`); }
    else await a.run(r.fm, ctx);
  }

  newRecord(id: PageId, preset: Fm = {}) {
    const m = MOD.get(id)!;
    new RecordModal(this.plugin, m, preset, async (fm) => {
      const folder = normalizePath(this.folderOf(id) || m.folder);
      if (!this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder).catch(() => {});
      const data: Fm = { tags: [m.tags[0]], ...fm };
      if (m.statuses && !data.status) data.status = m.statuses[0];
      if (id === "orders" && !data.requester) data.requester = this.plugin.settings.userName || "";
      if (id === "protocols" && !data.author) data.author = this.plugin.settings.userName || "";
      if (data.smiles) { const p = propsOf(str(data.smiles)); if (p) { data.formula = p.formula; data.mw = +p.mw.toFixed(3); } }
      data.created = today();
      const safe = String((fm.name as string) || m.newLabel).replace(/[\\/:*?"<>|#^[\]]/g, "-").trim();
      let path = normalizePath(`${folder}/${safe}.md`), k = 2;
      while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(`${folder}/${safe} ${k++}.md`);
      const file = await this.app.vault.create(path, `---\n${stringifyYaml(data)}---\n${m.body(data)}`);
      new Notice(`Created ${file.basename}`);
      void this.app.workspace.getLeaf("tab").openFile(file);
    }).open();
  }

  // ---------------------------------------------------------------- analytics (characterisation readiness)

  private pageAnalytics() {
    const m = MOD.get("analytics")!;
    const metrics = (this.plugin.settings.charMetrics || "hnmr, cnmr, hrms, ir, mp").split(",").map((s) => s.trim()).filter(Boolean);
    const label = (k: string) => ({ hnmr: "¹H NMR", cnmr: "¹³C NMR", fnmr: "¹⁹F NMR", pnmr: "³¹P NMR", hrms: "HRMS", ir: "IR", mp: "m.p.", ea: "EA", xray: "X-ray", hplc: "HPLC", rf: "Rf" } as Record<string, string>)[k.toLowerCase()] ?? k.toUpperCase();
    const recs = this.records("analytics");
    const done = (v: unknown) => !!v && v !== "false" && v !== false && v !== "✗";
    this.head(m.title, m.sub, { l: m.newLabel, run: () => this.newRecord("analytics", Object.fromEntries(metrics.map((k) => [k, false]))) }, (el) => {
      const b = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Edit tracked analyses" } });
      setIcon(b, "sliders-horizontal");
      b.onclick = () => new FolderPrompt(this.app, "Tracked analyses (YAML keys, comma-separated)", this.plugin.settings.charMetrics || "hnmr, cnmr, hrms, ir, mp", async (v) => { this.plugin.settings.charMetrics = v; await this.plugin.saveSettings(); void this.renderPage(); }, "Analyses").open();
    });
    const scores = recs.map((r) => metrics.length ? Math.round((100 * metrics.filter((k) => done(r.fm[k])).length) / metrics.length) : 0);
    const kpi = this.main.createDiv({ cls: "ce-lab-kpis" });
    const tile = (v: string | number, l: string) => { const k = kpi.createDiv({ cls: "ce-lab-kpi" }); k.createDiv({ cls: "ce-lab-kpiv", text: String(v) }); k.createDiv({ cls: "ce-lab-kpil", text: l }); };
    tile(recs.length, "compounds tracked"); tile(scores.filter((s) => s === 100).length, "fully characterised"); tile(scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) + "%" : "–", "average readiness");
    const list = () => {
      body.empty();
      const f = recs.map((r, i) => ({ r, s: scores[i] })).filter(({ r }) => !this.q || r.search.includes(this.q));
      if (!f.length) { body.createDiv({ cls: "ce-lab-empty", text: recs.length ? "Nothing matches." : `No compounds in “${this.plugin.settings.labFolders?.analytics ?? m.folder}/” (or tagged #characterization) yet.` }); return; }
      const t = body.createDiv({ cls: "ce-lab-tablewrap" }).createEl("table", { cls: "ce-lab-table ce-lab-chartable" });
      const hr = t.createEl("thead").createEl("tr");
      for (const x of ["Structure", "Compound", ...metrics.map(label), "Readiness"]) hr.createEl("th", { text: x });
      const tb = t.createEl("tbody");
      for (const { r, s } of f) {
        const tr = tb.createEl("tr");
        this.structSlot(tr.createEl("td", { cls: "ce-lab-tdstruct" }), r.smiles, 54);
        const nm = tr.createEl("td", { cls: "ce-lab-strong ce-lab-link", text: r.title }); nm.onclick = () => this.openNote(r.file);
        for (const k of metrics) {
          const v = r.fm[k], isLink = typeof v === "string" && v.includes("[[");
          const td = tr.createEl("td", { cls: "ce-lab-cell" });
          const b = td.createEl("button", { cls: "ce-lab-check " + (isLink ? "is-link" : done(v) ? "is-done" : "is-miss"), attr: { "aria-label": typeof v === "string" ? v : label(k) } });
          setIcon(b, isLink ? "paperclip" : done(v) ? "check" : "minus");
          b.onclick = (e) => {
            const mm = new Menu();
            if (isLink) mm.addItem((i) => i.setTitle("Open " + v.replace(/[[\]]/g, "")).setIcon("link").onClick(() => { const tf = this.app.metadataCache.getFirstLinkpathDest(v.replace(/^\[\[|\]\]$/g, "").split("|")[0], r.file.path); if (tf) this.openNote(tf); }));
            mm.addItem((i) => i.setTitle("Mark done").setIcon("check").onClick(() => this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { fm[k] = true; })));
            mm.addItem((i) => i.setTitle("Link spectrum / note…").setIcon("paperclip").onClick(() => new FolderPrompt(this.app, `${label(k)} — link or value`, typeof v === "string" ? v : "[[]]", (nv) => this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { fm[k] = nv; }), "Value").open()));
            mm.addItem((i) => i.setTitle("Mark missing").setIcon("x").onClick(() => this.app.fileManager.processFrontMatter(r.file, (fm: Fm) => { fm[k] = false; })));
            mm.showAtMouseEvent(e);
          };
        }
        const pc = tr.createEl("td");
        const bar = pc.createDiv({ cls: "ce-lab-bar " + (s === 100 ? "is-good" : s >= 60 ? "is-mid" : "is-bad") });
        bar.createDiv({ cls: "ce-lab-barfill" }).setCssStyles({ width: s + "%" });
        pc.createDiv({ cls: "ce-lab-muted", text: s + "%" });
      }
    };
    this.toolbar({ placeholder: "Search compounds…", onChange: list });
    const body = this.main.createDiv({ cls: "ce-lab-body" });
    list();
  }

  // ---------------------------------------------------------------- gallery

  private async pageGallery() {
    this.head("Gallery", "Every structure in your vault — files and note blocks");
    const exts = new Set(["mol", "sdf", "sd", "rxn", "cdxml", "ket", "cml", "xyz", "mol2", "chemedit", "smi"]);
    const folder = this.folderOf("gallery");
    const body0 = this.main.createDiv({ cls: "ce-lab-muted", text: "Scanning vault…" });
    const items: Array<{ f: TFile; kind: string; data: string | null }> = [];
    let k = 0;
    for (const f of this.app.vault.getFiles()) {
      if (folder && !f.path.startsWith(folder + "/")) continue;
      const e = f.extension.toLowerCase();
      if (exts.has(e)) { items.push({ f, kind: e === "sd" ? "sdf" : e, data: null }); continue; }
      if (e !== "md") continue;
      const ck = f.path + "@" + f.stat.mtime;
      let hit = SCAN_CACHE.get(ck);
      if (hit === undefined) {
        const c = this.app.metadataCache.getFileCache(f);
        hit = null;
        if (c?.sections?.some((x) => x.type === "code")) {
          const txt = await this.app.vault.cachedRead(f);
          const m = /```(smiles|mol|chemedit)\s*\n([\s\S]*?)\n```/.exec(txt);
          if (m && m[2].trim()) hit = { kind: m[1], data: m[2].trim() };
        }
        SCAN_CACHE.set(ck, hit);
        if (++k % 40 === 0) await new Promise((r) => window.setTimeout(r, 0)); // keep UI responsive
      }
      if (hit) items.push({ f, kind: hit.kind, data: hit.data });
    }
    body0.remove();
    items.sort((a, b) => a.f.basename.localeCompare(b.f.basename));
    const kinds = [...new Set(items.map((i) => i.kind))];
    const PAGE = this.embed?.limit ?? 60;
    let shown = PAGE;
    const list = () => {
      body.empty();
      const f = items.filter((i) => (!this.filter || i.kind === this.filter) && (!this.q || i.f.path.toLowerCase().includes(this.q)));
      if (!f.length) { body.createDiv({ cls: "ce-lab-empty", text: "No structures found." }); return; }
      body.createDiv({ cls: "ce-lab-muted ce-lab-count", text: `${f.length} structures` });
      const g = body.createDiv({ cls: "ce-lab-grid is-dense" });
      for (const it of f.slice(0, shown)) {
        const c = g.createDiv({ cls: "ce-lab-card" });
        c.onclick = () => this.openNote(it.f);
        const s = c.createDiv({ cls: "ce-lab-struct is-loading" });
        s.dataset.h = "100";
        if (it.data) { s.dataset.struct = it.data; s.dataset.key = it.f.path + "@" + it.f.stat.mtime; if (it.kind === "mol") s.dataset.fmt = "mol"; }
        else s.dataset.file = it.f.path;
        this.observer?.observe(s);
        const ft = c.createDiv({ cls: "ce-lab-cardf" });
        ft.createSpan({ cls: "ce-lab-ellipsis", text: it.f.basename });
        ft.createSpan({ cls: "ce-lab-ext", text: it.kind });
      }
      if (f.length > shown) { const more = body.createEl("button", { cls: "ce-lab-more", text: `Show more (${f.length - shown} left)` }); more.onclick = () => { shown += PAGE * 2; list(); }; }
    };
    this.toolbar({ statuses: kinds, placeholder: "Search file names…", onChange: () => { shown = PAGE; list(); }, extra: (el) => {
      const fb = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Limit to folder" } });
      setIcon(fb, "folder-open");
      if (this.fixedFolder) fb.remove();
      fb.onclick = () => new FolderPrompt(this.app, "Gallery (empty = whole vault)", folder, async (v) => { this.plugin.settings.labFolders = { ...(this.plugin.settings.labFolders ?? {}), gallery: v }; await this.plugin.saveSettings(); void this.renderPage(); }).open();
      const rb = el.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Rescan" } });
      setIcon(rb, "refresh-cw");
      rb.onclick = () => { SCAN_CACHE.clear(); SVG_CACHE.clear(); void this.renderPage(); };
    } });
    const body = this.main.createDiv({ cls: "ce-lab-body" });
    list();
  }

  // ---------------------------------------------------------------- calculators

  private pageCalculators() {
    this.head("Calculators", "Tap a calculator to insert it into the current note (or a new note)");
    void refreshMyCalcs(this.plugin).then(() => { if (this.page === "calculators" && myCalcs().length) this.refreshAll(); });
    for (const g of ["Mine", "Organic", "Analytical", "Bio", "Polymer", "HTE", "General"]) {
      if (g === "Mine" && !myCalcs().length) continue;
      this.main.createDiv({ cls: "ce-lab-sectionh", text: g });
      const grid = this.main.createDiv({ cls: "ce-lab-calcgrid" });
      const items = g === "Mine" ? [...myCalcs().map((m) => ({ id: "my:" + m.path, title: m.title, icon: m.icon, desc: m.desc || "Your own calculator" })), { id: "custom", title: "New: my own formulas", icon: "plus", desc: "Write your own steps: units convert and errors propagate. Save it here to use it again." }] : g === "General" ? [{ id: "units", title: "Units and uncertainty", icon: "ruler", desc: "Type quantities as you would on paper: units convert and errors propagate." }] : g === "HTE" ? [{ id: "hte", title: "HTE plate screen", icon: "grid-3x3", desc: "Rows x columns plate map: what varies, what goes in every well, the yields and the dispense list." }] : CALCS.filter((c) => c.group === g);
      for (const c of items) {
        const b = grid.createDiv({ cls: "ce-lab-calccard", attr: { role: "button", tabindex: "0" } });
        setIcon(b.createDiv({ cls: "ce-lab-calcicon" }), c.icon);
        b.createDiv({ cls: "ce-lab-strong", text: c.title });
        b.createDiv({ cls: "ce-lab-muted", text: c.desc });
        b.onclick = () => this.insertCalc(c.id);
      }
    }
  }

  /** Insert text into the note you were last editing; returns false when no note is open. */
  insertIntoLastNote(block: string): boolean {
    const md = this.lastMd && this.app.workspace.getLeavesOfType("markdown").some((l) => l.view === this.lastMd) ? this.lastMd : null;
    if (!md?.editor || !md.file) return false;
    md.editor.replaceSelection(block);
    void this.app.workspace.revealLeaf(md.leaf);
    new Notice(`Inserted into ${md.file.basename}`);
    return true;
  }
  /** Insert a block into the last note, or copy it when no note is open. */
  async insertBlockText(block: string, label: string) {
    if (this.insertIntoLastNote("\n" + block)) return;
    await navigator.clipboard.writeText(block).catch(() => {});
    new Notice(`${label}: open a note first — the block was copied to the clipboard`);
  }

  private async insertCalc(id: string) {
    const block = "\n" + (id === "units" ? UNITS_BLOCK : calcBlock(id));
    if (this.insertIntoLastNote(block)) return;
    const dir = "Calculations";
    if (!this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir).catch(() => {});
    const mine = id.startsWith("my:") ? myCalcs().find((m) => m.path === id.slice(3))?.title : id === "custom" ? "My calculator" : undefined;
    const name = `${dir}/${(mine ?? CALC_BY_ID.get(id)?.title ?? (id === "units" ? "Units" : "HTE screen")).replace(/[\\/:*?"<>|]/g, "-")} ${today()}.md`;
    let path = normalizePath(name), k = 2;
    while (this.app.vault.getAbstractFileByPath(path)) path = normalizePath(name.replace(/\.md$/, ` ${k++}.md`));
    const f = await this.app.vault.create(path, `---\ntags: [calculation]\n---\n${block}`);
    void this.app.workspace.getLeaf("tab").openFile(f);
  }
}

const SVG_CACHE = new Map<string, string>();
const SCAN_CACHE = new Map<string, { kind: string; data: string } | null>();
const propCache = new Map<string, { formula: string; mw: number } | null>();
function propsOf(smi: string) {
  if (!propCache.has(smi)) { try { const p = computeProperties(parseAny(smi), "all"); propCache.set(smi, p ? { formula: p.formula.replace(/\d/g, (c) => "₀₁₂₃₄₅₆₇₈₉"[+c]), mw: p.mw } : null); } catch { propCache.set(smi, null); } }
  return propCache.get(smi)!;
}

// ---------------------------------------------------------------- modals

class FolderPrompt extends Modal {
  constructor(app: App, private label: string, private value: string, private onOk: (v: string) => void | Promise<void>, private field = "Folder") { super(app); }
  onOpen() {
    this.titleEl.setText(this.label);
    let v = this.value;
    new Setting(this.contentEl).setName(this.field).addText((t) => { t.setValue(v).onChange((x) => (v = x)); window.setTimeout(() => t.inputEl.focus(), 30); t.inputEl.onkeydown = (e) => { if (e.key === "Enter") { void this.onOk(v.trim().replace(/\/$/, "")); this.close(); } }; });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(() => { void this.onOk(v.trim().replace(/\/$/, "")); this.close(); }));
  }
  onClose() { this.contentEl.empty(); }
}

/** Small "what is this?" dialog for a feature that lives in a code block: description, example, insert / copy. */
class FeatureModal extends Modal {
  constructor(private lab: LabCore, private title: string, private desc: string, private code: string, private extra?: { l: string; run: () => void }) { super(lab.app); }
  onOpen() {
    this.titleEl.setText(this.title);
    const c = this.contentEl;
    c.createDiv({ text: this.desc });
    c.createEl("pre", { cls: "ce-fb-info", text: this.code });
    const row = new Setting(c);
    if (this.extra) row.addButton((b) => b.setButtonText(this.extra!.l).onClick(() => { this.close(); this.extra!.run(); }));
    row.addButton((b) => b.setButtonText("Copy").onClick(async () => { await navigator.clipboard.writeText(this.code).catch(() => {}); new Notice("Copied"); }));
    row.addButton((b) => b.setButtonText("Insert into note").setCta().onClick(() => { this.close(); void this.lab.insertBlockText(this.code, this.title); }));
  }
  onClose() { this.contentEl.empty(); }
}

class RecordModal extends Modal {
  private fm: Fm;
  constructor(private plugin: ChemEditPlugin, private m: ModuleDef, preset: Fm, private onOk: (fm: Fm) => void | Promise<void>) { super(plugin.app); this.fm = { ...preset }; }
  onOpen() {
    this.modalEl.addClass("ce-lab-modal");
    this.titleEl.setText(this.m.newLabel);
    this.draw();
  }
  private draw() {
    const c = this.contentEl;
    c.empty();
    if (this.m.structure) {
      const sw = c.createDiv({ cls: "ce-lab-modalstruct" });
      const pv = sw.createDiv({ cls: "ce-lab-struct" });
      if (this.fm.smiles) { try { setSvg(pv, this.plugin.svgFor(parseAny(str(this.fm.smiles)), { maxHeight: 140, padding: 4 })); } catch { pv.setText("Invalid structure"); } }
      else { pv.addClass("is-empty"); pv.setText("No structure yet"); }
      const bs = sw.createDiv({ cls: "ce-lab-modalbtns" });
      bs.createEl("button", { text: "Draw…" }).onclick = () => this.plugin.openEditor(str(this.fm.smiles) || null, (r) => { this.fm.smiles = r.smiles; this.draw(); }, { title: str(this.fm.name) || "Structure" });
      bs.createEl("button", { text: "From name or CAS" }).onclick = async () => {
        const typed = str(this.fm.cas).trim(), nm = str(this.fm.name).trim() || typed;
        if (!nm) { new Notice("Enter a name or CAS number first"); return; }
        new Notice(`Looking up ${nm}…`);
        const s = (await this.plugin.resolveName(nm)) ?? (typed && typed !== nm ? await this.plugin.resolveName(typed) : null);
        if (!s) { new Notice("Not found"); return; }
        this.fm.smiles = s;
        if (!typed && this.m.fields.some((f) => f.k === "cas")) {
          const cas = await lookupCas({ smiles: s });
          if (cas) { this.fm.cas = cas; new Notice(`CAS ${cas} (PubChem). Please check it against the bottle.`); }
        }
        this.draw();
      };
    }
    for (const f of this.m.fields) {
      if (f.t === "smiles") {
        new Setting(c).setName(f.l).addText((t) => t.setPlaceholder("CCO").setValue(str(this.fm.smiles)).onChange((v) => (this.fm.smiles = v.trim())).inputEl.addEventListener("change", () => this.draw()));
        continue;
      }
      const s = new Setting(c).setName(f.l);
      if (f.t === "select") s.addDropdown((d) => { for (const o of f.opts ?? []) d.addOption(o, o); d.setValue(str(this.fm[f.k]) || (f.opts?.[0] ?? "")); this.fm[f.k] = d.getValue(); d.onChange((v) => (this.fm[f.k] = v)); });
      else s.addText((t) => { t.setPlaceholder(f.ph ?? (f.t === "date" ? "YYYY-MM-DD" : "")).setValue(str(this.fm[f.k])).onChange((v) => { if (v.trim()) this.fm[f.k] = f.t === "num" ? +v : v.trim(); else delete this.fm[f.k]; }); if (f.t === "date") t.inputEl.type = "date"; });
    }
    if (this.m.statuses) new Setting(c).setName("Status").addDropdown((d) => { for (const o of this.m.statuses!) d.addOption(o, o); d.setValue(str(this.fm.status) || this.m.statuses![0]); d.onChange((v) => (this.fm.status = v)); });
    new Setting(c).addButton((b) => b.setButtonText("Cancel").onClick(() => this.close())).addButton((b) => b.setButtonText("Create").setCta().onClick(() => {
      if (!str(this.fm.name).trim()) { new Notice("Name is required"); return; }
      void this.onOk(this.fm); this.close();
    }));
  }
  onClose() { this.contentEl.empty(); }
}

export { docToSmiles, fmtMass };

/** Pick a compound from the Compounds library or Inventory (used by the ELN “+ Reagent” menu). */
export interface PickedCompound { name: string; smiles: string; src: string; extra: string; cas?: string; lot?: string; mw?: number }
/** Every record of the compounds library and the inventory. */
export function listCompounds(plugin: ChemEditPlugin): PickedCompound[] {
    const out: PickedCompound[] = [];
    for (const id of ["compounds", "inventory"] as const) {
      const m = MOD.get(id)!;
      const folder = (plugin.settings.labFolders?.[id] ?? m.folder).replace(/\/$/, "");
      for (const f of plugin.app.vault.getMarkdownFiles()) {
        const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
        if (!fm || !(f.path.startsWith(folder + "/") || hasTag(fm, m.tags))) continue;
        const mw = Number(fm.mw);
        out.push({ name: str(fm.name) || f.basename, smiles: str(fm.smiles), src: id === "compounds" ? "Library" : "Inventory", extra: [fm.cas ? "CAS " + str(fm.cas) : "", str(fm.location), str(fm.amount), id === "inventory" && ["Empty", "Low"].includes(str(fm.status)) ? str(fm.status).toLowerCase() : ""].filter(Boolean).join(" · "), cas: str(fm.cas) || undefined, lot: str(fm.lot) || undefined, mw: isFinite(mw) && mw > 0 ? mw : undefined });
      }
    }
    return out;
}
export class CompoundPicker extends FuzzySuggestModal<PickedCompound> {
  constructor(private plugin: ChemEditPlugin, private onPick: (c: PickedCompound) => void) {
    super(plugin.app);
    this.setPlaceholder("Search compounds library & inventory…");
    void stockSuggestions(plugin).then((l) => { this.lists = l.map((r) => ({ name: r.name, get smiles() { return r.smiles ?? ""; }, src: r.src, extra: [r.cas ? "CAS " + r.cas : "", r.extra ?? ""].filter(Boolean).join(" · "), cas: r.cas, lot: r.lot, mw: r.mw })); if (l.length) this.inputEl.dispatchEvent(new Event("input")); });
  }
  private lists: PickedCompound[] = [];
  getItems() { return [...listCompounds(this.plugin), ...this.lists]; }
  getItemText(i: PickedCompound) { return `${i.name} — ${i.src}${i.extra ? " · " + i.extra : ""}`; }
  onChooseItem(i: PickedCompound) { this.onPick(i); }
}

// ---------------------------------------------------------------- CSV import

export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\uFEFF/, "");
  const first = t.split(/\r?\n/)[0] ?? "";
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : first.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; row.push(cell); if (row.some((c) => c.trim())) rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

async function importCsv(plugin: ChemEditPlugin, m: ModuleDef, folder: string, text: string) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { created: 0, skipped: 0 };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const C = { name: col("product", "name", "compound", "chemical"), cas: col("cas"), mw: col("mol weight", "mw", "molecular weight"), qty: col("quantity", "amount"), unit: col("unit"), building: col("building"), room: col("room"), storage: col("storage", "location"), smiles: col("smiles"), barcode: col("barcode", "id"), purity: col("concentration", "purity"), quality: col("quality", "grade"), expiry: col("use before", "expiry", "expiration"), lot: col("batch", "lot"), article: col("article", "catalog"), owner: col("buyer", "owner"), comments: col("comments", "notes"), supplier: col("supplier", "vendor", "brand") };
  if (C.name < 0) { new Notice("CSV: no name/product column found"); return { created: 0, skipped: 0 }; }
  const app = plugin.app;
  const dir = normalizePath(folder);
  if (!app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
  const existing = new Set<string>();
  for (const f of app.vault.getMarkdownFiles()) { const fm = app.metadataCache.getFileCache(f)?.frontmatter; if (fm?.barcode) existing.add(str(fm.barcode)); }
  const get = (r: string[], i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
  let created = 0, skipped = 0;
  for (const r of rows.slice(1)) {
    const name = get(r, C.name).replace(/<br\s*\/?>/gi, "").replace(/\s+/g, " ").replace(/\s*\((mass|volume|massa)\)\s*$/i, "").trim();
    if (!name) continue;
    const barcode = get(r, C.barcode);
    if (barcode && existing.has(barcode)) { skipped++; continue; }
    const fm: Fm = { tags: [m.tags[0]], name };
    const cas = get(r, C.cas); if (cas) fm.cas = cas;
    let smi = get(r, C.smiles).replace(/\s*\|.*\|\s*$/, ""); // drop ChemAxon extensions
    if (smi) { try { parseAny(smi, "smiles"); fm.smiles = smi; } catch { fm.smiles_raw = smi; } }
    const mw = parseFloat(get(r, C.mw).replace(",", ".")); if (isFinite(mw) && mw > 0) fm.mw = +mw.toFixed(3);
    else if (fm.smiles) { const p = propsOf(str(fm.smiles)); if (p) fm.mw = +p.mw.toFixed(3); }
    if (fm.smiles) { const p = propsOf(str(fm.smiles)); if (p) fm.formula = p.formula.replace(/[₀-₉]/g, (c) => String("₀₁₂₃₄₅₆₇₈₉".indexOf(c))); }
    const q = get(r, C.qty).replace(",", "."), u = get(r, C.unit); if (q) fm.amount = `${q} ${u}`.trim();
    const loc = [get(r, C.room), get(r, C.storage)].filter(Boolean).join(" / "); if (loc) fm.location = loc;
    if (C.building >= 0 && get(r, C.building)) fm.building = get(r, C.building);
    const pur = get(r, C.purity) || get(r, C.quality); if (pur) fm.purity = pur;
    const exp = get(r, C.expiry); if (exp && exp !== "0") fm.expiry = exp;
    for (const [k, i] of [["lot", C.lot], ["catalog", C.article], ["owner", C.owner], ["supplier", C.supplier], ["comments", C.comments]] as const) { const v = get(r, i); if (v) fm[k] = v; }
    if (/glyme|dimethyl ether|methoxyethyl ether|hydrate|complex|·/i.test(name) && fm.mw) fm.mw_check = "verify MW — database values often omit the bound solvent/water";
    if (barcode) { fm.barcode = barcode; existing.add(barcode); }
    if (m.statuses) fm.status = m.statuses[0];
    fm.imported = today();
    const safe = `${name}${barcode ? ` (${barcode})` : ""}`.replace(/[\\/:*?"<>|#^[\]]/g, "-").slice(0, 120);
    let path = normalizePath(`${dir}/${safe}.md`), k = 2;
    while (app.vault.getAbstractFileByPath(path)) path = normalizePath(`${dir}/${safe} ${k++}.md`);
    await app.vault.create(path, `---\n${stringifyYaml(fm)}---\n${m.body(fm)}`);
    created++;
  }
  return { created, skipped };
}

/** Open this plugin's settings tab (private API, guarded). */
function openSettings(app: App, id: string) {
  const st = (app as unknown as { setting?: { open?: () => void; openTabById?: (id: string) => void } }).setting;
  st?.open?.(); st?.openTabById?.(id);
}
/** Run a command by id (private API, guarded). */
function runCommand(app: App, id: string) {
  (app as unknown as { commands?: { executeCommandById?: (id: string) => boolean } }).commands?.executeCommandById?.(id);
}
