// Context panel: a side pane that follows the experiment or compound you are looking at.
// It shows the structure and its properties, whether the compound is on the shelf, where the experiment sits in the
// route (what made it, what it makes, the other attempts at the same step), look-up links and a few actions.
// The same class runs in the Obsidian side bar (ContextView) and in the desktop app (mounted by pwa/src/contextview.ts).
// Nothing here talks to the internet: look-up links only open when you click them.

import { ItemView, TFile, WorkspaceLeaf, debounce, setIcon } from "obsidian";
import { openOnline } from "./net";
import type ChemEditPlugin from "./main";
import { loadExperiments, canonSmiles } from "./synthmap";
import { MODULES } from "./lab";
import { buildSynthesis, contextFor, RunContext, SynthGraph, SStep, Run, ExpInput } from "../chem/synthesis";
import { DEFAULT_CONTEXT_LINKS, ContextLink, expandLink, linkUsable } from "../chem/context";
import { parseAny } from "../chem/index";
import { computeProperties } from "../chem/props";
import { setSvg } from "../render/dom";
import { str } from "../chem/util";
import { parseElnYaml } from "./eln";
import type { ElnData } from "../chem/eln";

export const CONTEXT_VIEW = "chemedit-context";

export interface ContextHooks {
  /** open a note (experiment, inventory record) */
  openNote(path: string): void;
  /** open the synthesis map with this experiment in focus (optional) */
  openMap?(path: string): void;
  /** start a new experiment with the same reactants (optional) */
  newRepeat?(path: string): void;
}

interface Shelf { path: string; name: string; where: string; amount: string; status: string; kind: "Inventory" | "Library" }

const SECTIONS: Array<{ id: string; title: string }> = [
  { id: "structure", title: "Structure" },
  { id: "shelf", title: "In the lab" },
  { id: "step", title: "This step" },
  { id: "links", title: "Look up" },
  { id: "actions", title: "Actions" },
];

/** Obsidian keeps this per device; the desktop app may not have it. */
type DeviceStore = { loadLocalStorage?: (key: string) => unknown; saveLocalStorage?: (key: string, data: unknown) => void };

export class ContextPanel {
  private exps: ExpInput[] | null = null;
  private graph: SynthGraph | null = null;
  private shelfCache: Map<string, Shelf[]> | null = null;
  private path = "";
  private token = 0;
  private closed: Set<string>;

  constructor(private plugin: ChemEditPlugin, private host: HTMLElement, private hooks: ContextHooks) {
    this.host.addClass("ce-ctx");
    this.closed = new Set(this.readClosed());
  }

  private readClosed(): string[] {
    try { const v = (this.plugin.app as DeviceStore).loadLocalStorage?.("chemedit-context-closed"); return Array.isArray(v) ? v as string[] : []; } catch { return []; }
  }
  private saveClosed() { try { (this.plugin.app as DeviceStore).saveLocalStorage?.("chemedit-context-closed", [...this.closed]); } catch { /* private mode */ } }

  /** the vault changed: forget what was read, the next show() reads again */
  invalidate() { this.exps = null; this.graph = null; this.shelfCache = null; }

  get current() { return this.path; }

  async show(path: string | null) {
    const tok = ++this.token;
    this.path = path ?? "";
    this.host.empty();
    if (!path) return this.empty("Open an experiment or a compound note, or pick one in the route map.");
    const f = this.plugin.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile) || f.extension !== "md") return this.empty("Open an experiment or a compound note.");

    if (!this.exps) { this.exps = await loadExperiments(this.plugin); this.graph = buildSynthesis(this.exps, canonSmiles); }
    if (tok !== this.token) return;
    const exp = this.exps.find((e) => e.path === path);
    const fm = (this.plugin.app.metadataCache.getFileCache(f)?.frontmatter ?? {}) as Record<string, unknown>;

    const prod = exp?.data.products?.[0];
    const smiles = exp ? str(prod?.smiles) : str(fm.smiles);
    const name = exp ? str(prod?.name) || str(exp.data.title) : str(fm.name) || f.basename;
    if (!exp && !smiles) return this.empty("This note has no structure. Open an experiment or a compound note.");

    const head = this.host.createDiv({ cls: "ce-ctx-head" });
    head.createDiv({ cls: "ce-ctx-title", text: exp ? `${exp.data.code ?? f.basename}  ${str(exp.data.title)}` : name });
    if (exp?.data.status || exp?.data.project) head.createDiv({ cls: "ce-ctx-sub", text: [exp.data.status, exp.data.project].filter(Boolean).join(" · ") });

    for (const s of SECTIONS) {
      if (s.id === "step" && !exp) continue;
      const box = this.section(s.id, s.title);
      if (!box) continue;
      if (s.id === "structure") this.drawStructure(box, smiles, name);
      else if (s.id === "shelf") await this.drawShelf(box, smiles);
      else if (s.id === "step") this.drawStep(box, exp ? contextFor(this.graph!, path) : null);
      else if (s.id === "links") this.drawLinks(box, { smiles, name });
      else if (s.id === "actions") this.drawActions(box, path, !!exp);
      if (tok !== this.token) return;
    }
  }

  private empty(msg: string) { this.host.empty(); this.host.createDiv({ cls: "ce-ctx-empty", text: msg }); }

  private section(id: string, title: string): HTMLElement | null {
    const wrap = this.host.createDiv({ cls: "ce-ctx-sec" });
    const h = wrap.createDiv({ cls: "ce-ctx-sech" });
    const ic = h.createSpan({ cls: "ce-ctx-chev" });
    h.createSpan({ text: title });
    const body = wrap.createDiv({ cls: "ce-ctx-secb" });
    const apply = () => { const c = this.closed.has(id); wrap.toggleClass("is-closed", c); ic.empty(); setIcon(ic, c ? "chevron-right" : "chevron-down"); };
    apply();
    h.onclick = () => { if (this.closed.has(id)) this.closed.delete(id); else this.closed.add(id); this.saveClosed(); apply(); };
    return body;
  }

  // ---------------------------------------------------------------- sections

  private drawStructure(box: HTMLElement, smiles: string, name: string) {
    if (!smiles) { box.createDiv({ cls: "ce-ctx-muted", text: "No product structure recorded yet." }); return; }
    try {
      const doc = parseAny(smiles, "smiles");
      const s = box.createDiv({ cls: "ce-ctx-struct" });
      setSvg(s, this.plugin.svgFor(doc, { maxHeight: 150, padding: 4 }));
      const p = computeProperties(doc, "all");
      if (p) {
        const t = box.createDiv({ cls: "ce-ctx-props" });
        for (const [k, v] of [["Formula", p.formula], ["Mass", `${p.mw.toFixed(2)} g/mol`], ["Exact mass", p.exactMass.toFixed(4)]] as const) {
          t.createSpan({ cls: "ce-ctx-k", text: k }); t.createSpan({ cls: "ce-ctx-v", text: v });
        }
      }
    } catch { box.createDiv({ cls: "ce-ctx-muted", text: `Cannot read the structure of ${name || "this compound"}.` }); }
  }

  private shelf(): Map<string, Shelf[]> {
    if (this.shelfCache) return this.shelfCache;
    const out = new Map<string, Shelf[]>();
    const folderFor = (id: string) => (this.plugin.settings.labFolders?.[id] ?? MODULES.find((m) => m.id === id)?.folder ?? "").replace(/\/$/, "");
    const dirs: Array<[string, Shelf["kind"], string]> = [[folderFor("inventory"), "Inventory", "inventory"], [folderFor("compounds"), "Library", "compound"]];
    for (const f of this.plugin.app.vault.getMarkdownFiles()) {
      const fm = this.plugin.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!fm?.smiles) continue;
      const tags = (Array.isArray(fm.tags) ? (fm.tags as unknown[]).map(str) : str(fm.tags).split(/[\s,]+/)).map((t) => t.replace(/^#/, ""));
      for (const [dir, kind, tag] of dirs) {
        if (!((dir && f.path.startsWith(dir + "/")) || tags.includes(tag))) continue;
        const c = canonSmiles(str(fm.smiles));
        if (!c) break;
        const list = out.get(c) ?? [];
        list.push({ path: f.path, name: str(fm.name) || f.basename, where: str(fm.location), amount: str(fm.amount), status: str(fm.status), kind });
        out.set(c, list);
        break;
      }
    }
    return (this.shelfCache = out);
  }

  private async drawShelf(box: HTMLElement, smiles: string) {
    const c = smiles ? canonSmiles(smiles) : null;
    const hits = c ? this.shelf().get(c) ?? [] : [];
    if (!hits.length) { box.createDiv({ cls: "ce-ctx-muted", text: smiles ? "Not in the inventory or the compound library." : "No structure to look for." }); return; }
    for (const h of hits) {
      const r = box.createDiv({ cls: "ce-ctx-row is-link" });
      r.createSpan({ cls: "ce-ctx-tag", text: h.kind });
      r.createSpan({ cls: "ce-ctx-main", text: h.name });
      const meta = [h.where, h.amount, h.status].filter(Boolean).join(" · ");
      if (meta) r.createDiv({ cls: "ce-ctx-muted", text: meta });
      r.onclick = () => this.hooks.openNote(h.path);
    }
  }

  private runRow(parent: HTMLElement, r: Run, extra = "") {
    const row = parent.createDiv({ cls: "ce-ctx-row is-link" });
    row.createSpan({ cls: "ce-ctx-main", text: r.code });
    const y = r.yieldPct !== null && isFinite(r.yieldPct) ? `${Math.round(r.yieldPct)}%` : "";
    row.createSpan({ cls: "ce-ctx-yield", text: y });
    const meta = [r.title, r.status, extra].filter(Boolean).join(" · ");
    if (meta) row.createDiv({ cls: "ce-ctx-muted", text: meta });
    row.onclick = () => this.hooks.openNote(r.path);
  }

  private stepRows(parent: HTMLElement, label: string, steps: SStep[]) {
    if (!steps.length) return;
    parent.createDiv({ cls: "ce-ctx-label", text: label });
    for (const s of steps) {
      const best = [...s.runs].sort((a, b) => (b.yieldPct ?? -1) - (a.yieldPct ?? -1))[0];
      if (best) this.runRow(parent, best, s.runs.length > 1 ? `${s.runs.length} attempts` : "");
    }
  }

  private drawStep(box: HTMLElement, c: RunContext | null) {
    if (!c) { box.createDiv({ cls: "ce-ctx-muted", text: "This experiment has no recorded reactants and product yet, so it is not on the route map." }); return; }
    this.stepRows(box, "Made from", c.madeFrom);
    this.stepRows(box, "Goes on to make", c.makes);
    if (c.variants.length) {
      box.createDiv({ cls: "ce-ctx-label", text: `Other attempts at this step (${c.variants.length})` });
      for (const r of c.variants) this.runRow(box, r);
    } else if (!c.madeFrom.length && !c.makes.length) {
      box.createDiv({ cls: "ce-ctx-muted", text: "No other experiment shares a compound with this one." });
    }
  }

  private links(): ContextLink[] {
    const l = (this.plugin.settings as unknown as { contextLinks?: ContextLink[] }).contextLinks;
    return Array.isArray(l) && l.length ? l : DEFAULT_CONTEXT_LINKS;
  }

  private drawLinks(box: HTMLElement, c: { smiles: string; name: string }) {
    const row = box.createDiv({ cls: "ce-ctx-links" });
    let n = 0;
    for (const l of this.links()) {
      if (!linkUsable(l.url, c)) continue;
      const a = row.createEl("a", { cls: "ce-ctx-link", text: l.label, href: "#" });
      a.onclick = (e) => { e.preventDefault(); openOnline(expandLink(l.url, c)); };
      n++;
    }
    if (!n) row.createDiv({ cls: "ce-ctx-muted", text: "No look-up links fit this compound." });
  }

  private drawActions(box: HTMLElement, path: string, isExp: boolean) {
    const row = box.createDiv({ cls: "ce-ctx-actions" });
    const add = (label: string, icon: string, fn: () => void) => { const b = row.createEl("button", { cls: "ce-ctx-act" }); setIcon(b.createSpan(), icon); b.createSpan({ text: label }); b.onclick = fn; };
    add("Open note", "file-text", () => this.hooks.openNote(path));
    if (isExp && this.hooks.openMap) add("Show on route map", "git-fork", () => this.hooks.openMap!(path));
    if (isExp && this.hooks.newRepeat) add("Repeat this experiment", "copy", () => this.hooks.newRepeat!(path));
  }
}

/** Obsidian side-bar view that follows the open note and map/lab selections. */
export class ContextView extends ItemView {
  private panel!: ContextPanel;
  constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); }
  getViewType() { return CONTEXT_VIEW; }
  getDisplayText() { return "Chem context"; }
  getIcon() { return "microscope"; }

  async onOpen() {
    this.contentEl.empty();
    const app = this.plugin.app;
    this.panel = new ContextPanel(this.plugin, this.contentEl, {
      openNote: (p) => { const f = app.vault.getAbstractFileByPath(p); if (f instanceof TFile) void app.workspace.getLeaf(false).openFile(f); },
      openMap: (p) => void this.plugin.openLab("synthesis", p),
      newRepeat: (p) => void this.repeat(p),
    });
    const follow = debounce((p: string | null) => { if (p !== this.panel.current) void this.panel.show(p); }, 150, true);
    const active = () => app.workspace.getActiveFile()?.path ?? null;
    this.registerEvent(app.workspace.on("file-open", () => follow(active())));
    this.registerEvent(app.workspace.on("active-leaf-change", () => { const p = active(); if (p) follow(p); }));
    // a selection in the route map or the lab pages
    this.registerEvent((app.workspace as unknown as { on(n: string, cb: (p: string) => void): ReturnType<typeof app.workspace.on> }).on("chemedit:context", (p: string) => follow(p)));
    // the vault changed: read again next time (kept cheap by a long debounce)
    const stale = debounce(() => { this.panel.invalidate(); const p = this.panel.current; if (p) void this.panel.show(p); }, 2500, true);
    this.registerEvent(app.vault.on("modify", () => stale()));
    this.registerEvent(app.vault.on("create", () => stale()));
    this.registerEvent(app.vault.on("delete", () => stale()));
    void this.panel.show(active());
  }

  private async repeat(path: string) {
    const d = await repeatOf(this.plugin, path);
    if (d) this.plugin.newExperiment(undefined, d);
  }
}

/** The data for a repeat of an experiment: same reactants and conditions, a fresh code, date and status, no results. */
export async function repeatOf(plugin: ChemEditPlugin, path: string): Promise<ElnData | null> {
  const f = plugin.app.vault.getAbstractFileByPath(path);
  if (!(f instanceof TFile)) return null;
  const m = /```eln\s*\n([\s\S]*?)\n```/.exec(await plugin.app.vault.cachedRead(f));
  if (!m) return null;
  const d = parseElnYaml(m[1]);
  return { ...d, code: undefined, status: "Planned", date: undefined, title: d.title ? `${d.title} (repeat)` : undefined, products: (d.products ?? []).map((p) => ({ name: p.name, smiles: p.smiles })) };
}
