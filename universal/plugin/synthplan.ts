// ```synthesis-plan``` — a free-form route mind map written as arrows:
//   path: ELN
//   [[EXP-001]] -> [[EXP-002]] -> [[EXP-003]]
//   C1=CC=CC=C1 -[HNO3, H2SO4]-> Intermediate -> [[EXP-005]]
//   group P1 "Substitution core" { … }      A -x> B (failed)   A <=> B   A -> {B, C}
// Experiment links become cards (product, status, yield), SMILES become structures,
// anything else is a label. Cycles are allowed. Drag to pan, scroll / pinch to zoom.

import { App, FuzzySuggestModal, ItemView, MarkdownPostProcessorContext, MarkdownRenderChild, Menu, Notice, TFile, ViewStateResult, WorkspaceLeaf, debounce, setIcon, setTooltip } from "obsidian";
import { t } from "../i18n/i18n";
import type ChemEditPlugin from "./main";
import { parseElnYaml } from "./eln";
import { calculateEln } from "../chem/eln";
import { parseAny, docToSmiles, formatForExtension, serialize } from "../chem/index";
import { splitRoles } from "../chem/smiles";
import { parseCdx } from "../chem/cdx";
import { readClip, saveAttachment, stamp } from "./clipboard";
import { stripCarbonHydrogens, ChemDoc } from "../chem/model";
import {
  parsePlan, layoutPlan, smilesLike, serializePlan, nodeToken, viewGraph, makeFilter, normStatus, parseAttrs, parseEdgeLabel,
  stepReactionSmiles, routeReactionSmiles, STATUS_LABEL, STATUS_ORDER,
  PlanNode, PlanGraph, PlanEdge, PlanStatus, EdgeKind,
} from "../chem/plan";
import { PanZoom } from "./synthmap";
import { blockOptions, cleanFolder, writeBlockBody, writeBlockBodyAt } from "./blockopts";
import { PromptModal } from "./eln";
import { nmrBlock } from "./nmrview";
import { setSvg, setSvgChildren } from "../render/dom";
import { richRuns, runsToSvg, appendRuns, plainOf, FormulaMode } from "../chem/richtext";
import {
  edgeGeometry, edgeGeometryVia, edgeParts, reagentBox, planToCdxml, planToSvg, legendItems, groupColor, GROUP_COLORS, EDGE_KIND_LABEL,
  ExportNode, ExportEdge, ExportGroup, ExportColumn, EdgeStyle, FlowDir, PlanExtras, Box,
} from "../chem/planexport";
import { svgToPngBlob } from "../render/png";
import { calculateEln as calcEln, fmtMass, fmtMmol, type ElnData } from "../chem/eln";
import { updateElnInFile, duplicateExperiment, STATUSES } from "./eln";
import { str, errMsg } from "../chem/util";

const VIEW_KEYS = ["layout", "rank", "legend", "filter", "edges", "density", "structures", "notes", "minimap", "skin", "formula"] as const;
export const SKINS: Array<[string, string]> = [["auto", "Obsidian"], ["paper", "Paper"], ["dark", "Night"], ["blueprint", "Blueprint"], ["chalk", "Chalkboard"], ["print", "Print"]];
const KEYS = ["path", "folder", "project", "title", "height", "direction", "columns", "theme", ...VIEW_KEYS];
const NW = 172, GAPX = 92;
const SVGNS = "http://www.w3.org/2000/svg";
const GH = 34; // group header height
/** first line of copied map pieces (plain text, valid synthesis-plan syntax) */
const PLAN_CLIP = "%% chemedit-plan";
/** line break inside a label */
const BR = /<br\s*\/?>/i;
const NODE_COLORS = ["yellow", "orange", "red", "pink", "purple", "blue", "teal", "green", "gray"];
const SHAPES: Array<[string, string, string]> = [["", "Default", "square"], ["note", "Sticky note", "sticky-note"], ["box", "Box", "rectangle-horizontal"], ["plain", "Plain text", "type"], ["pill", "Bubble", "pill"]];

interface Dims { nw: number; rowh: number; gapx: number; gapc: number; colgap: number; gapy: number; sH: number; lH: number; textH: number; linkH: number }
const COMFORT: Dims = { nw: 172, rowh: 156, gapx: 92, gapc: 36, colgap: 52, gapy: 76, sH: 92, lH: 74, textH: 46, linkH: 74 };
const COMPACT: Dims = { nw: 140, rowh: 124, gapx: 64, gapc: 24, colgap: 34, gapy: 58, sH: 68, lH: 56, textH: 38, linkH: 62 };

interface ViewOpts { layout: FlowDir; rank: string; legend: boolean; filter: string; edges: EdgeStyle; density: "comfortable" | "compact"; structures: boolean; notes: "badge" | "show"; minimap: boolean; skin: string; formula: FormulaMode }
const on = (v: string | undefined) => /^(on|yes|true|1|show)$/i.test((v ?? "").trim());
function viewFrom(own: Record<string, string>, over: Partial<ViewOpts>, defaults: Record<string, string> = {}): ViewOpts {
  // plugin-wide defaults (Settings → Synthesis plans) < the block's own options < this session's view panel
  const o: Record<string, string> = { ...Object.fromEntries(Object.entries(defaults).filter(([, v]) => v)), ...own };
  if (own.direction && !own.layout) delete o.layout;
  const lay = (o.layout ?? o.direction ?? "").trim();
  const edges = (o.edges ?? "").toLowerCase();
  const rank = (o.rank ?? o.columns ?? "").trim();
  return {
    layout: over.layout ?? (/^(tb|td|down|vertical|top)/i.test(lay) ? "TB" : "LR"),
    rank: over.rank ?? (/^(none|flow|off)$/i.test(rank) ? "" : rank),
    legend: over.legend ?? on(o.legend),
    filter: over.filter ?? o.filter ?? "",
    edges: over.edges ?? (/^(elbow|orth|square|step)/.test(edges) ? "elbow" : /^(straight|line|direct)/.test(edges) ? "straight" : "curved"),
    density: over.density ?? (/^(compact|dense|small)/i.test(o.density ?? "") ? "compact" : "comfortable"),
    structures: over.structures ?? !/^(off|no|hide|false|0)$/i.test((o.structures ?? "").trim()),
    notes: over.notes ?? (/^(show|inline|on|yes)$/i.test((o.notes ?? "").trim()) ? "show" : "badge"),
    minimap: over.minimap ?? on(o.minimap),
    formula: over.formula ?? (/^(on|yes|chemdraw|all|always)$/i.test((o.formula ?? "").trim()) ? "on" : /^(off|no|none|plain)$/i.test((o.formula ?? "").trim()) ? "off" : "auto"),
    skin: over.skin ?? (SKINS.find(([k, l]) => k === (o.skin ?? o.theme ?? "").trim().toLowerCase() || l.toLowerCase() === (o.skin ?? o.theme ?? "").trim().toLowerCase())?.[0] ?? (/^(night|black)$/i.test((o.skin ?? o.theme ?? "").trim()) ? "dark" : "auto")),
  };
}
const KIND_GLYPH: Record<EdgeKind, string> = { normal: "→", dashed: "⇢", failed: "↛", equil: "⇌", retro: "⇒" };

interface NodeInfo { file: TFile | null; code?: string; title?: string; status?: string; smiles?: string; yieldPct?: number | null; missing?: boolean; data?: ElnData }

// ------------------------------------------------------------------ embedded files (![[…]])

interface EmbedInfo { file: TFile | null; type: "image" | "chem" | "missing" | "other"; url?: string; nw: number; nh: number; doc?: ChemDoc; svg?: string; smiles?: string; err?: string }
const IMG_EXT = /^(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
const CHEM_EXT = /^(mol|mdl|sdf|sd|rxn|cdxml|cdx|ket|cml|xyz|mol2|pdb|smi|smiles|chemedit)$/i;
/** rendered embeds, keyed by path + modification time */
const EMBED_CACHE = new Map<string, EmbedInfo>();
let UID = 0;

const okSmiles = (t: string) => { try { return parseAny(t, "smiles").atoms.length > 0; } catch { return false; } };

export class SynthesisPlanBlock extends MarkdownRenderChild {
  private folder = "";
  private files = new Set<string>();
  constructor(private plugin: ChemEditPlugin, el: HTMLElement, private src: string, private ctx: MarkdownPostProcessorContext, private fs?: FsTarget) { super(el); }

  onload() {
    const rerender = debounce(() => { void this.render(); }, 800, true);
    this.registerEvent(this.plugin.app.metadataCache.on("changed", (f) => { if (this.files.has(f.path)) rerender(); }));
    // Obsidian rebuilds the block after every save: hold the previous height until the map is drawn,
    // so the note does not collapse and jump while the block re-renders
    const st = this.state();
    if (st.lastH && !this.fs) this.containerEl.setCssStyles({ minHeight: st.lastH + "px" });
    // full screen: Ctrl/Cmd+V anywhere on the page pastes onto the map while editing
    if (this.fs) this.registerDomEvent(this.containerEl.ownerDocument, "paste", (e: ClipboardEvent) => {
      const t = e.target instanceof HTMLElement ? e.target : null;
      if (!this.state().edit || t?.closest("input, textarea, [contenteditable='true'], .ce-sp-vp")) return;
      e.preventDefault();
      void this.pasteInto(e);
    });
    void this.render().finally(() => {
      const r = this.containerEl.querySelector<HTMLElement>(".ce-sp");
      if (r && !this.fs) st.lastH = r.offsetHeight;
      this.containerEl.setCssStyles({ minHeight: "" });
    });
  }

  private resolve(name: string): TFile | null {
    const app = this.plugin.app;
    const base = name.split("/").pop()!.replace(/\.md$/, "").toLowerCase();
    if (this.folder) {
      const hit = app.vault.getMarkdownFiles().find((f) => f.path.startsWith(this.folder + "/") && f.basename.toLowerCase() === base);
      if (hit) return hit;
    }
    return app.metadataCache.getFirstLinkpathDest(name, this.ctx.sourcePath);
  }

  private async info(f: TFile | null): Promise<NodeInfo> {
    if (!f) return { file: null, missing: true };
    const app = this.plugin.app;
    const fm = (app.metadataCache.getFileCache(f)?.frontmatter ?? {}) as Record<string, unknown>;
    const txt = await app.vault.cachedRead(f);
    const m = /```eln\s*\n([\s\S]*?)\n```/.exec(txt);
    if (m) {
      try {
        const d = parseElnYaml(m[1]); const c = calculateEln(d);
        const p = c.products.find((x) => x.src.smiles) ?? c.products[0];
        return { file: f, code: d.code ?? f.basename, title: d.title ?? p?.src.name, status: d.status ?? "Planned", smiles: p?.src.smiles ? String(p.src.smiles) : undefined, yieldPct: c.products[0]?.yieldPct ?? null, data: d };
      } catch { /* fall through */ }
    }
    const sm = fm.smiles ? str(fm.smiles) : /```smiles\s*\n([^\n]+)/.exec(txt)?.[1]?.trim();
    return { file: f, code: f.basename, title: str(fm.title) || str(fm.name) || undefined, status: str(fm.status) || undefined, smiles: sm };
  }

  // ------------------------------------------------------------------ rendering

  /** formula formatting of labels for this block (formula: auto | on | off) */
  private formula: FormulaMode = "auto";
  private rr = (t: string, auto: boolean | FormulaMode = true) => richRuns(t, auto === false ? false : auto === true ? this.formula : auto);
  private infoMap = new Map<string, NodeInfo>();
  private asLink = new Set<string>();
  private isLink = (n: PlanNode) => n.kind === "link" || this.asLink.has(n.id);
  private embeds = new Map<string, EmbedInfo>();
  private smilesOf = (n: PlanNode): string | undefined => n.kind === "smiles" ? n.text : n.kind === "embed" ? this.embeds.get(n.id)?.smiles : this.isLink(n) ? this.infoMap.get(n.id)?.smiles : undefined;
  private statusOf = (n: PlanNode): PlanStatus | undefined => normStatus(n.attrs.status) ?? (this.isLink(n) ? normStatus(this.infoMap.get(n.id)?.status) : undefined);
  private nameOf = (n: PlanNode) => plainOf(this.rr(n.alias ?? (this.isLink(n) ? this.infoMap.get(n.id)?.code ?? n.text : n.text), false));

  private async render() {
    const el = this.containerEl;
    const { opts, rest } = blockOptions(this.src, el, this.ctx, KEYS);
    this.opts = opts;
    this.folder = cleanFolder(opts.path ?? opts.folder);
    const g = parsePlan(rest, okSmiles);
    this.g = g;
    const st = this.state();
    if (!st.collapsed) st.collapsed = new Set([...g.groups.values()].filter((x) => x.collapsed).map((x) => x.id));
    const view = viewFrom(opts, st.vo, this.plugin.settings.plan ?? {});
    this.formula = view.formula;
    const D = view.density === "compact" ? COMPACT : COMFORT;
    const TB = view.layout === "TB";
    // bare labels that match a note in `path:` are shown as links (the text stays a label)
    this.asLink = new Set<string>();
    if (this.folder) for (const n of g.nodes.values()) if (n.kind === "text" && this.resolve(n.text)?.path.startsWith(this.folder + "/")) this.asLink.add(n.id);
    const isLink = this.isLink;
    // node data (async) before touching the DOM, so re-renders don't flicker
    const info = new Map<string, NodeInfo>();
    this.files.clear();
    await Promise.all([...g.nodes.values()].filter(isLink).map(async (n) => { const f = this.resolve(n.text); if (f) this.files.add(f.path); info.set(n.id, await this.info(f)); }));
    this.infoMap = info;
    await this.loadEmbeds(g);

    // display copy: edit mode shows everything; view mode applies filter + collapsed groups
    const filt = st.edit ? null : makeFilter(view.filter);
    const dg = viewGraph(g, st.edit ? {} : { collapsed: st.collapsed, filter: filt ? (n) => filt({ ...n, attrs: { ...n.attrs, status: this.statusOf(n) ?? "" } }) : undefined });
    for (const n of dg.nodes.values()) { const s = this.statusOf(n); if (s) n.attrs.status = s; }
    const prios = [...new Set([...g.nodes.values()].map((n) => n.attrs.prio).filter((p): p is string => !!p))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const prioRank = (p: string) => Math.max(0, prios.indexOf(p));
    if (st.focus && !dg.nodes.has(st.focus)) st.focus = null;

    el.empty();
    this.closePanel();
    const root = el.createDiv({ cls: "ce-sp" + (this.fs ? " is-fullscreen" : "") + (st.edit ? " is-editing" : "") + (TB ? " is-tb" : "") + (view.density === "compact" ? " is-compact" : "") + " ce-sp-skin-" + view.skin });
    // ----- header: one slim row — title (only if set) · chips · icon tools (fade in on hover)
    const head = root.createDiv({ cls: "ce-sp-head" });
    if (opts.title) appendRuns(head.createDiv({ cls: "ce-sp-title" }), this.rr(opts.title, false));
    const chipRow = head.createDiv({ cls: "ce-sp-chips" });
    const tools = head.createDiv({ cls: "ce-sp-tools" });
    const tool = (icon: string, tip: string, run: (e: MouseEvent) => void, cls = "") => {
      const b = tools.createEl("button", { cls: "clickable-icon ce-sp-tbtn " + cls, attr: { "aria-label": tip } });
      setIcon(b, icon); b.onclick = run; return b;
    };
    const editBtn = tool(st.edit ? "check" : "pencil", st.edit ? "Done editing (Esc)" : "Edit the map", () => { st.edit = !st.edit; st.sel = null; st.multi?.clear(); void this.render(); }, "ce-sp-editbtn" + (st.edit ? " is-active" : ""));
    void editBtn;
    const viewBtn = tool("sliders-horizontal", "View: layout, skin, arrows, filter, legend", () => { /* set below */ }, "ce-sp-viewbtn" + (Object.keys(st.vo).length ? " is-on" : ""));
    const fsBtn = tool(this.fs ? "minimize-2" : "maximize-2", this.fs ? "Back to the note" : "Open in a tab (Ctrl/Cmd-click: new window)", (e) => { if (this.fs) this.fs.close(); else this.openFullscreen(e); }, "ce-sp-fsbtn");
    void fsBtn;
    const exBtn = tool("download", "Export: ChemDraw, SVG, PNG, reaction SMILES", () => { /* set below */ }, "ce-sp-exbtn");

    // chips: filter / focus / collapsed groups (click to clear)
    if (!st.edit) {
      const chips: Array<[string, string, () => void]> = [];
      if (view.filter) chips.push(["filter", view.filter, () => { st.vo.filter = ""; void this.render(); }]);
      if (st.focus) chips.push(["crosshair", this.nameOf(g.nodes.get(st.focus) ?? dg.nodes.get(st.focus)!), () => { st.focus = null; void this.render(); }]);
      const nc = [...st.collapsed].filter((id) => g.groups.has(id) && [...g.nodes.values()].some((n) => n.group === id)).length;
      if (nc) chips.push(["chevrons-up-down", `${nc} collapsed`, () => { st.collapsed!.clear(); void this.render(); }]);
      for (const [icon, text, clear] of chips) {
        const c = chipRow.createEl("button", { cls: "ce-sp-chip" });
        setIcon(c.createSpan({ cls: "ce-sp-chip-i" }), icon); c.createSpan({ text });
        setIcon(c.createSpan({ cls: "ce-sp-chip-x" }), "x");
        setTooltip(c, "Clear");
        c.onclick = clear;
      }
    }
    let actions: HTMLElement | null = null;

    if (!g.nodes.size && !st.edit) {
      root.createDiv({ cls: "ce-sp-empty", text: st.edit ? "Empty map — add a node with the buttons above." : "Write steps as arrows, one route per line:  [[EXP-001]] -> [[EXP-002]]  ·  CCO -[PCC]-> CC=O  ·  Idea -> [[EXP-007]] — or press Edit to draw the map." });
      viewBtn.onclick = () => this.toggleViewPop(viewBtn, view, g);
      return;
    }
    if (!dg.nodes.size) {
      const e = root.createDiv({ cls: "ce-sp-empty", text: `Nothing matches the filter “${view.filter}”. ` });
      const b = e.createEl("button", { text: "Clear filter" }); b.onclick = () => { st.vo.filter = ""; void this.render(); };
      viewBtn.onclick = () => this.toggleViewPop(viewBtn, view, g);
      return;
    }

    // ----- geometry
    const lay = layoutPlan(dg, { rank: view.rank });
    const notesShown = view.notes === "show" && [...dg.nodes.values()].some((n) => n.attrs.note);
    const noteH = notesShown ? 18 : 0;
    const wOf = (n: PlanNode) => n.kind === "embed" ? this.embedSize(n, D).w : Math.max(80, parseFloat(n.attrs.w ?? "") || D.nw);
    const hOf = (n: PlanNode) => {
      if (n.kind === "embed") return this.embedSize(n, D).h;
      if (n.kind === "group") return view.density === "compact" ? 74 : 88;
      if (n.kind === "smiles") return view.structures ? D.sH + (n.alias ? 48 : 26) : D.textH;
      if (isLink(n)) return view.structures && info.get(n.id)?.smiles ? D.linkH + D.lH + 2 : D.linkH;
      // labels grow with their text (pasted notes can be long)
      const w = wOf(n);
      const lines = n.text.split(BR).reduce((k, part) => k + Math.max(1, Math.ceil(plainOf(this.rr(part)).length * 6.8 / (w - 30))), 0);
      return Math.max(D.textH, lines * 17 + (n.attrs.shape === "note" ? 28 : 16));
    };
    const xy = new Map<string, Box>();
    const slot = new Map<number, (layer: number, row: number) => { x: number; y: number }>();
    const hasGroups = lay.comps.some((c) => c.group);
    const headTop = lay.columns && !TB ? 30 : 0;
    const anyReag = dg.edges.some((e) => e.reagents?.length);
    const colX: number[] = [], rowY: number[] = [], lh: number[] = [];
    let colw = D.nw;
    if (!TB) {
      const gap = new Array(lay.layers + 1).fill(D.gapx);
      for (const e of dg.edges) {
        if (e.back) continue;
        const la = lay.pos.get(e.from)!.layer, lb = lay.pos.get(e.to)!.layer;
        if (lb <= la) continue;
        const need = Math.max(e.label ? Math.min(260, plainOf(this.rr(e.label)).length * 6.2 + 34) : 0, e.reagents?.length ? e.reagents.length * 68 + 26 : 0, e.yield ? e.yield.length * 6 + 44 : 0);
        gap[la] = Math.max(gap[la], need);
      }
      const colW = new Array(lay.layers + 1).fill(D.nw);
      for (const [id, p] of lay.pos) colW[p.layer] = Math.max(colW[p.layer], wOf(dg.nodes.get(id)!));
      colX[0] = 20;
      for (let l = 1; l <= lay.layers; l++) colX[l] = colX[l - 1] + colW[l - 1] + gap[l - 1];
      const rowh = D.rowh + noteH + (anyReag ? 26 : 0);
      let y0 = 20 + headTop;
      lay.comps.forEach((c, ci) => {
        if (c.group) y0 += GH;
        // rows are as tall as their tallest node (embedded images and schemes can be big)
        const rowsH: number[] = [];
        for (const id of c.ids) { const p = lay.pos.get(id)!; const r = Math.floor(p.row); rowsH[r] = Math.max(rowsH[r] ?? rowh, hOf(dg.nodes.get(id)!) + 16 + noteH); }
        const rowTop = (row: number) => { let y = 0; for (let r = 0; r < Math.floor(row); r++) y += rowsH[r] ?? rowh; return y + (row % 1) * (rowsH[Math.floor(row)] ?? rowh); };
        for (const id of c.ids) {
          const p = lay.pos.get(id)!, n = dg.nodes.get(id)!, h = hOf(n), w = wOf(n), rh = rowsH[Math.floor(p.row)] ?? rowh;
          xy.set(id, { x: colX[p.layer] + (colW[p.layer] - w) / 2, y: y0 + rowTop(p.row) + Math.max(0, (rh - 16 - noteH - h) / 2), w, h });
        }
        // slots of long arrows: the middle of their reserved row in each crossed column
        const yb = y0;
        slot.set(ci, (l, row) => ({ x: colX[l] + colW[l] / 2, y: yb + rowTop(row) + ((rowsH[Math.floor(row)] ?? rowh) - 16 - noteH) / 2 }));
        y0 += rowTop(c.rows) + (c.group ? 24 : D.gapc);
      });
    } else {
      for (let l = 0; l < lay.layers; l++) lh[l] = 0;
      for (const [id, p] of lay.pos) lh[p.layer] = Math.max(lh[p.layer], hOf(dg.nodes.get(id)!));
      const labW = Math.max(0, ...dg.edges.filter((e) => e.label).map((e) => Math.min(150, plainOf(this.rr(e.label!)).length * 6)));
      colw = Math.max(D.nw, ...[...dg.nodes.values()].map(wOf)) + D.colgap + Math.max(0, labW - D.colgap) * 0.6;
      rowY[0] = 20 + (hasGroups ? GH : 0);
      for (let l = 1; l < lay.layers; l++) rowY[l] = rowY[l - 1] + lh[l - 1] + D.gapy + noteH + (anyReag ? 10 : 0);
      let x0 = 20 + (lay.columns ? 100 : 0);
      lay.comps.forEach((c, ci) => {
        const bandW = Math.max(D.nw, ...c.ids.map((id) => wOf(dg.nodes.get(id)!)));
        const xb = x0;
        slot.set(ci, (l, row) => ({ x: xb + row * colw + bandW / 2, y: rowY[l] + lh[l] / 2 }));
        for (const id of c.ids) { const p = lay.pos.get(id)!, n = dg.nodes.get(id)!, h = hOf(n), w = wOf(n); xy.set(id, { x: x0 + p.row * colw + (bandW - w) / 2, y: rowY[p.layer] + (lh[p.layer] - h) / 2, w, h }); }
        x0 += (c.rows - 1) * colw + bandW + (c.group ? 58 : D.gapc + 20);
      });
    }
    // safety net: nodes that still touch in a column are pushed apart (big embeds, long labels, notes)
    {
      const byCol = new Map<number, string[]>();
      for (const [id, p] of lay.pos) if (xy.has(id)) (byCol.get(p.layer) ?? byCol.set(p.layer, []).get(p.layer)!).push(id);
      for (const ids of byCol.values()) {
        const bs = ids.map((id) => ({ id, b: xy.get(id)! })).sort((a, b) => (TB ? a.b.x - b.b.x : a.b.y - b.b.y));
        for (let i = 1; i < bs.length; i++) {
          const p = bs[i - 1].b, q = bs[i].b, gapMin = TB ? 16 : 12 + (notesShown && dg.nodes.get(bs[i - 1].id)?.attrs.note ? noteH : 0);
          if (TB) { if (q.x < p.x + p.w + gapMin && q.y < p.y + p.h && q.y + q.h > p.y) q.x = p.x + p.w + gapMin; }
          else if (q.y < p.y + p.h + gapMin && q.x < p.x + p.w && q.x + q.w > p.x) q.y = p.y + p.h + gapMin;
        }
      }
    }
    // pinned positions (written by the editor) win — unless this session switched layout or arrangement
    const usePins = !st.vo.layout && !st.vo.rank && dg.pos.size > 0;
    /** bend points of a long arrow (auto-layout only: with hand-placed nodes arrows go straight) */
    const viaOf = (ei: number) => usePins ? [] : (lay.bends?.get(ei) ?? []).map((b) => slot.get(b.comp)?.(b.layer, b.row)).filter((p): p is { x: number; y: number } => !!p);
    this.lastXY = xy;
    if (usePins) for (const [id, p] of dg.pos) { const b = xy.get(id); if (b) { b.x = p.x; b.y = p.y; } }

    // group frames (swimlanes)
    const frames = new Map<string, ExportGroup>();
    const groupOrder = [...g.groups.values()].sort((a, b) => a.order - b.order);
    const computeFrames = () => {
      frames.clear();
      for (const gr of groupOrder) {
        const ids = [...dg.nodes.values()].filter((n) => n.group === gr.id).map((n) => n.id);
        if (!ids.length) continue;
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const id of ids) { const b = xy.get(id)!; const nh = notesShown && dg.nodes.get(id)!.attrs.note ? noteH : 0; x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h + nh); }
        const count = [...g.nodes.values()].filter((n) => n.group === gr.id).length;
        frames.set(gr.id, { id: gr.id, title: gr.title, color: groupColor(gr.color, gr.order), collapsed: st.collapsed!.has(gr.id), count, x: x1 - 16, y: y1 - GH - 2, w: x2 - x1 + 32, h: y2 - y1 + GH + 18 });
      }
      if (!usePins && frames.size) {
        // swimlanes: equal length along the flow
        const fs = [...frames.values()];
        if (!TB) { const a = Math.min(...fs.map((f) => f.x)), b = Math.max(...fs.map((f) => f.x + f.w)); for (const f of fs) { f.x = a; f.w = b - a; } }
        else { const a = Math.min(...fs.map((f) => f.y)), b = Math.max(...fs.map((f) => f.y + f.h)); for (const f of fs) { f.y = a; f.h = b - a; } }
      }
    };
    computeFrames();
    const extent = () => {
      let mx = 0, my = 0;
      for (const [id, b] of xy) { mx = Math.max(mx, b.x + b.w); my = Math.max(my, b.y + b.h + (notesShown && dg.nodes.get(id)?.attrs.note ? noteH : 0)); }
      for (const f of frames.values()) { mx = Math.max(mx, f.x + f.w); my = Math.max(my, f.y + f.h); }
      const loops = dg.edges.some((e) => e.back);
      return { W: mx + (TB && loops ? 80 : 40), H: my + (!TB && loops ? 70 : 30) };
    };
    let { W, H } = extent();
    const columns = (): ExportColumn[] => {
      if (!lay.columns) return [];
      if (!TB) return lay.columns.map((label, l) => ({ label, x: colX[l] - 10, y: 6, w: D.nw + 20, h: H - 12 })).filter((c) => c.label);
      return lay.columns.map((label, l) => ({ label, x: 6, y: rowY[l] - 10, w: W - 12, h: lh[l] + 20 })).filter((c) => c.label);
    };

    const height = parseInt(opts.height ?? "") || Math.min(720, Math.max(st.edit ? 380 : 240, H * Math.min(1, 900 / W) + 30 + (view.legend ? 48 : 0)));
    const vp = root.createDiv({ cls: "ce-rm-vp ce-sp-vp" });
    if (!this.fs) vp.setCssStyles({ height: height + "px" });
    else {
      // fill the tab: viewport height = tab height − header/toolbars (measured, so it works without any CSS)
      this.ro?.disconnect();
      const fitVp = () => { const other = root.offsetHeight - vp.offsetHeight; vp.setCssStyles({ height: Math.max(220, el.clientHeight - other) + "px" }); };
      this.ro = new ResizeObserver(() => fitVp());
      this.ro.observe(el);
      window.requestAnimationFrame(fitVp);
    }
    vp.addEventListener("pointerdown", () => this.closePanel());
    vp.tabIndex = 0;
    const stage = vp.createDiv({ cls: "ce-rm-stage" });
    stage.setCssStyles({ width: W + "px", height: H + "px" });
    const bg = stage.createDiv({ cls: "ce-sp-bg" });
    const svg = this.containerEl.ownerDocument.createElementNS(SVGNS, "svg");
    svg.setAttribute("class", "ce-sp-edges");
    stage.appendChild(svg);
    const cards = new Map<string, HTMLElement>();
    const edgeEls: Array<{ el: Element; a: string; b: string }> = [];
    // reading a note: the wheel scrolls the note (Ctrl/⌘ + wheel zooms); in a tab or while editing it moves the canvas.
    // While editing, a left-drag on empty space selects (like ChemDraw); pan with Space + drag, middle or right drag.
    let spaceDown = false;
    const pz = new PanZoom(vp, stage, {
      wheel: this.fs || st.edit ? "canvas" : "page",
      panFilter: st.edit ? (e) => e.button === 1 || e.button === 2 || spaceDown : undefined,
    });
    if (st.edit) {
      // floating tool palette (left) and selection bar (top) — icons with tooltips, like the structure editor
      const pal = vp.createDiv({ cls: "ce-sp-palette" });
      pal.addEventListener("pointerdown", (e) => e.stopPropagation());
      const pb = (icon: string, tip: string, run: (e: MouseEvent) => void) => { const b = pal.createEl("button", { cls: "clickable-icon", attr: { "aria-label": tip } }); setIcon(b, icon); b.onclick = run; return b; };
      pb("type", "Text / idea (T) — or double-click the map", () => this.newIdeaAtCenter());
      pb("hexagon", "Structure (S)", () => this.plugin.openEditor(null, (r) => this.addNode(r.smiles, this.pasteAt()), { title: "New structure node", saveLabel: "Add" }));
      pb("flask-conical", "Link an experiment", () => new NotePicker(this.plugin.app, this.folder || this.plugin.settings.elnFolder, (f) => this.addNode(`[[${f.basename}]]`, this.pasteAt())).open());
      pb("clipboard-paste", "Paste (Ctrl/⌘+V): map pieces, ChemDraw, Molfile, SMILES, images, text", () => { void this.pasteInto(null); });
      pal.createDiv({ cls: "ce-sp-palsep" });
      pb("box-select", "Group the selection", () => { const ns = this.targets(); if (ns.length) this.newGroup(ns[0], ns); else new Notice("Select nodes first"); });
      pb("layout-dashboard", "Auto-layout (L) — forget manual positions", () => { g.pos.clear(); void this.save(); });
      pal.createDiv({ cls: "ce-sp-palsep" });
      pb("circle-help", "Shortcuts", () => this.toggleHelp(vp));
      actions = vp.createDiv({ cls: "ce-sp-ctx" });
      actions.addEventListener("pointerdown", (e) => e.stopPropagation());
    }
    this.viewCenter = () => ({ x: (vp.clientWidth / 2 - pz.x) / pz.k, y: (vp.clientHeight / 2 - pz.y) / pz.k });

    // focus mode: ancestors + descendants of one node
    let focusSet: Set<string> | null = null;
    if (st.focus && !st.edit) {
      focusSet = new Set([st.focus]);
      for (const dirn of [0, 1]) {
        const stack = [st.focus];
        while (stack.length) { const u = stack.pop()!; for (const e of dg.edges) { const [a, b] = dirn ? [e.to, e.from] : [e.from, e.to]; if (a === u && !focusSet.has(b) && !e.back) { focusSet.add(b); stack.push(b); } } }
      }
      root.addClass("has-focus");
    }

    const svgCache = new Map<string, string>();
    const structure = (host: HTMLElement, smi: string, h: number, cls = "ce-sp-struct") => {
      const s = host.createDiv({ cls });
      try {
        const key = smi + "|" + h;
        if (!svgCache.has(key)) svgCache.set(key, this.plugin.svgFor(stripCarbonHydrogens(parseAny(smi)), { maxHeight: h, padding: 2 }));
        setSvg(s, svgCache.get(key)!);
      } catch { s.addClass("is-error"); s.setText(smi); }
      return s;
    };
    const colorCls = (host: HTMLElement, color: string) => {
      if (GROUP_COLORS[color]) host.addClass("ce-sp-gc-" + color);
      else { const h = color.replace("#", ""); host.addClass("ce-sp-gc-custom"); host.setCssProps({ "--sp-g": `${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}` }); }
    };
    const statusBar = (host: HTMLElement, members: string[]) => {
      const cnt = new Map<PlanStatus, number>();
      for (const id of members) { const n = g.nodes.get(id); const s = n ? this.statusOf(n) : undefined; if (s) cnt.set(s, (cnt.get(s) ?? 0) + 1); }
      if (!cnt.size) return;
      const bar = host.createDiv({ cls: "ce-sp-gbar" });
      for (const s of STATUS_ORDER) { const c = cnt.get(s); if (c) { const seg = bar.createSpan({ cls: "ce-sp-s-" + s }); seg.setCssStyles({ flexGrow: String(c) }); } }
      setTooltip(bar, STATUS_ORDER.filter((s) => cnt.get(s)).map((s) => `${STATUS_LABEL[s]}: ${cnt.get(s)}`).join(" · "));
    };

    // ----- background: rank columns + group frames
    const drawBg = () => {
      bg.empty();
      for (const c of columns()) {
        const ce = bg.createDiv({ cls: "ce-sp-col" + (TB ? " is-row" : "") });
        ce.setCssStyles({ left: c.x + "px", top: c.y + "px", width: c.w + "px", height: c.h + "px" });
        ce.createDiv({ cls: "ce-sp-colh", text: c.label });
      }
      for (const f of frames.values()) {
        const gr = g.groups.get(f.id)!;
        const fe = bg.createDiv({ cls: "ce-sp-group" + (f.collapsed && !st.edit ? " is-collapsed" : "") });
        colorCls(fe, f.color);
        fe.setCssStyles({ left: f.x + "px", top: f.y + "px", width: f.w + "px", height: f.h + "px" });
        const hd = fe.createDiv({ cls: "ce-sp-ghead" });
        if (!st.edit) setIcon(hd.createSpan({ cls: "ce-sp-gchev" }), f.collapsed ? "chevron-right" : "chevron-down");
        else setIcon(hd.createSpan({ cls: "ce-sp-gchev" }), "settings-2");
        appendRuns(hd.createSpan({ cls: "ce-sp-gtitle" }), this.rr(gr.title, false));
        hd.createSpan({ cls: "ce-sp-gcount", text: String(f.count ?? "") });
        statusBar(hd, [...g.nodes.values()].filter((n) => n.group === f.id).map((n) => n.id));
        setTooltip(hd, st.edit ? "Group settings" : f.collapsed ? "Expand group" : "Collapse group");
        hd.onclick = (e) => {
          if (pz.moved) return;
          if (st.edit) { this.groupMenu(e, f.id); return; }
          if (st.collapsed!.has(f.id)) st.collapsed!.delete(f.id); else st.collapsed!.add(f.id);
          void this.render();
        };
        hd.oncontextmenu = (e) => { e.preventDefault(); this.groupMenu(e, f.id); };
      }
    };
    drawBg();

    // ----- edges
    const drawEdges = () => {
      ({ W, H } = extent());
      svg.setAttribute("width", String(W)); svg.setAttribute("height", String(H + 60));
      const U = this.uid;
      setSvgChildren(svg, `<defs>`
        + `<marker id="ce-sp-ah-${U}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ce-sp-ahp" fill="currentColor" d="M0,0L10,5L0,10z"/></marker>`
        + `<marker id="ce-sp-ahb-${U}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ce-sp-ahp is-back" fill="#7048e8" d="M0,0L10,5L0,10z"/></marker>`
        + `<marker id="ce-sp-ahf-${U}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="ce-sp-ahp is-failed" fill="#e03131" d="M0,0L10,5L0,10z"/></marker>`
        + `<marker id="ce-sp-half-${U}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path class="ce-sp-ahp" fill="currentColor" d="M0,0L10,5L0,5z"/></marker>`
        + `</defs>`);
      edgeEls.length = 0;
      const shown = new Set<string>();
      dg.edges.forEach((e, ei) => {
        const A = xy.get(e.from), B = xy.get(e.to);
        if (!A || !B) return;
        const k = e.src ?? -1;
        const via = viaOf(ei);
        const geo = via.length && !e.back ? edgeGeometryVia(A, B, via, view.edges, view.layout) : edgeGeometry(A, B, !!e.back, view.edges, view.layout);
        const kind = e.kind ?? (e.dashed ? "dashed" : "normal");
        const sel = st.sel === "e" + k;
        const dim = focusSet && !(focusSet.has(e.from) && focusSet.has(e.to));
        const hit = this.containerEl.ownerDocument.createElementNS(SVGNS, "path");
        hit.setAttribute("d", geo.d); hit.setAttribute("class", "ce-sp-ehit"); hit.dataset.edge = String(k);
        const tt = this.containerEl.ownerDocument.createElementNS(SVGNS, "title");
        tt.textContent = [EDGE_KIND_LABEL[kind], e.label ? plainOf(this.rr(e.label)) : "", e.yield ? "yield " + e.yield : ""].filter(Boolean).join(" · ") + (st.edit ? "" : "\nRight-click: copy as reaction SMILES");
        hit.appendChild(tt);
        if (!st.edit) hit.addEventListener("contextmenu", (ev) => { ev.preventDefault(); this.edgeMenu(ev, e); });
        svg.appendChild(hit);
        for (const part of edgeParts(kind, geo)) {
          const p = this.containerEl.ownerDocument.createElementNS(SVGNS, "path");
          p.setAttribute("d", part.d);
          p.setAttribute("class", `ce-sp-edge is-${part.role}` + (sel ? " is-sel" : "") + (dim ? " is-dim" : ""));
          if (part.marker) p.setAttribute("marker-end", `url(#ce-sp-${part.marker}-${this.uid})`);
          // presentation attributes: correct even if the theme CSS is missing (CSS still wins when present)
          p.setAttribute("fill", "none");
          p.setAttribute("stroke", part.role === "failed" || part.role === "cross" ? "#e03131" : part.role === "back" ? "#7048e8" : "currentColor");
          svg.appendChild(p);
          edgeEls.push({ el: p, a: e.from, b: e.to });
        }
        const sig = e.from + "|" + kind + "|" + (e.label ?? "") + "|" + (e.yield ?? "") + "|" + (e.reagents ?? []).join(".");
        const repeat = shown.has(sig); shown.add(sig);
        if (e.label && !repeat) {
          const tx = this.containerEl.ownerDocument.createElementNS(SVGNS, "text");
          tx.setAttribute("x", String(geo.lx)); tx.setAttribute("y", String(kind === "equil" && !geo.side ? geo.ly - 2 : geo.ly)); tx.setAttribute("text-anchor", geo.anchor);
          tx.setAttribute("class", "ce-sp-elabel" + (kind === "failed" ? " is-failed" : "") + (dim ? " is-dim" : ""));
          setSvgChildren(tx, runsToSvg(this.rr(e.label))); svg.appendChild(tx);
          edgeEls.push({ el: tx, a: e.from, b: e.to });
        }
        if (e.yield && !repeat) {
          const w = e.yield.length * 6.2 + 14, cx = geo.side ? geo.yx - w / 2 + 16 : geo.yx;
          const yg = this.containerEl.ownerDocument.createElementNS(SVGNS, "g");
          yg.setAttribute("class", "ce-sp-ypill" + (kind === "failed" ? " is-failed" : "") + (dim ? " is-dim" : ""));
          const pc = kind === "failed" ? "#e03131" : "#2f9e44";
          setSvgChildren(yg, `<rect x="${cx - w / 2}" y="${geo.yy - 8.5}" width="${w}" height="17" rx="8.5" fill="${pc}" fill-opacity="0.14" stroke="${pc}" stroke-opacity="0.55"/><text x="${cx}" y="${geo.yy + 4}" text-anchor="middle" fill="${pc}" font-size="10" font-weight="700">${e.yield.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
          svg.appendChild(yg);
          edgeEls.push({ el: yg, a: e.from, b: e.to });
        }
        if (!repeat) (e.reagents ?? []).forEach((smi, i, all) => {
          const rb = reagentBox(geo, i, all.length);
          if (e.label && !geo.side) rb.y -= 8;
          // drawn inside the edge layer (nested <svg>), so it always sits exactly over its arrow
          const gr = this.containerEl.ownerDocument.createElementNS(SVGNS, "g");
          gr.setAttribute("class", "ce-sp-reag" + (dim ? " is-dim" : ""));
          try {
            const key = smi + "|r";
            if (!svgCache.has(key)) svgCache.set(key, this.plugin.svgFor(stripCarbonHydrogens(parseAny(smi)), { maxHeight: 38, padding: 2 }));
            const m = svgCache.get(key)!;
            const mw = parseFloat(/width="([\d.]+)"/.exec(m)?.[1] ?? "40"), mh = parseFloat(/height="([\d.]+)"/.exec(m)?.[1] ?? "40");
            const k = Math.min(1, rb.w / mw, rb.h / mh), w = mw * k, h = mh * k;
            const x = geo.side ? rb.x + rb.w - w : rb.x + (rb.w - w) / 2, y = geo.side ? rb.y + (rb.h - h) / 2 : rb.y + rb.h - h;
            setSvgChildren(gr, m.replace(/^<svg\b([^>]*?)\swidth="[^"]*"\s+height="[^"]*"/, `<svg$1 x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"`));
          } catch { setSvgChildren(gr, `<text x="${rb.x + rb.w / 2}" y="${rb.y + rb.h - 4}" text-anchor="middle" font-size="9">${smi.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`); }
          svg.appendChild(gr);
          edgeEls.push({ el: gr, a: e.from, b: e.to });
        });
      });
      stage.setCssStyles({ width: W + "px", height: H + "px" });
    };

    // ----- nodes
    for (const n of dg.nodes.values()) {
      const b = xy.get(n.id)!;
      const sts = n.kind === "group" ? undefined : this.statusOf(n);
      const c = stage.createDiv({ cls: `ce-sp-node is-${n.kind === "group" ? "group" : isLink(n) ? "link" : n.kind}` + (st.sel === "n" + n.id ? " is-sel" : "") + (sts ? " ce-sp-s-" + sts : "") + (focusSet && !focusSet.has(n.id) ? " is-dim" : "") + (n.id === st.focus ? " is-focus" : "") + (!view.structures ? " no-struct" : "") + (n.attrs.prio ? " has-prio" : "") + (n.kind === "text" && (BR.test(n.text) || plainOf(this.rr(n.text)).length * 6.8 > wOf(n) - 30) ? " is-long" : "") });
      c.dataset.id = n.id;
      if (n.attrs.shape) c.addClass("ce-sp-shape-" + n.attrs.shape);
      if (n.attrs.color) { c.addClass("has-color"); colorCls(c, groupColor(n.attrs.color, 0)); }
      if (st.multi?.has(n.id)) c.addClass("is-sel");
      c.setCssStyles({ left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
      cards.set(n.id, c);
      const inf = info.get(n.id);
      if (n.kind === "group") {
        const gr = g.groups.get(n.group ?? "");
        if (gr) colorCls(c, groupColor(gr.color, gr.order));
        const hd = c.createDiv({ cls: "ce-sp-gnode-h" });
        setIcon(hd.createSpan(), "layers");
        appendRuns(hd.createSpan({ cls: "ce-sp-gnode-t" }), this.rr(n.text, false));
        c.createDiv({ cls: "ce-sp-gnode-n", text: `${n.members?.length ?? 0} nodes · click to expand` });
        statusBar(c, n.members ?? []);
      } else if (n.kind === "embed") {
        const ei = this.embeds.get(n.id);
        const body = c.createDiv({ cls: "ce-sp-embed is-" + (ei?.type ?? "missing") });
        if (!ei || ei.type === "missing") body.setText("⚠ " + n.text + " not found");
        else if (ei.type === "image") body.createEl("img", { attr: { src: ei.url ?? "", alt: n.text, draggable: "false" } });
        else if (ei.type === "chem") { if (ei.svg) setSvg(body, ei.svg); else body.setText("⚠ " + (ei.err ?? "unreadable")); }
        else body.setText("📄 " + n.text);
        const cap = this.embedCaption(n);
        if (cap) appendRuns(c.createDiv({ cls: "ce-sp-caption" }), this.rr(cap));
        if (st.edit) c.createDiv({ cls: "ce-sp-resize", attr: { "aria-label": "Drag to resize" } });
        if (!st.edit) c.ondblclick = (e) => { e.stopPropagation(); void this.plugin.app.workspace.openLinkText(n.text, this.ctx.sourcePath, e.ctrlKey || e.metaKey); };
      } else if (!isLink(n)) {
        if (n.kind === "smiles") {
          if (view.structures) structure(c, n.text, D.sH);
          if (n.alias) appendRuns(c.createDiv({ cls: "ce-sp-caption" }), this.rr(n.alias));
          else if (!view.structures) c.createDiv({ cls: "ce-sp-caption is-smiles", text: n.text });
          if (sts && sts !== "planned") c.createDiv({ cls: "ce-sp-stchip", text: STATUS_LABEL[sts] });
        } else {
          // labels may span several lines (<br>, typed with Shift+Enter)
          const lab = c.createDiv({ cls: "ce-sp-label" });
          n.text.split(BR).forEach((part, i) => { if (i) lab.createEl("br"); appendRuns(lab, this.rr(part)); });
        }
      } else if (inf) {
        if (inf.missing) c.addClass("is-missing");
        const hd = c.createDiv({ cls: "ce-sp-cardh" });
        hd.createSpan({ cls: "ce-sp-code", text: n.alias ?? inf.code ?? n.text });
        const lab = n.attrs.status && !normStatus(inf.status) ? undefined : inf.status;
        if (lab || sts) hd.createSpan({ cls: `ce-lab-badge ce-sp-sbadge`, text: n.attrs.status ? STATUS_LABEL[sts!] ?? n.attrs.status : lab ?? "" });
        if (inf.smiles && view.structures) structure(c, inf.smiles, D.lH);
        const ft = c.createDiv({ cls: "ce-sp-cardf" });
        appendRuns(ft.createSpan({ cls: "ce-sp-ttl" }), this.rr(inf.missing ? t("note not found — click to create") : inf.title ?? "", false));
        if (typeof inf.yieldPct === "number" && isFinite(inf.yieldPct)) ft.createSpan({ cls: "ce-sp-yield", text: Math.round(inf.yieldPct) + "%" });
      }
      // badges: priority, note, tags
      if (n.attrs.prio) { const pb = c.createDiv({ cls: "ce-sp-prio ce-sp-pr-" + Math.min(4, prioRank(n.attrs.prio)), text: n.attrs.prio }); setTooltip(pb, "Priority " + n.attrs.prio); }
      const tip = [n.attrs.note, n.attrs.tag ? n.attrs.tag.split(/[,\s]+/).filter(Boolean).map((x) => "#" + x).join(" ") : ""].filter(Boolean).join("\n");
      if (tip && view.notes === "badge") { const host = c.querySelector<HTMLElement>(".ce-sp-cardf") ?? c; const nb = host.createDiv({ cls: "ce-sp-notei" }); if (host !== c) host.insertBefore(nb, host.querySelector(".ce-sp-yield")); setIcon(nb, "message-square-text"); setTooltip(nb, tip); }
      if (n.attrs.note && view.notes === "show") { const nt = c.createDiv({ cls: "ce-sp-notetxt" }); appendRuns(nt, this.rr(n.attrs.note, false)); setTooltip(nt, tip); }
      if (!st.edit) {
        c.onclick = (e) => {
          if (pz.moved) return;
          if (n.kind === "group") { st.collapsed!.delete(n.group ?? ""); void this.render(); return; }
          if (isLink(n) && inf?.file && !(e.ctrlKey || e.metaKey)) this.quickPanel(root, c, n, inf);
          else if (isLink(n)) void this.plugin.app.workspace.openLinkText(n.text, this.folder && inf?.file ? inf.file.path : this.ctx.sourcePath, e.ctrlKey || e.metaKey);
          else this.nodeMenu(e, n, null);
        };
        if (isLink(n)) c.ondblclick = (e) => { e.stopPropagation(); this.closePanel(); void this.plugin.app.workspace.openLinkText(n.text, this.folder && inf?.file ? inf.file.path : this.ctx.sourcePath, false); };
        c.oncontextmenu = (e) => { e.preventDefault(); if (n.kind !== "group") this.nodeMenu(e, n, inf ?? null); };
      } else {
        c.createDiv({ cls: "ce-sp-handle", attr: { "aria-label": "Drag to connect" } });
        c.ondblclick = (e) => { e.stopPropagation(); this.renameInline(g.nodes.get(n.id)!, b); };
        c.oncontextmenu = (e) => { e.preventDefault(); const nn = g.nodes.get(n.id); if (nn) { this.editMenu(e, nn); this.drawActions(actions!); } };
      }
    }
    drawEdges();

    // hover highlight (view mode)
    if (!st.edit) {
      const nb = new Map<string, Set<string>>();
      for (const e of dg.edges) { (nb.get(e.from) ?? nb.set(e.from, new Set()).get(e.from)!).add(e.to); (nb.get(e.to) ?? nb.set(e.to, new Set()).get(e.to)!).add(e.from); }
      for (const [id, c] of cards) {
        c.addEventListener("mouseenter", () => { stage.addClass("has-hl"); c.addClass("is-hl"); for (const o of nb.get(id) ?? []) cards.get(o)?.addClass("is-hl"); for (const e of edgeEls) if (e.a === id || e.b === id) e.el.classList.add("is-hl"); });
        c.addEventListener("mouseleave", () => { stage.removeClass("has-hl"); stage.querySelectorAll(".is-hl").forEach((x) => x.classList.remove("is-hl")); });
      }
    }

    // ----- edit interactions
    if (st.edit) {
      const toStage = (cx: number, cy: number) => { const r = vp.getBoundingClientRect(); return { x: (cx - r.left - pz.x) / pz.k, y: (cy - r.top - pz.y) / pz.k }; };
      const multi = st.multi ?? (st.multi = new Set<string>());
      const paintSel = () => {
        stage.querySelectorAll(".ce-sp-node.is-sel").forEach((x) => x.classList.remove("is-sel"));
        if (st.sel?.startsWith("n")) cards.get(st.sel.slice(1))?.addClass("is-sel");
        for (const id of multi) cards.get(id)?.addClass("is-sel");
        drawEdges(); this.drawActions(actions!);
      };
      /** select one thing (clears the multi-selection) or, with `add`, toggle a node in it */
      const select = (s: string | null, add = false) => {
        if (add && s?.startsWith("n")) {
          const id = s.slice(1);
          if (st.sel?.startsWith("n") && !multi.size) multi.add(st.sel.slice(1));
          if (multi.has(id)) multi.delete(id); else multi.add(id);
          st.sel = multi.size ? "n" + [...multi][multi.size - 1] : null;
          if (multi.size === 1) multi.clear();
        } else { multi.clear(); st.sel = s; }
        paintSel();
      };
      this.inlineHost = { stage, toStage, cards };
      stage.addEventListener("pointerdown", (ev) => {
        const target = ev.target as HTMLElement;
        const handle = target.closest(".ce-sp-handle");
        const resize = target.closest(".ce-sp-resize");
        vp.focus({ preventScroll: true });
        const card = target.closest<HTMLElement>(".ce-sp-node");
        const ehit = target.closest<SVGElement>(".ce-sp-ehit");
        if (target.closest(".ce-sp-ghead")) return;
        if (ehit) { ev.stopPropagation(); select("e" + ehit.dataset.edge); return; }
        if (!card) {
          if (st.sel || multi.size) select(null);
          return;
        }
        ev.stopPropagation(); ev.preventDefault();
        const id = card.dataset.id!;
        const b = xy.get(id)!;
        const p0 = toStage(ev.clientX, ev.clientY);
        try { stage.setPointerCapture(ev.pointerId); } catch { /* */ }
        if (resize) {
          // resize an embedded image / scheme (keeps the aspect ratio); saved as {w: …}
          const ratio = b.h / b.w, w0 = b.w, keepH = g.nodes.get(id)?.kind !== "embed";
          const move = (e: PointerEvent) => {
            const q = toStage(e.clientX, e.clientY);
            b.w = Math.max(60, Math.round((w0 + q.x - p0.x) / 4) * 4); if (!keepH) b.h = Math.round(b.w * ratio);
            card.setCssStyles({ width: b.w + "px", height: b.h + "px" });
            drawEdges();
          };
          const up = () => {
            stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up);
            const node = g.nodes.get(id)!;
            node.attrs.w = String(b.w);
            if (/^\d+$/.test(node.alias ?? "")) node.alias = undefined;
            for (const [k, r] of xy) g.pos.set(k, { x: r.x, y: r.y });
            st.sel = "n" + id; void this.save();
          };
          stage.addEventListener("pointermove", move); stage.addEventListener("pointerup", up);
          return;
        }
        if (handle) {
          // connect: rubber band from the handle
          const line = this.containerEl.ownerDocument.createElementNS(SVGNS, "path");
          line.setAttribute("class", "ce-sp-rubber");
          svg.appendChild(line);
          const sx = TB ? b.x + b.w / 2 : b.x + b.w, sy = TB ? b.y + b.h : b.y + b.h / 2;
          const move = (e: PointerEvent) => { const q = toStage(e.clientX, e.clientY); line.setAttribute("d", `M${sx},${sy} L${q.x},${q.y}`); };
          const up = (e: PointerEvent) => {
            stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up); line.remove();
            const q = toStage(e.clientX, e.clientY);
            const hitId = [...xy.entries()].find(([k, r]) => k !== id && q.x >= r.x && q.x <= r.x + r.w && q.y >= r.y && q.y <= r.y + r.h)?.[0];
            if (hitId) this.connect(id, hitId);
            else if (Math.hypot(q.x - sx, q.y - sy) > 30) this.prompt("New connected node", "Text, [[note]] or SMILES", "", (v) => this.addNode(v, { x: q.x, y: q.y - 23 }, id));
          };
          stage.addEventListener("pointermove", move); stage.addEventListener("pointerup", up);
          return;
        }
        // drag to move (click = select)
        let moved = false;
        const frames0 = new Map([...frames].map(([k, f]) => [k, { ...f }]));
        const shift = ev.shiftKey;
        // dragging a node of the multi-selection moves all of them
        const group = multi.has(id) && multi.size > 1 ? [...multi].filter((k) => xy.has(k)) : [id];
        const start = new Map(group.map((k) => [k, { x: xy.get(k)!.x, y: xy.get(k)!.y }]));
        const pStart = { ...p0 };
        const move = (e: PointerEvent) => {
          const q = toStage(e.clientX, e.clientY);
          const dx = q.x - pStart.x, dy = q.y - pStart.y;
          if (!moved && Math.hypot(dx, dy) < 4) return;
          moved = true;
          for (const k of group) {
            const r = xy.get(k)!, s0 = start.get(k)!;
            r.x = Math.max(0, Math.round((s0.x + dx) / 4) * 4); r.y = Math.max(0, Math.round((s0.y + dy) / 4) * 4);
            cards.get(k)?.setCssStyles({ left: r.x + "px", top: r.y + "px" });
          }
          drawEdges();
        };
        const up = () => {
          stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up);
          if (!moved) { select("n" + id, shift); return; }
          for (const [k, r] of xy) g.pos.set(k, { x: r.x, y: r.y });
          // drop into / out of a group frame
          const cx = b.x + b.w / 2, cy = b.y + b.h / 2, node = g.nodes.get(id)!;
          const into = [...frames0.values()].find((f) => cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h);
          if (into && into.id !== node.group) { node.group = into.id; new Notice(`Moved into “${into.title}”`); }
          else if (!into && node.group && frames0.has(node.group)) { new Notice(`Removed from “${g.groups.get(node.group)?.title ?? node.group}”`); node.group = undefined; }
          if (group.length === 1) { multi.clear(); st.sel = "n" + id; }
          void this.save();
        };
        stage.addEventListener("pointermove", move); stage.addEventListener("pointerup", up);
      });
      vp.addEventListener("pointerdown", (e) => { if (e.target === vp && (st.sel || multi.size)) select(null); });
      // drag on empty space: selection box, like ChemDraw (Shift adds to the selection); capture phase, before panning
      vp.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || spaceDown || ev.pointerType !== "mouse" || (ev.target as HTMLElement).closest(".ce-sp-node, .ce-sp-ghead, .ce-sp-legend, .ce-sp-mini, .ce-sp-ehit, .ce-sp-zoom, .ce-sp-palette, .ce-sp-ctx, .ce-sp-inline, .ce-sp-help")) return;
        ev.stopImmediatePropagation();
        vp.focus({ preventScroll: true });
        if (!ev.shiftKey) { multi.clear(); st.sel = null; }
        ev.stopPropagation(); ev.preventDefault();
        const a0 = toStage(ev.clientX, ev.clientY);
        const box = stage.createDiv({ cls: "ce-sp-marquee" });
        try { stage.setPointerCapture(ev.pointerId); } catch { /* */ }
        const rect = (q: { x: number; y: number }) => ({ x: Math.min(a0.x, q.x), y: Math.min(a0.y, q.y), w: Math.abs(q.x - a0.x), h: Math.abs(q.y - a0.y) });
        const move = (e: PointerEvent) => { const r = rect(toStage(e.clientX, e.clientY)); box.setCssStyles({ left: r.x + "px", top: r.y + "px", width: r.w + "px", height: r.h + "px" }); };
        const up = (e: PointerEvent) => {
          stage.removeEventListener("pointermove", move); stage.removeEventListener("pointerup", up); box.remove();
          const r = rect(toStage(e.clientX, e.clientY));
          if (r.w + r.h > 6) for (const [k, b2] of xy) if (b2.x < r.x + r.w && b2.x + b2.w > r.x && b2.y < r.y + r.h && b2.y + b2.h > r.y && g.nodes.has(k)) multi.add(k);
          st.sel = multi.size ? "n" + [...multi][multi.size - 1] : null;
          if (multi.size === 1) multi.clear();
          paintSel();
        };
        stage.addEventListener("pointermove", move); stage.addEventListener("pointerup", up);
      }, true);

      // double-click on empty space: type a note right there (Scapple / OneNote style)
      vp.addEventListener("dblclick", (e) => {
        const t = e.target as HTMLElement;
        if (t.closest(".ce-sp-node, .ce-sp-ghead, .ce-sp-inline, .ce-sp-legend, .ce-sp-mini")) return;
        e.preventDefault();
        const q = toStage(e.clientX, e.clientY);
        this.inlineEdit({ x: q.x - 86, y: q.y - 20, w: 172 }, "", (v) => this.addNode(typedToken(v), { x: Math.round(q.x - 86), y: Math.round(q.y - 23) }));
      });
      vp.addEventListener("paste", (e) => { e.preventDefault(); e.stopPropagation(); void this.pasteInto(e); });
      vp.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
      vp.addEventListener("drop", (e) => {
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (!files.length) return;
        e.preventDefault(); e.stopPropagation();
        void this.dropInto(files, toStage(e.clientX, e.clientY));
      });
      vp.addEventListener("keyup", (e) => { if (e.key === " ") { spaceDown = false; vp.removeClass("is-grab"); } });
      vp.addEventListener("keydown", (e) => {
        if ((e.target as HTMLElement).closest(".ce-sp-inline")) return;
        if (e.key === " ") { e.preventDefault(); spaceDown = true; vp.addClass("is-grab"); return; }
        const mod = e.ctrlKey || e.metaKey;
        if (mod && e.key.toLowerCase() === "a") { e.preventDefault(); for (const k of g.nodes.keys()) if (xy.has(k)) multi.add(k); st.sel = multi.size ? "n" + [...multi][0] : null; paintSel(); return; }
        if (mod && e.key.toLowerCase() === "c") { e.preventDefault(); this.copySelection(false); return; }
        if (mod && e.key.toLowerCase() === "x") { e.preventDefault(); this.copySelection(true); return; }
        if (mod && e.key.toLowerCase() === "d") { e.preventDefault(); this.duplicateSelection(); return; }
        if (!mod && !e.altKey && e.key.startsWith("Arrow") && (st.sel?.startsWith("n") || multi.size)) {
          // nudge (Shift: bigger steps)
          e.preventDefault();
          const d = e.shiftKey ? 20 : 4, dx = e.key === "ArrowLeft" ? -d : e.key === "ArrowRight" ? d : 0, dy = e.key === "ArrowUp" ? -d : e.key === "ArrowDown" ? d : 0;
          for (const [k, r] of xy) if (g.nodes.has(k) && !g.pos.has(k)) g.pos.set(k, { x: r.x, y: r.y });
          for (const n of this.targets()) { const p = g.pos.get(n.id); if (p) { p.x = Math.max(0, p.x + dx); p.y = Math.max(0, p.y + dy); } }
          void this.save();
          return;
        }
        if (!mod && !e.altKey && !st.sel && !multi.size) {
          const k = e.key.toLowerCase();
          if (k === "t") { e.preventDefault(); this.newIdeaAtCenter(); return; }
          if (k === "s") { e.preventDefault(); this.plugin.openEditor(null, (r) => this.addNode(r.smiles, this.pasteAt()), { title: "New structure node", saveLabel: "Add" }); return; }
          if (k === "l") { e.preventDefault(); g.pos.clear(); void this.save(); return; }
        }
        if ((e.key === "Delete" || e.key === "Backspace") && (st.sel || multi.size)) { e.preventDefault(); this.deleteSel(); }
        if (e.key === "Escape") select(null);
        const one = st.sel?.startsWith("n") && !multi.size ? g.nodes.get(st.sel.slice(1)) : undefined;
        if (!one) return;
        const b = xy.get(one.id);
        if ((e.key === "Enter" || e.key === "F2") && b) { e.preventDefault(); this.renameInline(one, b); }
        if (e.key === "Tab" && b) {
          // Tab: a new connected idea next to this one (mind-map style)
          e.preventDefault();
          const at = TB ? { x: b.x, y: b.y + b.h + 70, w: Math.max(172, b.w) } : { x: b.x + b.w + 90, y: b.y + b.h / 2 - 23, w: 172 };
          this.inlineEdit(at, "", (v) => this.addNode(typedToken(v), { x: Math.round(at.x), y: Math.round(at.y) }, one.id));
        }
      });
      this.drawActions(actions!);
    }

    // ----- overlays: legend, minimap
    if (view.legend) this.legend(vp, dg);
    if (view.minimap) this.minimap(vp, pz, xy, frames, () => extent(), dg);

    // pan / zoom (+ keep the view across edits)
    pz.onZoom = () => { st.view = { x: pz.x, y: pz.y, k: pz.k }; };
    vp.addEventListener("pointerup", () => { st.view = { x: pz.x, y: pz.y, k: pz.k }; });
    const fit = () => pz.fitRect(0, 0, W, H + (view.legend ? 44 : 0), 16, 1);
    // floating zoom control (bottom-right), like a drawing app
    const zc = vp.createDiv({ cls: "ce-sp-zoom" });
    zc.addEventListener("pointerdown", (e) => e.stopPropagation());
    const zb = (icon: string, l: string, run: () => void) => { const b = zc.createEl("button", { cls: "clickable-icon", attr: { "aria-label": l } }); setIcon(b, icon); b.onclick = run; return b; };
    zb("minus", "Zoom out (Ctrl/⌘ + wheel)", () => pz.zoomAt(pz.k / 1.25, vp.clientWidth / 2, vp.clientHeight / 2));
    const zl = zc.createEl("button", { cls: "ce-sp-zoomlbl", attr: { "aria-label": "Fit to view" } });
    zl.onclick = () => fit();
    zb("plus", "Zoom in (Ctrl/⌘ + wheel)", () => pz.zoomAt(pz.k * 1.25, vp.clientWidth / 2, vp.clientHeight / 2));
    zb("scan", "Fit (Shift+1)", () => fit());
    const prevApply = pz.onApply;
    pz.onApply = () => { prevApply(); zl.setText(Math.round(pz.k * 100) + "%"); };
    const exportNodes = async (): Promise<ExportNode[]> => Promise.all([...dg.nodes.values()].map(async (n): Promise<ExportNode> => {
      const b = xy.get(n.id)!, inf = info.get(n.id);
      const common = { id: n.id, ...b, st: n.kind === "group" ? undefined : this.statusOf(n), prio: n.attrs.prio, prioRank: n.attrs.prio ? prioRank(n.attrs.prio) : undefined, note: view.notes === "show" ? n.attrs.note : undefined };
      if (n.kind === "group") return { ...common, kind: "group", title: n.text, count: n.members?.length };
      if (n.kind === "embed") {
        const ei = this.embeds.get(n.id);
        let image: string | undefined;
        if (ei?.type === "image" && ei.file) image = await dataUrl(this.plugin.app, ei.file);
        return { ...common, kind: "embed", title: n.text, caption: this.embedCaption(n), doc: ei?.doc, image };
      }
      if (isLink(n)) return { ...common, kind: "link", smiles: view.structures ? inf?.smiles : undefined, code: n.alias ?? inf?.code ?? n.text, title: inf?.title, status: n.attrs.status && !normStatus(inf?.status) ? STATUS_LABEL[common.st!] : inf?.status, yieldPct: inf?.yieldPct };
      if (n.kind === "smiles") return { ...common, kind: "smiles", smiles: view.structures ? n.text : undefined, caption: n.alias ?? (view.structures ? undefined : n.text) };
      return { ...common, kind: "text", title: n.text.split(BR).join(" ") };
    }));
    const exportEdges = (): ExportEdge[] => dg.edges.map((e, ei) => ({ from: e.from, to: e.to, label: e.label, kind: e.kind, back: e.back, yield: e.yield, reagents: e.reagents, via: viaOf(ei) }));
    const extras = (): PlanExtras => ({ title: opts.title || "Synthesis plan", groups: [...frames.values()], columns: columns(), legend: view.legend, style: view.edges, dir: view.layout, formula: view.formula });
    exBtn.onclick = (ev) => this.exportMenu(ev, exportNodes, exportEdges, extras);
    viewBtn.onclick = () => this.toggleViewPop(viewBtn, view, g);
    window.requestAnimationFrame(() => {
      st.vw = vp.clientWidth || st.vw; st.vh = vp.clientHeight || st.vh;
      if (st.view) { pz.x = st.view.x; pz.y = st.view.y; pz.k = st.view.k; pz.apply(); } else fit();
      if (st.viewOpen) this.toggleViewPop(viewBtn, view, g, true);
    });
    if (g.errors.length) root.createDiv({ cls: "ce-sp-warn", text: g.errors.slice(0, 3).join(" · ") });
  }

  // ------------------------------------------------------------------ embeds, paste, drop, full screen

  private readonly uid = "sp" + (++UID);
  private ro: ResizeObserver | null = null;
  /** centre of the visible part of the map, in map coordinates (pasted items land here) */
  private viewCenter: () => { x: number; y: number } = () => ({ x: 40, y: 40 });
  private pasteN = 0;
  private pasteAt() { const c = this.viewCenter(), k = (this.pasteN++ % 6) * 40; return { x: Math.round(c.x - 86 + k), y: Math.round(c.y - 50 + k) }; }

  /** Resolve and render every ![[file]] node (images and structure files); cached by path + mtime. */
  private async loadEmbeds(g: PlanGraph) {
    const app = this.plugin.app;
    this.embeds = new Map();
    await Promise.all([...g.nodes.values()].filter((n) => n.kind === "embed").map(async (n) => {
      const f = app.metadataCache.getFirstLinkpathDest(n.text, this.ctx.sourcePath);
      if (!f) { this.embeds.set(n.id, { file: null, type: "missing", nw: 0, nh: 0 }); return; }
      this.files.add(f.path);
      const key = f.path + "@" + f.stat.mtime;
      const hit = EMBED_CACHE.get(key);
      if (hit) { this.embeds.set(n.id, hit); return; }
      let e: EmbedInfo;
      if (IMG_EXT.test(f.extension)) {
        const url = app.vault.getResourcePath(f);
        const img = new Image();
        img.src = url;
        try { await Promise.race([img.decode(), new Promise((_, rej) => window.setTimeout(rej, 4000))]); } catch { /* size unknown */ }
        e = { file: f, type: "image", url, nw: img.naturalWidth || 240, nh: img.naturalHeight || 160 };
      } else if (CHEM_EXT.test(f.extension)) {
        try {
          const doc = f.extension.toLowerCase() === "cdx" ? parseCdx(await app.vault.readBinary(f)) : parseAny(await app.vault.cachedRead(f), formatForExtension(f.extension));
          const svg = this.plugin.svgFor(stripCarbonHydrogens(doc), { padding: 4 });
          const nw = parseFloat(/width="([\d.]+)"/.exec(svg)?.[1] ?? "200"), nh = parseFloat(/height="([\d.]+)"/.exec(svg)?.[1] ?? "120");
          let smiles: string | undefined;
          if (!doc.arrows.length) { try { smiles = docToSmiles(doc); } catch { /* */ } }
          e = { file: f, type: "chem", doc, svg, nw, nh, smiles };
        } catch (err) { e = { file: f, type: "chem", nw: 200, nh: 60, err: errMsg(err) }; }
      } else e = { file: f, type: "other", nw: 200, nh: 40 };
      EMBED_CACHE.set(key, e);
      this.embeds.set(n.id, e);
    }));
  }

  /** Embed width: `{w: 320}` or a numeric alias (`![[img.png|320]]`); otherwise a sensible default. */
  private embedSize(n: PlanNode, D: Dims): { w: number; h: number } {
    const e = this.embeds.get(n.id);
    const cap = this.embedCaption(n) ? 22 : 0;
    const want = parseFloat(n.attrs.w ?? (/^\d+$/.test(n.alias ?? "") ? n.alias! : ""));
    if (!e || e.type === "missing" || e.type === "other") return { w: Math.max(D.nw, want || 0), h: 56 + cap };
    const def = e.type === "image" ? Math.min(e.nw, 300) : Math.min(Math.max(e.nw + 12, D.nw), 380);
    const w = Math.max(60, Math.min(1600, want || def));
    const inner = w - (e.type === "image" ? 8 : 12);
    return { w, h: Math.round(inner * (e.nh / Math.max(1, e.nw))) + (e.type === "image" ? 8 : 12) + cap };
  }
  private embedCaption(n: PlanNode) { return n.alias && !/^\d+$/.test(n.alias) ? n.alias : n.attrs.caption; }

  /** Open this block in its own tab (Ctrl/Cmd-click: a new window). Edits are written into the note. */
  private openFullscreen(ev?: MouseEvent) {
    const info = this.ctx.getSectionInfo(this.containerEl);
    if (!info) { new Notice("Couldn't locate this block — switch to reading view or live preview and try again."); return; }
    // the block is identified by its position among the note's synthesis-plan blocks (robust to edits above it)
    const index = planBlocks(info.text).findIndex((b) => b.lineStart === info.lineStart);
    this.closePanel(); this.closeViewPop();
    const leaf = this.plugin.app.workspace.getLeaf(ev && (ev.ctrlKey || ev.metaKey) ? "window" : "tab");
    void leaf.setViewState({ type: PLAN_VIEW, active: true, state: { file: this.ctx.sourcePath, index: Math.max(0, index), edit: this.state().edit } });
  }

  // ------------------------------------------------------------------ idea board: inline typing, styles, multi-selection

  private lastXY: Map<string, Box> | null = null;
  private inlineHost: { stage: HTMLElement; toStage: (x: number, y: number) => { x: number; y: number }; cards: Map<string, HTMLElement> } | null = null;

  /** A text box right on the map. Enter saves, Shift+Enter starts a new line, Esc cancels. */
  private inlineEdit(at: { x: number; y: number; w: number }, initial: string, commit: (v: string) => void) {
    const host = this.inlineHost; if (!host) return;
    host.stage.querySelector(".ce-sp-inline")?.remove();
    const ta = host.stage.createEl("textarea", { cls: "ce-sp-inline", attr: { placeholder: "Type an idea, a SMILES or [[note]]", rows: "1", spellcheck: "true" } });
    ta.value = initial.split(BR).join("\n");
    ta.setCssStyles({ left: at.x + "px", top: at.y + "px", width: Math.max(140, at.w) + "px" });
    const grow = () => { ta.style.removeProperty("height"); ta.setCssStyles({ height: ta.scrollHeight + "px" }); };
    let done = false;
    const finish = (save: boolean) => {
      if (done) return; done = true;
      const v = ta.value.trim().split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join("<br>");
      ta.remove();
      if (save && v && v !== initial) commit(v);
    };
    ta.addEventListener("input", grow);
    ta.addEventListener("pointerdown", (e) => e.stopPropagation());
    ta.addEventListener("dblclick", (e) => e.stopPropagation());
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
      else if (e.key === "Escape") { e.preventDefault(); finish(false); }
      else if (e.key === "Tab") { e.preventDefault(); finish(true); }
    });
    ta.addEventListener("blur", () => finish(true));
    window.setTimeout(() => { ta.focus(); ta.select(); grow(); }, 0);
  }

  /** Rename in place for labels; other nodes use the dialog. */
  private renameInline(n: PlanNode, b: Box) {
    if (n.kind !== "text") { this.rename(n); return; }
    this.inlineEdit({ x: b.x, y: b.y + Math.max(0, b.h / 2 - 20), w: b.w }, n.text, (v) => this.renameTo(n, typedToken(v)));
  }

  // ------------------------------------------------------------------ copy / cut / duplicate / paste of map pieces

  /** The selected nodes (with their arrows, groups and relative positions) as plan text. Pastes into any map — or into a note. */
  private fragment(ns: PlanNode[]): string {
    const g = this.g, ids = new Set(ns.map((n) => n.id)), xy = this.lastXY;
    const sub: PlanGraph = { nodes: new Map(), edges: g.edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ ...e })), errors: [], pos: new Map(), comments: [], groups: new Map() };
    ns.forEach((n, i) => sub.nodes.set(n.id, { ...n, attrs: { ...n.attrs }, order: i }));
    for (const n of ns) if (n.group && g.groups.has(n.group)) sub.groups.set(n.group, { ...g.groups.get(n.group)! });
    const bs = ns.map((n) => xy?.get(n.id)).filter((b): b is Box => !!b);
    const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
    for (const n of ns) { const b = xy?.get(n.id); if (b) sub.pos.set(n.id, { x: Math.round(b.x - x0), y: Math.round(b.y - y0) }); }
    return PLAN_CLIP + "\n" + serializePlan(sub, {}, []);
  }

  private copySelection(cut: boolean) {
    const ns = this.targets();
    if (!ns.length) {
      const st = this.state();
      if (st.sel?.startsWith("e")) { const e = this.g.edges[+st.sel.slice(1)]; const r = e ? this.edgeReaction(e) : null; if (r) this.copyText(r, "Reaction SMILES"); }
      return;
    }
    void navigator.clipboard.writeText(this.fragment(ns)).then(() => {
      new Notice(`${ns.length} node${ns.length > 1 ? "s" : ""} ${cut ? "cut" : "copied"} — paste into any map (or a note)`);
      if (cut) this.deleteSel();
    });
  }

  private duplicateSelection() {
    const ns = this.targets(); if (!ns.length) return;
    this.mergeFragment(this.fragment(ns), true);
  }

  /** Paste plan text (from Copy) into this map, next to the view centre; with `dup`, labels get “(copy)” so they become new nodes. */
  private mergeFragment(text: string, dup = false) {
    const f = parsePlan(text.split(/\r?\n/), okSmiles), g = this.g, st = this.state();
    if (!f.nodes.size) return false;
    const rename = new Map<string, string>();
    const reused = new Set<string>();
    for (const n of f.nodes.values()) {
      let id = n.id;
      // a structure / experiment already on this map is the same node: reuse it (arrows attach to it), don't move it
      if (g.nodes.has(id) && n.kind !== "text") { rename.set(n.id, id); reused.add(n.id); continue; }
      if (g.nodes.has(id)) {
        let k = 1, t = n.text + " (copy)";
        while (g.nodes.has("text:" + t)) t = `${n.text} (copy ${++k})`;
        n.text = t; id = "text:" + t;
      }
      rename.set(n.id, id);
      if (!g.nodes.has(id)) g.nodes.set(id, { ...n, id, order: g.nodes.size });
    }
    for (const gr of f.groups.values()) if (!g.groups.has(gr.id)) g.groups.set(gr.id, { ...gr, order: g.groups.size });
    for (const e of f.edges) {
      const a = rename.get(e.from) ?? e.from, b = rename.get(e.to) ?? e.to;
      if (!g.edges.some((x) => x.from === a && x.to === b)) g.edges.push({ ...e, from: a, to: b });
    }
    // place the piece in view; freeze the rest of the map where it is
    if (!g.pos.size && this.lastXY) for (const [k, r] of this.lastXY) if (g.nodes.has(k)) g.pos.set(k, { x: Math.round(r.x), y: Math.round(r.y) });
    const at = dup ? (() => { const b = this.lastXY; const xs = [...rename.keys()].map((k) => b?.get(k)).filter((x): x is Box => !!x); return xs.length ? { x: Math.min(...xs.map((x) => x.x)) + 30, y: Math.min(...xs.map((x) => x.y)) + 30 } : this.pasteAt(); })() : this.pasteAt();
    let i = 0;
    const placed = [...rename].filter(([old]) => !reused.has(old));
    for (const [old, id] of placed) { const p = f.pos.get(old) ?? { x: (i % 4) * 200, y: Math.floor(i / 4) * 150 }; g.pos.set(id, { x: Math.round(at.x + p.x), y: Math.round(at.y + p.y) }); i++; }
    st.multi = new Set(placed.map(([, id]) => id)); st.sel = placed.length ? "n" + placed[0][1] : null;
    if (st.multi.size === 1) st.multi.clear();
    void this.save();
    new Notice(placed.length ? `${placed.length} node${placed.length > 1 ? "s" : ""} pasted` + (reused.size ? ` · ${reused.size} structure${reused.size > 1 ? "s were" : " was"} already on this map (linked, not copied)` : "") : "Everything you pasted is already on this map");
    return true;
  }

  private newIdeaAtCenter() {
    const c = this.viewCenter();
    this.inlineEdit({ x: c.x - 86, y: c.y - 20, w: 172 }, "", (v) => this.addNode(typedToken(v), { x: Math.round(c.x - 86), y: Math.round(c.y - 23) }));
  }

  /** Nodes the selection actions apply to: the multi-selection, or the selected node. */
  private targets(): PlanNode[] {
    const st = this.state(), g = this.g;
    if (st.multi?.size) return [...st.multi].map((id) => g.nodes.get(id)).filter((x): x is PlanNode => !!x);
    const one = st.sel?.startsWith("n") ? g.nodes.get(st.sel.slice(1)) : undefined;
    return one ? [one] : [];
  }

  private styleMenu(ev: MouseEvent) {
    const ns = this.targets(); if (!ns.length) return;
    const m = new Menu();
    const cur = ns[0].attrs;
    for (const [k, label, icon] of SHAPES) m.addItem((i) => i.setTitle(label).setIcon(icon).setChecked((cur.shape ?? "") === k).onClick(() => { for (const n of ns) { if (k) n.attrs.shape = k; else delete n.attrs.shape; } void this.save(); }));
    m.addSeparator();
    m.addItem((i) => i.setTitle("No colour").setChecked(!cur.color).onClick(() => { for (const n of ns) delete n.attrs.color; void this.save(); }));
    for (const c of NODE_COLORS) m.addItem((i) => i.setTitle("Colour: " + c).setChecked(cur.color === c).onClick(() => { for (const n of ns) n.attrs.color = c; void this.save(); }));
    m.showAtMouseEvent(ev);
  }

  /** Align / tidy the multi-selection (positions become pinned). */
  private arrange(how: "left" | "top" | "row" | "column") {
    const ns = this.targets(), xy = this.lastXY; if (ns.length < 2 || !xy) return;
    const g = this.g;
    for (const [k, r] of xy) if (g.nodes.has(k) && !g.pos.has(k)) g.pos.set(k, { x: r.x, y: r.y });
    const boxes = ns.map((n) => ({ n, b: xy.get(n.id)! })).filter((x) => x.b);
    if (how === "left") { const x = Math.min(...boxes.map((x) => x.b.x)); for (const { n } of boxes) g.pos.get(n.id)!.x = x; }
    if (how === "top") { const y = Math.min(...boxes.map((x) => x.b.y)); for (const { n } of boxes) g.pos.get(n.id)!.y = y; }
    if (how === "row") { boxes.sort((a, b) => a.b.x - b.b.x); let x = boxes[0].b.x; const y = Math.min(...boxes.map((v) => v.b.y)); for (const { n, b } of boxes) { g.pos.set(n.id, { x, y }); x += b.w + 40; } }
    if (how === "column") { boxes.sort((a, b) => a.b.y - b.b.y); let y = boxes[0].b.y; const x = Math.min(...boxes.map((v) => v.b.x)); for (const { n, b } of boxes) { g.pos.set(n.id, { x, y }); y += b.h + 30; } }
    void this.save();
  }

  /** Add whatever is on the clipboard: ChemDraw / Molfile / SMILES → structure (a scheme becomes a .cdxml file), image → file, text → label. */
  private async pasteInto(ev: ClipboardEvent | null) {
    const plain = ev?.clipboardData?.getData("text/plain") ?? "";
    if (plain.startsWith(PLAN_CLIP) && this.mergeFragment(plain)) return;
    const clip = await readClip(ev);
    if (clip.text?.startsWith(PLAN_CLIP) && this.mergeFragment(clip.text)) return;
    if (clip.doc) {
      const d = clip.doc;
      if (!d.arrows.length && !d.pluses.length && !d.texts.length && d.atoms.length) {
        let smi = "";
        try { smi = docToSmiles(d); } catch { /* fall back to a file */ }
        if (smi) { this.addNode(smi, this.pasteAt()); new Notice(`Structure pasted${clip.source === "ChemDraw" ? " from ChemDraw" : ""}`); return; }
      }
      await this.addFileNode(`${clip.source === "ChemDraw" ? "ChemDraw" : "Scheme"} ${stamp()}.cdxml`, serialize(d, "cdxml"), this.pasteAt());
      new Notice(`Scheme pasted${clip.source === "ChemDraw" ? " from ChemDraw" : ""} as a .cdxml file (opens in ChemDraw)`);
      return;
    }
    if (clip.image) { await this.addFileNode(`Pasted image ${stamp()}.${clip.image.ext}`, clip.image.data, this.pasteAt()); return; }
    if (clip.text) {
      const t = clip.text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(" ").slice(0, 240);
      this.addNode(nodeToken({ kind: "text", text: t }), this.pasteAt());
      return;
    }
    new Notice("Nothing to paste. Clipboard formats: " + (clip.formats.join(", ") || "none"), 8000);
  }

  private async addFileNode(name: string, data: ArrayBuffer | string, at?: { x: number; y: number }) {
    try {
      const f = await saveAttachment(this.plugin.app, name, data, this.ctx.sourcePath);
      this.addNode(`![[${this.plugin.app.metadataCache.fileToLinktext(f, this.ctx.sourcePath, true)}]]`, at);
    } catch (e) { new Notice("Couldn't save the attachment: " + errMsg(e)); }
  }

  /** Files dropped on the map: images and structure files are copied into the vault and embedded. */
  private async dropInto(files: File[], at: { x: number; y: number }) {
    let k = 0;
    for (const f of files) {
      const ext = (f.name.split(".").pop() ?? "").toLowerCase();
      if (!IMG_EXT.test(ext) && !CHEM_EXT.test(ext)) { new Notice(`Skipped ${f.name} (not an image or structure file)`); continue; }
      await this.addFileNode(f.name, await f.arrayBuffer(), { x: at.x + k * 30, y: at.y + k * 30 });
      k++;
    }
  }

  // ------------------------------------------------------------------ overlays

  private legend(vp: HTMLElement, dg: PlanGraph) {
    const items = legendItems([...dg.nodes.values()].map((n) => ({ st: n.kind === "group" ? undefined : this.statusOf(n) })), dg.edges);
    if (!items.edges.length && !items.status.length) return;
    const lg = vp.createDiv({ cls: "ce-sp-legend" });
    lg.addEventListener("pointerdown", (e) => e.stopPropagation());
    for (const k of items.edges) {
      const it = lg.createDiv({ cls: "ce-sp-lg-item" });
      const s = this.containerEl.ownerDocument.createElementNS(SVGNS, "svg");
      s.setAttribute("width", "34"); s.setAttribute("height", "14"); s.setAttribute("class", "ce-sp-lg-svg");
      const geo = edgeGeometry({ x: 1, y: 0, w: 0, h: 14 }, { x: 34, y: 0, w: 0, h: 14 }, false, "straight");
      setSvgChildren(s, edgeParts(k, geo).map((p) => `<path d="${p.d}" class="ce-sp-edge is-${p.role}"${p.marker ? ` marker-end="url(#ce-sp-${p.marker}-${this.uid})"` : ""} fill="none" stroke="${p.role === "failed" || p.role === "cross" ? "#e03131" : "currentColor"}"/>`).join(""));
      it.appendChild(s);
      it.createSpan({ text: EDGE_KIND_LABEL[k] });
    }
    if (items.back) { const it = lg.createDiv({ cls: "ce-sp-lg-item" }); it.createSpan({ cls: "ce-sp-lg-loop", text: "↺" }); it.createSpan({ text: "Loop / repeat" }); }
    if (items.status.length && items.edges.length) lg.createDiv({ cls: "ce-sp-lg-sep" });
    for (const s of items.status) { const it = lg.createDiv({ cls: "ce-sp-lg-item" }); it.createSpan({ cls: "ce-sp-lg-dot ce-sp-s-" + s }); it.createSpan({ text: STATUS_LABEL[s] }); }
  }

  private minimap(vp: HTMLElement, pz: PanZoom, xy: Map<string, Box>, frames: Map<string, ExportGroup>, ext: () => { W: number; H: number }, dg: PlanGraph) {
    const mm = vp.createDiv({ cls: "ce-sp-mini" });
    const { W, H } = ext();
    const MW = 168, k = Math.min(MW / W, 110 / H), mh = H * k;
    mm.setCssStyles({ width: W * k + "px", height: mh + "px" });
    for (const f of frames.values()) { const r = mm.createDiv({ cls: "ce-sp-mini-g" }); r.setCssStyles({ left: f.x * k + "px", top: f.y * k + "px", width: f.w * k + "px", height: f.h * k + "px" }); }
    for (const [id, b] of xy) {
      const n = dg.nodes.get(id); const s = n && n.kind !== "group" ? this.statusOf(n) : undefined;
      const r = mm.createDiv({ cls: "ce-sp-mini-n" + (s ? " ce-sp-s-" + s : "") });
      r.setCssStyles({ left: b.x * k + "px", top: b.y * k + "px", width: Math.max(2, b.w * k) + "px", height: Math.max(2, b.h * k) + "px" });
    }
    const win = mm.createDiv({ cls: "ce-sp-mini-vp" });
    const upd = () => {
      const vw = vp.clientWidth, vh = vp.clientHeight;
      win.setCssStyles({ left: (-pz.x / pz.k) * k + "px", top: (-pz.y / pz.k) * k + "px", width: (vw / pz.k) * k + "px", height: (vh / pz.k) * k + "px" });
    };
    const prev = pz.onApply;
    pz.onApply = () => { prev(); upd(); };
    const goto = (e: PointerEvent) => {
      const r = mm.getBoundingClientRect();
      const sx = (e.clientX - r.left) / k, sy = (e.clientY - r.top) / k;
      pz.x = vp.clientWidth / 2 - sx * pz.k; pz.y = vp.clientHeight / 2 - sy * pz.k; pz.apply(); pz.onZoom();
    };
    mm.addEventListener("pointerdown", (e) => {
      e.stopPropagation(); e.preventDefault(); goto(e);
      try { mm.setPointerCapture(e.pointerId); } catch { /* */ }
      const mv = (ev: PointerEvent) => goto(ev);
      const up = () => { mm.removeEventListener("pointermove", mv); mm.removeEventListener("pointerup", up); };
      mm.addEventListener("pointermove", mv); mm.addEventListener("pointerup", up);
    });
    window.requestAnimationFrame(upd);
  }

  // ------------------------------------------------------------------ view options popover

  private viewPop: HTMLElement | null = null;
  private viewPopCleanup: (() => void) | null = null;
  private closeViewPop(keepFlag = false) { this.viewPopCleanup?.(); this.viewPopCleanup = null; this.viewPop?.remove(); this.viewPop = null; if (!keepFlag) this.state().viewOpen = false; }

  private toggleViewPop(btn: HTMLElement, view: ViewOpts, g: PlanGraph, reopen = false) {
    if (this.viewPop && !reopen) { this.closeViewPop(); return; }
    this.closeViewPop(true);
    const st = this.state();
    st.viewOpen = true;
    const doc = btn.ownerDocument, win = doc.defaultView ?? window;
    const p = doc.body.createDiv({ cls: "ce-sp-panel ce-sp-viewpop" });
    this.viewPop = p;
    const place = () => {
      const r = btn.getBoundingClientRect(), pw = p.offsetWidth || 300;
      p.setCssStyles({ left: Math.max(8, Math.min(r.right - pw, win.innerWidth - pw - 8)) + "px", top: Math.min(r.bottom + 6, win.innerHeight - (p.offsetHeight || 400) - 8) + "px" });
    };
    const outside = (e: PointerEvent) => { if (!p.contains(e.target as Node) && !btn.contains(e.target as Node)) this.closeViewPop(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") this.closeViewPop(); };
    win.setTimeout(() => { doc.addEventListener("pointerdown", outside, true); doc.addEventListener("keydown", key, true); }, 0);
    this.viewPopCleanup = () => { doc.removeEventListener("pointerdown", outside, true); doc.removeEventListener("keydown", key, true); };
    const set = (patch: Partial<ViewOpts>) => { Object.assign(st.vo, patch); st.view = null; void this.render(); };
    const seg = <T extends string>(label: string, cur: T, items: Array<[T, string, string]>, onPick: (v: T) => void) => {
      const r = p.createDiv({ cls: "ce-sp-vrow" });
      r.createSpan({ cls: "ce-sp-plab", text: label });
      const s = r.createDiv({ cls: "ce-sp-seg" });
      for (const [v, icon, tip] of items) {
        const b = s.createEl("button", { cls: v === cur ? "is-on" : "" });
        if (icon.length > 2) setIcon(b, icon); else b.setText(icon);
        if (tip) { b.createSpan({ text: tip }); }
        b.onclick = () => onPick(v);
      }
    };
    const toggle = (label: string, val: boolean, onFlip: () => void) => {
      const r = p.createDiv({ cls: "ce-sp-vrow is-toggle" });
      r.createSpan({ cls: "ce-sp-plab", text: label });
      const tg = r.createDiv({ cls: "checkbox-container" + (val ? " is-enabled" : "") });
      tg.onclick = onFlip;
    };
    p.createDiv({ cls: "ce-sp-vtitle", text: "View" });
    seg<FlowDir>("Direction", view.layout, [["LR", "arrow-right", "Left → right"], ["TB", "arrow-down", "Top ↓ down"]], (v) => set({ layout: v }));
    // arrange by: flow + attributes present on nodes
    const attrKeys = new Set<string>();
    for (const n of g.nodes.values()) for (const k of Object.keys(n.attrs)) if (!["note", "tag", "color", "status", "prio", "shape", "w", "caption"].includes(k)) attrKeys.add(k);
    const hasPrio = [...g.nodes.values()].some((n) => n.attrs.prio);
    const hasStatus = [...g.nodes.values()].some((n) => this.statusOf(n));
    const arr: Array<[string, string, string]> = [["", "git-commit-horizontal", "Flow"]];
    if (hasPrio) arr.push(["prio", "flag", "Priority"]);
    if (hasStatus) arr.push(["status", "circle-dot", "Status"]);
    if (g.groups.size) arr.push(["group", "box-select", "Group"]);
    for (const k of attrKeys) arr.push([k, "columns-3", k[0].toUpperCase() + k.slice(1)]);
    if (arr.length > 1) seg("Columns", view.rank, arr, (v) => set({ rank: v }));
    seg<EdgeStyle>("Arrows", view.edges, [["curved", "spline", "Curved"], ["elbow", "corner-down-right", "Elbow"], ["straight", "move-right", "Straight"]], (v) => set({ edges: v }));
    {
      const r = p.createDiv({ cls: "ce-sp-vrow" });
      r.createSpan({ cls: "ce-sp-plab", text: "Skin" });
      const box = r.createDiv({ cls: "ce-sp-skins" });
      for (const [k, label] of SKINS) {
        const b = box.createEl("button", { cls: "ce-sp-skinbtn ce-sp-skin-" + k + (view.skin === k ? " is-on" : "") });
        const sw = b.createDiv({ cls: "ce-sp-swatch" }); sw.createDiv({ cls: "ce-sp-swatch-card" }); sw.createDiv({ cls: "ce-sp-swatch-line" });
        b.createSpan({ text: label });
        b.onclick = () => set({ skin: k });
      }
    }
    seg<FormulaMode>("Formulas", view.formula, [["auto", "sparkles", "Smart"], ["on", "subscript", "ChemDraw"], ["off", "type", "Off"]], (v) => set({ formula: v }));
    seg<"comfortable" | "compact">("Density", view.density, [["comfortable", "rows-3", "Roomy"], ["compact", "rows-4", "Compact"]], (v) => set({ density: v }));
    toggle("Structures", view.structures, () => set({ structures: !view.structures }));
    toggle("Notes on the map", view.notes === "show", () => set({ notes: view.notes === "show" ? "badge" : "show" }));
    toggle("Legend", view.legend, () => set({ legend: !view.legend }));
    toggle("Minimap", view.minimap, () => set({ minimap: !view.minimap }));
    const hasGroupNodes = [...g.groups.keys()].filter((id) => [...g.nodes.values()].some((n) => n.group === id));
    if (hasGroupNodes.length && !st.edit) {
      const r = p.createDiv({ cls: "ce-sp-vrow" });
      r.createSpan({ cls: "ce-sp-plab", text: "Groups" });
      const s = r.createDiv({ cls: "ce-sp-seg" });
      const b1 = s.createEl("button"); setIcon(b1, "chevrons-down-up"); b1.createSpan({ text: "Collapse all" }); b1.onclick = () => { hasGroupNodes.forEach((id) => st.collapsed!.add(id)); void this.render(); };
      const b2 = s.createEl("button"); setIcon(b2, "chevrons-up-down"); b2.createSpan({ text: "Expand all" }); b2.onclick = () => { st.collapsed!.clear(); void this.render(); };
    }
    // filter chips
    p.createDiv({ cls: "ce-sp-vtitle", text: "Filter" });
    const chipRow = (label: string, key: string, values: Array<[string, string, string]>) => {
      if (!values.length) return;
      const r = p.createDiv({ cls: "ce-sp-vrow" });
      r.createSpan({ cls: "ce-sp-plab", text: label });
      const box = r.createDiv({ cls: "ce-sp-fchips" });
      const cur = clauseValues(view.filter, key);
      for (const [v, text, cls] of values) {
        const c = box.createEl("button", { cls: "ce-sp-fchip " + cls + (cur.includes(v.toLowerCase()) ? " is-on" : "") , text });
        c.onclick = () => { const nv = cur.includes(v.toLowerCase()) ? cur.filter((x) => x !== v.toLowerCase()) : [...cur, v.toLowerCase()]; set({ filter: setClause(view.filter, key, nv) }); };
      }
    };
    const stUsed = STATUS_ORDER.filter((s) => [...g.nodes.values()].some((n) => this.statusOf(n) === s));
    chipRow("Status", "status", stUsed.map((s) => [s, STATUS_LABEL[s], "ce-sp-s-" + s]));
    const prios = [...new Set([...g.nodes.values()].map((n) => n.attrs.prio).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    chipRow("Priority", "prio", prios.map((x, i) => [x, x, "ce-sp-pr-" + Math.min(4, i)]));
    const groups = [...g.groups.values()].filter((x) => hasGroupNodes.includes(x.id));
    chipRow("Group", "group", groups.map((x) => [x.id, plainOf(this.rr(x.title, false)), ""]));
    const tags = [...new Set([...g.nodes.values()].flatMap((n) => (n.attrs.tag ?? "").split(/[,\s]+/).filter(Boolean)))];
    chipRow("Tags", "tag", tags.map((x) => [x, "#" + x, ""]));
    const fr = p.createDiv({ cls: "ce-sp-vrow" });
    fr.createSpan({ cls: "ce-sp-plab", text: "Expression" });
    const fi = fr.createEl("input", { type: "text", value: view.filter, attr: { placeholder: "prio=A,B; status!=failed" } });
    fi.onchange = () => set({ filter: fi.value.trim() });
    const foot = p.createDiv({ cls: "ce-sp-pbar" });
    const fb = (icon: string, label: string, run: () => void, cls = "") => { const b = foot.createEl("button", { cls: "ce-sp-tool " + cls }); setIcon(b.createSpan(), icon); b.createSpan({ text: label }); b.onclick = run; };
    fb("rotate-ccw", "Reset", () => { st.vo = {}; st.collapsed = null; st.focus = null; st.view = null; void this.render(); });
    fb("save", "Save as default", () => {
      const o = this.opts;
      const defaults = viewFrom({}, {}, this.plugin.settings.plan ?? {});
      for (const k of VIEW_KEYS) {
        const v = view[k];
        const txt = typeof v === "boolean" ? (v ? "on" : "off") : String(v);
        if (v === defaults[k] || (k === "rank" && !v) || (k === "filter" && !v)) delete o[k]; else o[k] = k === "layout" ? (v === "TB" ? "TB" : "LR") : txt;
      }
      delete o.columns; delete o.direction;
      for (const gr of this.g.groups.values()) gr.collapsed = st.collapsed?.has(gr.id) || undefined;
      st.vo = {};
      this.closeViewPop();
      void this.save().then(() => new Notice("View saved in the block"));
    }, "mod-cta");
    win.requestAnimationFrame(place);
  }

  // ------------------------------------------------------------------ export

  private exportMenu(ev: MouseEvent, nodes: () => Promise<ExportNode[]>, edges: () => ExportEdge[], extras: () => PlanExtras) {
    const title = extras().title ?? "Synthesis plan";
    const name = plainOf(this.rr(title, false)).replace(/[\\/:*?"<>|^{}_]/g, "").trim().replace(/\s+/g, "_") || "Synthesis_plan";
    const svg = async () => planToSvg(await nodes(), edges(), extras());
    const m = new Menu();
    m.addItem((i) => i.setTitle("Save as ChemDraw file (.cdxml)").setIcon("file-output").onClick(async () => { await this.plugin.saveExport(`${name}.cdxml`, planToCdxml(await nodes(), edges(), extras())); }));
    m.addItem((i) => i.setTitle("Save as SVG").setIcon("image").onClick(async () => { await this.plugin.saveExport(`${name}.svg`, await svg()); }));
    m.addItem((i) => i.setTitle("Save as PNG").setIcon("image").onClick(async () => { const b = await svgToPngBlob(await svg(), Math.min(this.plugin.settings.pngScale ?? 3, 4)); await this.plugin.saveExport(`${name}.png`, b); }));
    m.addItem((i) => i.setTitle("Copy as PNG").setIcon("copy").onClick(async () => {
      try { const b = await svgToPngBlob(await svg(), 2); await navigator.clipboard.write([new ClipboardItem({ "image/png": b })]); new Notice("Plan copied as image"); }
      catch { new Notice("Clipboard images are not supported here — use Save as PNG."); }
    }));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Copy all steps as reaction SMILES").setIcon("flask-conical").onClick(() => {
      const rx = this.allReactions();
      if (!rx.length) { new Notice("No step has structures on both sides"); return; }
      void navigator.clipboard.writeText(rx.join("\n")).then(() => new Notice(`${rx.length} reaction SMILES copied`));
    }));
    m.addItem((i) => i.setTitle("Copy structures (name ⇥ SMILES)").setIcon("list").onClick(() => {
      void nodes().then((ns) => { const rows = ns.filter((n) => n.smiles).map((n) => `${n.code ?? n.caption ?? ""}\t${n.smiles ?? ""}`);
      void navigator.clipboard.writeText(rows.join("\n")).then(() => new Notice(`${rows.length} structures copied`)); });
    }));
    m.showAtMouseEvent(ev);
  }

  // ------------------------------------------------------------------ reaction SMILES

  /** Every step that has structures on both ends (one reaction per target, inputs merged). */
  private allReactions(): string[] {
    const g = this.g, out: string[] = [], seen = new Set<string>();
    for (const n of g.nodes.values()) {
      const r = stepReactionSmiles(g, n.id, this.smilesOf);
      if (r && !seen.has(r)) { seen.add(r); out.push(r); }
    }
    return out;
  }

  private edgeReaction(e: PlanEdge): string | null {
    const a = this.smilesOf(this.g.nodes.get(e.from)!), b = this.smilesOf(this.g.nodes.get(e.to)!);
    if (!a || !b) return null;
    if (e.kind === "equil") return `${a}>${(e.reagents ?? []).join(".")}>${b}`;
    if (e.kind === "retro") return `${b}>${(e.reagents ?? []).join(".")}>${a}`;
    return `${a}>${(e.reagents ?? []).join(".")}>${b}`;
  }

  private copyText(text: string, what: string) { void navigator.clipboard.writeText(text).then(() => new Notice(what + " copied")); }

  private reactionItems(m: Menu, n: PlanNode) {
    const g = this.g;
    const step = stepReactionSmiles(g, n.id, this.smilesOf);
    if (step) m.addItem((i) => i.setTitle("Copy step as reaction SMILES").setIcon("flask-conical").onClick(() => this.copyText(step, "Reaction SMILES")));
    const route = routeReactionSmiles(g, n.id, this.smilesOf, this.nameOf);
    if (route.length > 1) {
      m.addItem((i) => i.setTitle(`Copy route to here (${route.length} steps, one per line)`).setIcon("route").onClick(() => this.copyText(route.map((r) => r.rxn).join("\n"), `${route.length} reaction SMILES`)));
      m.addItem((i) => i.setTitle("Copy route as table (name ⇥ conditions ⇥ reaction SMILES)").setIcon("table").onClick(() => this.copyText(route.map((r, k) => `${k + 1}. ${r.name}\t${r.label ? plainOf(this.rr(r.label)) : ""}\t${r.rxn}`).join("\n"), "Route table")));
      // a linear chain can also be written as one line A>>B>>C
      const chain = route.every((r, k) => k === 0 || splitRoles(r.rxn)[0] === splitRoles(route[k - 1].rxn)[2]);
      if (chain) m.addItem((i) => i.setTitle("Copy route as one chain (A>>B>>C)").setIcon("arrow-right-left").onClick(() => this.copyText([splitRoles(route[0].rxn)[0], ...route.map((r) => splitRoles(r.rxn)[2])].join(">>"), "Chain")));
    }
  }

  private edgeMenu(ev: MouseEvent, e: PlanEdge) {
    const m = new Menu();
    const ge = e.src !== undefined ? this.g.edges[e.src] : e;
    const r = ge ? this.edgeReaction(ge) : null;
    if (r) m.addItem((i) => i.setTitle("Copy step as reaction SMILES").setIcon("flask-conical").onClick(() => this.copyText(r, "Reaction SMILES")));
    if (e.label) m.addItem((i) => i.setTitle("Copy conditions").setIcon("copy").onClick(() => this.copyText(plainOf(this.rr(e.label!)), "Conditions")));
    for (const s of e.reagents ?? []) m.addItem((i) => i.setTitle(`Copy reagent ${s.length > 24 ? s.slice(0, 23) + "…" : s}`).setIcon("hexagon").onClick(() => this.copyText(s, "SMILES")));
    m.addItem((i) => i.setTitle("Edit arrow…").setIcon("pencil").onClick(() => { const st = this.state(); st.edit = true; st.sel = "e" + (e.src ?? 0); void this.render(); }));
    m.showAtMouseEvent(ev);
  }

  // ------------------------------------------------------------------ quick ELN panel

  private panel: HTMLElement | null = null;
  private panelCleanup: (() => void) | null = null;
  private closePanel() { this.panelCleanup?.(); this.panelCleanup = null; this.panel?.remove(); this.panel = null; }
  onunload() { this.closePanel(); this.closeViewPop(true); this.ro?.disconnect(); }

  private quickPanel(root: HTMLElement, card: HTMLElement, n: PlanNode, inf: NodeInfo) {
    this.closePanel();
    const file = inf.file!;
    // floating panel on the page (not clipped by the map frame); closes on outside click / Esc / scroll
    const doc = root.ownerDocument, win = doc.defaultView ?? window;
    const p = doc.body.createDiv({ cls: "ce-sp-panel" });
    this.panel = p;
    const place = () => {
      const cr = card.getBoundingClientRect(), pw = 316, ph = p.offsetHeight || 380;
      let left = cr.right + 10;
      if (left + pw > win.innerWidth - 8) left = cr.left - pw - 10;
      left = Math.max(8, Math.min(left, win.innerWidth - pw - 8));
      const top = Math.max(8, Math.min(cr.top, win.innerHeight - ph - 8));
      p.setCssStyles({ left: left + "px", top: top + "px" });
    };
    const outside = (e: PointerEvent) => { if (!p.contains(e.target as Node) && !card.contains(e.target as Node)) this.closePanel(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") this.closePanel(); };
    const scroll = (e: Event) => { if (!p.contains(e.target as Node)) this.closePanel(); };
    win.setTimeout(() => { doc.addEventListener("pointerdown", outside, true); doc.addEventListener("keydown", key, true); doc.addEventListener("scroll", scroll, true); }, 0);
    this.panelCleanup = () => { doc.removeEventListener("pointerdown", outside, true); doc.removeEventListener("keydown", key, true); doc.removeEventListener("scroll", scroll, true); };
    win.requestAnimationFrame(place);
    const head = p.createDiv({ cls: "ce-sp-ph" });
    const code = head.createEl("a", { cls: "ce-sp-pcode", text: inf.code ?? file.basename, attr: { href: "#" } });
    code.onclick = (e) => { e.preventDefault(); void this.plugin.app.workspace.getLeaf(e.ctrlKey || e.metaKey ? "tab" : false).openFile(file); };
    const x = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Close" } }); setIcon(x, "x"); x.onclick = () => this.closePanel();
    if (!inf.data) {
      p.createDiv({ cls: "ce-sp-muted", text: "This note has no ```eln block — open it to add one." });
      this.panelButtons(p, n, inf, null);
      return;
    }
    const d: ElnData = JSON.parse(JSON.stringify(inf.data)) as ElnData;
    const row = (label: string) => { const r = p.createDiv({ cls: "ce-sp-prow" }); r.createSpan({ cls: "ce-sp-plab", text: label }); return r; };
    const st = row("Status").createEl("select", { cls: "dropdown" });
    for (const v of STATUSES) st.createEl("option", { value: v, text: v });
    st.value = d.status ?? "Planned";
    st.onchange = () => { d.status = st.value; };
    const ti = row("Title").createEl("input", { type: "text", value: d.title ?? "", attr: { placeholder: "short description" } });
    ti.oninput = () => { d.title = ti.value; };
    const co = row("Conditions").createEl("input", { type: "text", value: str(d.conditions), attr: { placeholder: "e.g. NiBr2·glyme, dtbbpy, Mn, DMA, 60 °C" } });
    co.oninput = () => { d.conditions = co.value; };
    const prod = d.products?.[0];
    if (prod) {
      const box = p.createDiv({ cls: "ce-sp-pprod" });
      if (prod.smiles) { const sv = box.createDiv({ cls: "ce-sp-pstruct" }); try { setSvg(sv, this.plugin.svgFor(stripCarbonHydrogens(parseAny(String(prod.smiles))), { maxHeight: 70, padding: 2 })); } catch { /* */ } }
      const info = box.createDiv({ cls: "ce-sp-pinfo" });
      info.createDiv({ cls: "ce-sp-pname", text: prod.name || "Product" });
      const theo = info.createDiv({ cls: "ce-sp-muted" });
      const mr = info.createDiv({ cls: "ce-sp-pmass" });
      mr.createSpan({ text: "Isolated" });
      const mi = mr.createEl("input", { type: "text", cls: "ce-sp-pnum", value: prod.mass_isolated !== undefined ? String(prod.mass_isolated) : "", attr: { placeholder: "mg", inputmode: "decimal" } });
      mr.createSpan({ text: "mg" });
      const yv = info.createDiv({ cls: "ce-sp-pyield" });
      const upd = () => {
        const c = calcEln(d).products[0];
        theo.setText(c?.theoryMass ? `theory ${fmtMass(c.theoryMass)} (${fmtMmol(c.theoryMmol)})` : "theory: add scale / limiting reagent");
        yv.setText(c?.yieldPct !== null && c?.yieldPct !== undefined && isFinite(c.yieldPct) ? `Yield ${c.yieldPct.toFixed(c.yieldPct < 10 ? 1 : 0)} %` : "Yield –");
        yv.toggleClass("is-high", (c?.yieldPct ?? 0) > 100);
      };
      mi.oninput = () => { const v = parseFloat(mi.value.replace(",", ".")); if (isFinite(v)) { prod.mass_isolated = v; delete prod.yield; delete prod.mmol_isolated; } else delete prod.mass_isolated; upd(); };
      upd();
    }
    const save = p.createEl("button", { cls: "mod-cta ce-sp-psave", text: "Save to note" });
    save.onclick = () => {
      void updateElnInFile(this.plugin.app, file, (x) => {
        if (d.status && d.status !== x.status) { x.status = d.status; if (d.status === "Running" && !x.started) x.started = new Date().toISOString().slice(0, 16).replace("T", " "); if (d.status === "Completed" && !x.finished) x.finished = new Date().toISOString().slice(0, 16).replace("T", " "); }
        if (d.title) x.title = d.title; else delete x.title;
        if (d.conditions) x.conditions = d.conditions; else delete x.conditions;
        const xp = x.products?.[0], dp = d.products?.[0];
        if (xp && dp) { if (dp.mass_isolated !== undefined) { xp.mass_isolated = dp.mass_isolated; delete xp.yield; delete xp.mmol_isolated; } else delete xp.mass_isolated; }
      }, this.plugin.settings.elnLockCompleted !== false).then((ok) => { new Notice(ok ? `${inf.code ?? file.basename} updated` : "Not changed: no ```eln block, or the experiment is locked"); if (ok) this.closePanel(); });
    };
    this.panelButtons(p, n, inf, d);
  }

  private panelButtons(p: HTMLElement, n: PlanNode, inf: NodeInfo, d: ElnData | null) {
    const file = inf.file!;
    const bar = p.createDiv({ cls: "ce-sp-pbar" });
    const b = (icon: string, label: string, run: () => void) => { const x = bar.createEl("button", { cls: "ce-sp-tool" }); setIcon(x.createSpan(), icon); x.createSpan({ text: label }); x.onclick = run; };
    b("file-text", "Open", () => { this.closePanel(); void this.plugin.app.workspace.getLeaf(false).openFile(file); });
    if (d) b("arrow-right-circle", "Next step", () => {
      const pr = calcEln(d).products.find((q) => q.src.smiles || q.src.name);
      if (!pr) { new Notice("Add a product to this experiment first"); return; }
      void this.plugin.createExperiment({
        project: d.project, previous: `[[${file.basename}]]`,
        reactants: [{ name: pr.src.name ?? "starting material", ...(pr.src.smiles ? { smiles: pr.src.smiles } : {}), eq: 1, is_limiting: true, ...(pr.isoMmol ? { mmol: +pr.isoMmol.toFixed(3) } : {}) }],
        products: [],
      }, file.parent?.path).then((f) => this.addLinked(n, f, "next"), (e) => new Notice("Couldn't create the experiment: " + errMsg(e)));
    });
    b("copy", "Duplicate", () => { void duplicateExperiment(this.plugin.app, file, this.plugin.settings.elnPrefix || "EXP").then((f) => this.addLinked(n, f, "repeat"), (e) => new Notice("Duplicate failed: " + errMsg(e))); });
    if (d?.products?.[0]?.smiles) b("activity", "NMR", () => { const smi = String(d.products![0].smiles); void navigator.clipboard.writeText(nmrBlock(smi)).then(() => new Notice("```chem-nmr block copied")); });
  }

  /** Put a newly created experiment on the map next to `n`. */
  private addLinked(n: PlanNode, f: TFile, mode: "next" | "repeat") {
    this.closePanel();
    const m = this.tokenNode(`[[${f.basename}]]`); if (!m) return;
    const g = this.g;
    m.order = g.nodes.size; g.nodes.set(m.id, m);
    if (mode === "next") g.edges.push({ from: n.id, to: m.id, kind: "normal" });
    else {
      const ins = g.edges.filter((e) => e.to === n.id), outs = g.edges.filter((e) => e.from === n.id);
      for (const e of ins) g.edges.push({ ...e, to: m.id, back: undefined });
      for (const e of outs) g.edges.push({ ...e, from: m.id, back: undefined });
      if (!ins.length && !outs.length) g.edges.push({ from: n.id, to: m.id, label: "repeat", kind: "dashed" });
    if (n.group) m.group = n.group;
    }
    const p0 = g.pos.get(n.id);
    if (p0) g.pos.set(m.id, mode === "next" ? { x: p0.x + NW + GAPX, y: p0.y } : { x: p0.x, y: p0.y + 170 });
    new Notice(`Created ${f.basename} — double-click its card to open`);
    void this.save();
  }

  // ------------------------------------------------------------------ editing model

  private g!: PlanGraph;
  private opts: Record<string, string> = {};

  /** UI state survives the re-render that follows every save (keyed by note + block position). */
  /** current block text (without options on the fence line) */
  source() { return this.src; }

  private blockLine(): number { return this.fs?.lineStart ?? this.ctx.getSectionInfo(this.containerEl)?.lineStart ?? 0; }

  private state(): EditState {
    const key = this.fs ? this.fs.key : this.ctx.sourcePath + "#" + this.blockLine();
    let s = EDIT_STATE.get(key);
    if (!s) {
      s = { edit: false, sel: null, view: null, vw: 600, vh: 400, vo: {}, collapsed: null, focus: null, viewOpen: false };
      // full screen starts from the in-note view (same options, same edit mode)
      const base = this.fs ? EDIT_STATE.get(this.ctx.sourcePath + "#" + this.fs.lineStart) : undefined;
      if (base) { s.vo = { ...base.vo }; s.collapsed = base.collapsed ? new Set(base.collapsed) : null; s.edit = this.fs?.edit ?? base.edit; }
      else if (this.fs?.edit) s.edit = true;
      EDIT_STATE.set(key, s);
    }
    return s;
  }

  private async save() {
    const text = serializePlan(this.g, this.opts, ["path", "folder", "project", "title", "height", "direction", "columns", ...VIEW_KEYS]);
    let ok: boolean;
    if (this.fs) {
      // find the block again by its index (lines above it may have changed since the tab was opened)
      const f = this.plugin.app.vault.getAbstractFileByPath(this.ctx.sourcePath);
      const b = f instanceof TFile ? planBlocks(await this.plugin.app.vault.read(f))[this.fs.index] : undefined;
      if (b) this.fs.lineStart = b.lineStart;
      this.src = text; // set first: the tab ignores the change notice for its own save
      ok = !!b && await writeBlockBodyAt(this.plugin.app, this.ctx.sourcePath, this.fs.lineStart, text);
    } else ok = await writeBlockBody(this.plugin.app, this.containerEl, this.ctx, text);
    if (!ok) { new Notice("Couldn't locate this block in the note — switch to reading view or source mode and try again."); return; }
    this.src = text;
    void this.render();
  }

  private tokenNode(raw: string): PlanNode | null {
    const g = parsePlan([raw], okSmiles);
    return [...g.nodes.values()][0] ?? null;
  }

  private addNode(raw: string, at?: { x: number; y: number }, from?: string) {
    const n = this.tokenNode(raw.trim());
    if (!n) return;
    const g = this.g;
    if (!g.nodes.has(n.id)) { n.order = g.nodes.size; g.nodes.set(n.id, n); }
    // placing a node by hand turns the map into a free board: pin everything where it is now, so nothing jumps
    if (at && !g.pos.size && this.lastXY) for (const [k, r] of this.lastXY) if (g.nodes.has(k)) g.pos.set(k, { x: Math.round(r.x), y: Math.round(r.y) });
    if (at) g.pos.set(n.id, at);
    else if (g.pos.size) { const st = this.state(); const v = st.view ?? { x: 0, y: 0, k: 1 }; g.pos.set(n.id, { x: Math.max(0, Math.round((st.vw / 2 - 86 - v.x) / v.k)), y: Math.max(0, Math.round((st.vh / 2 - 30 - v.y) / v.k)) }); }
    if (from && from !== n.id && !g.edges.some((e) => e.from === from && e.to === n.id)) g.edges.push({ from, to: n.id, kind: "normal" });
    const fromGroup = from ? g.nodes.get(from)?.group : undefined;
    if (fromGroup && !g.nodes.get(n.id)!.group) g.nodes.get(n.id)!.group = fromGroup;
    this.state().sel = "n" + n.id;
    void this.save();
  }

  private connect(a: string, b: string) {
    if (this.g.edges.some((e) => e.from === a && e.to === b)) { new Notice("Already connected"); return; }
    this.g.edges.push({ from: a, to: b, kind: "normal" });
    this.state().sel = "e" + (this.g.edges.length - 1);
    void this.save();
  }

  private rename(n: PlanNode) {
    this.prompt("Rename node", "Text, [[note]] or SMILES", nodeToken(n).replace(/^"|"$/g, ""), (v) => {
      const m = this.tokenNode(v.trim());
      if (!m || m.id === n.id) { if (m && (m.alias !== n.alias || Object.keys(m.attrs).length)) { n.alias = m.alias; Object.assign(n.attrs, m.attrs); void this.save(); } return; }
      const g = this.g;
      const merged = g.nodes.has(m.id);
      if (!merged) { m.order = n.order; m.attrs = { ...n.attrs, ...m.attrs }; m.group = n.group; g.nodes.set(m.id, m); }
      for (const e of g.edges) { if (e.from === n.id) e.from = m.id; if (e.to === n.id) e.to = m.id; }
      g.edges = g.edges.filter((e, i, arr) => e.from !== e.to && arr.findIndex((x) => x.from === e.from && x.to === e.to) === i);
      const p = g.pos.get(n.id); g.pos.delete(n.id); if (p && !g.pos.has(m.id)) g.pos.set(m.id, p);
      g.nodes.delete(n.id);
      this.state().sel = "n" + m.id;
      void this.save();
    });
  }

  private deleteSel() {
    const st = this.state(), g = this.g;
    if (st.multi?.size) {
      for (const id of st.multi) { g.nodes.delete(id); g.pos.delete(id); }
      g.edges = g.edges.filter((e) => g.nodes.has(e.from) && g.nodes.has(e.to));
      st.multi.clear(); st.sel = null;
      void this.save();
      return;
    }
    if (!st.sel) return;
    if (st.sel.startsWith("e")) g.edges.splice(+st.sel.slice(1), 1);
    else { const id = st.sel.slice(1); g.nodes.delete(id); g.pos.delete(id); g.edges = g.edges.filter((e) => e.from !== id && e.to !== id); }
    st.sel = null;
    void this.save();
  }

  /** Context actions for the current selection (also usable on touch screens). */
  private drawActions(el: HTMLElement) {
    el.empty();
    const st = this.state(), g = this.g;
    const b = (icon: string, label: string, run: (ev: MouseEvent) => void, cls = "") => { const x = el.createEl("button", { cls: "clickable-icon ce-sp-cbtn " + cls, attr: { "aria-label": label } }); setIcon(x, icon); x.onclick = run; return x; };
    el.toggleClass("is-empty", !st.sel && !st.multi?.size);
    if (!st.sel && !st.multi?.size) return;
    const sep = () => el.createDiv({ cls: "ce-sp-ctxsep" });
    if (st.multi && st.multi.size > 1) {
      el.createSpan({ cls: "ce-sp-ctxcount", text: `${st.multi.size}` });
      b("palette", "Style", (ev) => this.styleMenu(ev));
      b("circle-dot", "Status", (ev) => { const m = new Menu(); const ns = this.targets(); for (const s of STATUS_ORDER) m.addItem((i) => i.setTitle(STATUS_LABEL[s]).onClick(() => { for (const n of ns) n.attrs.status = s; void this.save(); })); m.addItem((i) => i.setTitle("Clear status").setIcon("eraser").onClick(() => { for (const n of ns) delete n.attrs.status; void this.save(); })); m.showAtMouseEvent(ev); });
      b("box-select", "Group", (ev) => { const m = new Menu(); const ns = this.targets(); for (const gr of g.groups.values()) m.addItem((i) => i.setTitle(plainOf(this.rr(gr.title, false))).onClick(() => { for (const n of ns) n.group = gr.id; void this.save(); })); m.addItem((i) => i.setTitle("New group…").setIcon("plus").onClick(() => this.newGroup(ns[0], ns))); m.addItem((i) => i.setTitle("Remove from groups").setIcon("log-out").onClick(() => { for (const n of ns) n.group = undefined; void this.save(); })); m.showAtMouseEvent(ev); });
      b("align-start-vertical", "Align left", () => this.arrange("left"));
      b("align-start-horizontal", "Align top", () => this.arrange("top"));
      b("columns-3", "Row", () => this.arrange("row"));
      b("rows-3", "Column", () => this.arrange("column"));
      sep();
      b("copy", "Copy (Ctrl/⌘+C)", () => this.copySelection(false));
      b("copy-plus", "Duplicate (Ctrl/⌘+D)", () => this.duplicateSelection());
      b("trash-2", "Delete (Del)", () => this.deleteSel(), "mod-warning");
      return;
    }
    if (!st.sel) return;
    if (st.sel.startsWith("e")) {
      const e = g.edges[+st.sel.slice(1)]; if (!e) return;
      const kinds = el.createDiv({ cls: "ce-sp-seg ce-sp-kinds" });
      for (const k of ["normal", "dashed", "failed", "equil", "retro"] as EdgeKind[]) {
        const x = kinds.createEl("button", { cls: (e.kind ?? "normal") === k ? "is-on" : "", text: KIND_GLYPH[k] });
        setTooltip(x, EDGE_KIND_LABEL[k]);
        x.onclick = () => { e.kind = k; e.dashed = k === "dashed"; void this.save(); };
      }
      b("tag", e.label ? "Conditions" : "Add conditions", () => this.prompt("Arrow label (conditions, reagents…)", "e.g. NiBr2·glyme, dtbbpy, Mn, 60 °C — add @47% for a yield badge", e.label ?? "", (v) => { const p = parseEdgeLabel(v); e.label = p.label; if (p.yield) e.yield = p.yield; if (p.reagents) e.reagents = [...(e.reagents ?? []), ...p.reagents]; void this.save(); }));
      b("percent", e.yield ? "Yield " + e.yield : "Yield", () => this.prompt("Yield / result badge on the arrow", "e.g. 47%, >95:5 dr, trace — empty removes it", e.yield ?? "", (v) => { e.yield = v.trim().replace(/^@/, "") || undefined; void this.save(); }));
      b("hexagon", "Reagent structure", () => this.plugin.openEditor(null, (r) => { e.reagents = [...(e.reagents ?? []), r.smiles]; void this.save(); }, { title: "Reagent drawn over the arrow", saveLabel: "Add" }));
      if (e.reagents?.length) b("eraser", "Clear reagents", () => { delete e.reagents; void this.save(); });
      b("arrow-left-right", "Reverse", () => { [e.from, e.to] = [e.to, e.from]; void this.save(); });
      const rx = this.edgeReaction(e);
      if (rx) b("flask-conical", "Copy reaction SMILES", () => this.copyText(rx, "Reaction SMILES"));
      sep();
      b("trash-2", "Delete arrow (Del)", () => this.deleteSel(), "mod-warning");
      return;
    }
    const n = g.nodes.get(st.sel.slice(1)); if (!n) return;
    el.createSpan({ cls: "ce-sp-ctxname", text: this.nameOf(n).slice(0, 28) });
    b("pencil", "Edit text (Enter)", () => { const bx = this.lastXY?.get(n.id); if (bx) this.renameInline(n, bx); else this.rename(n); });
    b("palette", "Style", (ev) => this.styleMenu(ev));
    if (n.kind === "smiles") b("captions", n.alias ? "Caption" : "Add caption", () => this.prompt("Caption under the structure", "e.g. 3-phenylpropanol, <b>1a</b>, CH_2Cl_2", n.alias ?? "", (v) => { n.alias = v.trim() || undefined; void this.save(); }));
    if (n.kind === "smiles") b("hexagon", "Edit structure", () => this.plugin.openEditor(n.text, (r) => this.renameTo(n, r.smiles), { title: "Edit structure", saveLabel: "Update" }));
    if (n.kind === "text") b("hexagon", "Draw as structure", () => this.plugin.openEditor(null, (r) => this.renameTo(n, r.smiles), { title: n.text, saveLabel: "Use structure" }));
    if (n.kind !== "link") b("link", "Link to note", () => new NotePicker(this.plugin.app, this.folder || this.plugin.settings.elnFolder, (f) => this.renameTo(n, `[[${f.basename}]]`)).open());
    sep();
    const ss = normStatus(n.attrs.status);
    b("circle-dot", ss ? "Status: " + STATUS_LABEL[ss] : "Status", (ev) => this.statusMenu(ev, n), ss ? "is-on ce-sp-s-" + ss : "");
    b("flag", n.attrs.prio ? "Priority " + n.attrs.prio : "Priority", () => this.prompt("Priority", "e.g. A, B, P1, 1 — empty removes it", n.attrs.prio ?? "", (v) => { if (v.trim()) n.attrs.prio = v.trim(); else delete n.attrs.prio; void this.save(); }), n.attrs.prio ? "is-on" : "");
    b("message-square-text", n.attrs.note ? "Note ✓" : "Note", () => this.prompt("Note (shown as a tooltip / under the node)", "short reasoning, e.g. ‘try Mislow–Evans first’", n.attrs.note ?? "", (v) => { if (v.trim()) n.attrs.note = v.trim().replace(/"/g, "'"); else delete n.attrs.note; void this.save(); }), n.attrs.note ? "is-on" : "");
    b("box-select", n.group ? "Group: " + (g.groups.get(n.group)?.title ?? n.group) : "Group", (ev) => this.groupPicker(ev, n), n.group ? "is-on" : "");
    b("braces", "Attributes", () => this.prompt("All attributes", "status: done, prio: A, tag: scope, day: 3", Object.entries(n.attrs).map(([k, v]) => `${k}: ${/[,;]/.test(v) ? `"${v}"` : v}`).join(", "), (v) => { n.attrs = parseAttrs(v); void this.save(); }));
    if (g.pos.has(n.id)) b("pin-off", "Unpin (back to auto-layout)", () => { g.pos.delete(n.id); void this.save(); });
    sep();
    b("copy", "Copy (Ctrl/⌘+C)", () => this.copySelection(false));
    b("copy-plus", "Duplicate (Ctrl/⌘+D)", () => this.duplicateSelection());
    b("trash-2", "Delete (Del)", () => this.deleteSel(), "mod-warning");
  }

  /** Right-click menu while editing: everything from the selection bar, with words. */
  private editMenu(ev: MouseEvent, n: PlanNode) {
    const st = this.state();
    if (!st.multi?.has(n.id)) { st.multi?.clear(); st.sel = "n" + n.id; }
    const m = new Menu();
    const many = (st.multi?.size ?? 0) > 1;
    if (!many) m.addItem((i) => i.setTitle("Edit text").setIcon("pencil").onClick(() => { const bx = this.lastXY?.get(n.id); if (bx) this.renameInline(n, bx); else this.rename(n); }));
    m.addItem((i) => i.setTitle("Style…").setIcon("palette").onClick(() => this.styleMenu(ev)));
    m.addItem((i) => i.setTitle("Status…").setIcon("circle-dot").onClick(() => this.statusMenu(ev, n)));
    if (!many) m.addItem((i) => i.setTitle("Group…").setIcon("box-select").onClick(() => this.groupPicker(ev, n)));
    m.addSeparator();
    m.addItem((i) => i.setTitle("Copy").setIcon("copy").onClick(() => this.copySelection(false)));
    m.addItem((i) => i.setTitle("Cut").setIcon("scissors").onClick(() => this.copySelection(true)));
    m.addItem((i) => i.setTitle("Duplicate").setIcon("copy-plus").onClick(() => this.duplicateSelection()));
    const smi = this.smilesOf(n);
    if (smi && !many) m.addItem((i) => i.setTitle("Copy SMILES").setIcon("hexagon").onClick(() => this.copyText(smi, "SMILES")));
    if (!many) this.reactionItems(m, n);
    m.addSeparator();
    m.addItem((i) => i.setTitle("Delete").setIcon("trash-2").onClick(() => this.deleteSel()));
    m.showAtMouseEvent(ev);
  }

  private helpEl: HTMLElement | null = null;
  private toggleHelp(vp: HTMLElement) {
    if (this.helpEl?.isConnected) { this.helpEl.remove(); this.helpEl = null; return; }
    const h = vp.createDiv({ cls: "ce-sp-help" });
    h.addEventListener("pointerdown", (e) => e.stopPropagation());
    const rows: Array<[string, string]> = [
      ["Double-click / T", "new idea"], ["Tab", "connected idea"], ["Enter", "edit text"], ["S", "new structure"],
      ["Drag on empty space", "select"], ["Shift-click", "add to selection"], ["Ctrl/⌘ A · C · X · V · D", "select all · copy · cut · paste · duplicate"],
      ["Arrows (Shift)", "nudge"], ["Del", "delete"], ["Drag ●", "connect"], ["Space-drag · middle/right drag", "pan"],
      ["Wheel · Shift+wheel", "scroll"], ["Ctrl/⌘ + wheel, pinch", "zoom"], ["L", "auto-layout"], ["Esc", "clear selection"],
    ];
    for (const [k, v] of rows) { const r = h.createDiv({ cls: "ce-sp-helprow" }); r.createSpan({ cls: "ce-sp-kbd", text: k }); r.createSpan({ text: v }); }
    this.helpEl = h;
  }

  private statusMenu(ev: MouseEvent, n: PlanNode) {
    const m = new Menu();
    const cur = normStatus(n.attrs.status);
    for (const s of STATUS_ORDER) m.addItem((i) => i.setTitle(STATUS_LABEL[s]).setChecked(cur === s).onClick(() => { n.attrs.status = s; void this.save(); }));
    if (n.attrs.status) { m.addSeparator(); m.addItem((i) => i.setTitle(this.isLink(n) ? "Use the experiment's status" : "Clear status").setIcon("eraser").onClick(() => { delete n.attrs.status; void this.save(); })); }
    m.showAtMouseEvent(ev);
  }

  // ------------------------------------------------------------------ groups

  private groupPicker(ev: MouseEvent, n: PlanNode) {
    const m = new Menu(), g = this.g;
    for (const gr of [...g.groups.values()].sort((a, b) => a.order - b.order)) m.addItem((i) => i.setTitle(plainOf(this.rr(gr.title, false))).setChecked(n.group === gr.id).onClick(() => { n.group = gr.id; void this.save(); }));
    if (g.groups.size) m.addSeparator();
    m.addItem((i) => i.setTitle("New group…").setIcon("plus").onClick(() => this.newGroup(n)));
    if (n.group) m.addItem((i) => i.setTitle("Remove from group").setIcon("log-out").onClick(() => { n.group = undefined; void this.save(); }));
    m.showAtMouseEvent(ev);
  }

  /** Create a group (with the selected node, or `n`). Empty groups are not kept, so a member is required. */
  private newGroup(n?: PlanNode, all?: PlanNode[]) {
    const st = this.state(), g = this.g;
    const node = n ?? (st.sel?.startsWith("n") ? g.nodes.get(st.sel.slice(1)) : undefined);
    if (!node) { new Notice("Select a node first — it becomes the first member of the new group"); return; }
    this.prompt("New group", "Title, e.g. P1 · Substitution core", "", (v) => {
      const title = v.trim(); if (!title) return;
      const base = (/^(P\d+|[A-Z]\d*)\b/.exec(title)?.[1] ?? title.toLowerCase().replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").slice(0, 24)) || "g";
      let id = base, k = 2;
      while (g.groups.has(id)) id = `${base}-${k++}`;
      g.groups.set(id, { id, title, order: g.groups.size });
      node.group = id;
      for (const x of all ?? []) x.group = id;
      void this.save();
    });
  }

  private groupMenu(ev: MouseEvent, id: string) {
    const g = this.g, gr = g.groups.get(id); if (!gr) return;
    const st = this.state();
    const members = [...g.nodes.values()].filter((n) => n.group === id);
    const m = new Menu();
    if (!st.edit) {
      m.addItem((i) => i.setTitle(st.collapsed?.has(id) ? "Expand" : "Collapse").setIcon(st.collapsed?.has(id) ? "chevrons-up-down" : "chevrons-down-up").onClick(() => { if (st.collapsed!.has(id)) st.collapsed!.delete(id); else st.collapsed!.add(id); void this.render(); }));
      m.addItem((i) => i.setTitle("Show only this group").setIcon("filter").onClick(() => { st.vo.filter = "group=" + id; void this.render(); }));
      const rx = members.map((n) => stepReactionSmiles(g, n.id, this.smilesOf)).filter((x): x is string => !!x);
      if (rx.length) m.addItem((i) => i.setTitle(`Copy ${rx.length} step${rx.length > 1 ? "s" : ""} as reaction SMILES`).setIcon("flask-conical").onClick(() => this.copyText(rx.join("\n"), `${rx.length} reaction SMILES`)));
      m.addSeparator();
    }
    m.addItem((i) => i.setTitle("Rename group…").setIcon("pencil").onClick(() => this.prompt("Group title", "", gr.title, (v) => { if (v.trim()) { gr.title = v.trim(); void this.save(); } })));
    for (const c of ["blue", "purple", "teal", "orange", "pink", "green", "indigo", "yellow", "red", "gray"]) {
      m.addItem((i) => i.setTitle("Colour: " + c).setChecked(groupColor(gr.color, gr.order) === c).onClick(() => { gr.color = c; void this.save(); }));
    }
    m.addItem((i) => i.setTitle(gr.collapsed ? "Open by default" : "Collapsed by default").setIcon("eye-off").onClick(() => { gr.collapsed = !gr.collapsed || undefined; if (gr.collapsed) st.collapsed?.add(id); else st.collapsed?.delete(id); void this.save(); }));
    m.addItem((i) => i.setTitle("Ungroup (keep the nodes)").setIcon("ungroup").onClick(() => { for (const n of members) n.group = undefined; g.groups.delete(id); void this.save(); }));
    m.showAtMouseEvent(ev);
  }

  private renameTo(n: PlanNode, token: string) {
    const m = this.tokenNode(token); if (!m) return;
    const g = this.g;
    if (!g.nodes.has(m.id)) { m.order = n.order; m.attrs = { ...n.attrs }; m.group = n.group; g.nodes.set(m.id, m); }
    for (const e of g.edges) { if (e.from === n.id) e.from = m.id; if (e.to === n.id) e.to = m.id; }
    const p = g.pos.get(n.id); g.pos.delete(n.id); if (p) g.pos.set(m.id, p);
    if (m.id !== n.id) g.nodes.delete(n.id);
    this.state().sel = "n" + m.id;
    void this.save();
  }

  private prompt(title: string, ph: string, initial: string, ok: (v: string) => void) { new PromptModal(this.plugin.app, title, ph, initial, ok).open(); }

  private nodeMenu(e: MouseEvent, n: PlanNode, inf: NodeInfo | null) {
    const m = new Menu();
    const smi = this.smilesOf(n) ?? inf?.smiles;
    if (n.kind === "embed") {
      const ei = this.embeds.get(n.id);
      if (ei?.file) m.addItem((i) => i.setTitle("Open file").setIcon("file").onClick(() => { void this.plugin.app.workspace.getLeaf("tab").openFile(ei.file!); }));
      if (ei?.type === "chem" && ei.doc && ei.file && ei.file.extension.toLowerCase() !== "cdx") {
        const f = ei.file;
        m.addItem((i) => i.setTitle("Edit structure file").setIcon("pencil").onClick(() => this.plugin.openEditor(ei.doc!, async (r) => {
          const fmt = formatForExtension(f.extension);
          await this.plugin.app.vault.modify(f, serialize(r.doc, fmt === "auto" ? "chemedit" : fmt));
          void this.render();
        }, { title: f.name, saveLabel: "Save file" })));
      }
      if (ei?.doc) m.addItem((i) => i.setTitle("Copy as CDXML (paste into ChemDraw)").setIcon("copy").onClick(() => this.copyText(serialize(ei.doc!, "cdxml"), "CDXML")));
    }
    if (inf?.file) m.addItem((i) => i.setTitle("Open in new tab").setIcon("file-plus").onClick(() => { void this.plugin.app.workspace.getLeaf("tab").openFile(inf.file!); }));
    if (smi) {
      m.addItem((i) => i.setTitle("Copy SMILES").setIcon("copy").onClick(async () => { await navigator.clipboard.writeText(smi); new Notice("SMILES copied"); }));
      m.addItem((i) => i.setTitle("View in editor").setIcon("hexagon").onClick(() => this.plugin.openEditor(smi, async (r) => { await navigator.clipboard.writeText(r.smiles); new Notice("SMILES copied"); }, { title: n.alias ?? inf?.code ?? "Structure", saveLabel: "Copy SMILES" })));
      m.addItem((i) => i.setTitle("Copy NMR prediction block").setIcon("activity").onClick(async () => { await navigator.clipboard.writeText(nmrBlock(smi)); new Notice("```chem-nmr block copied — paste it into a note"); }));
      m.addItem((i) => i.setTitle("New experiment from this").setIcon("flask-conical").onClick(() => { void this.plugin.newExperiment(undefined, { reactants: [{ name: n.kind === "smiles" ? "" : inf?.title ?? "", smiles: smi }], products: [] }); }));
    }
    this.reactionItems(m, n);
    const st = this.state();
    m.addItem((i) => i.setTitle(st.focus === n.id ? "Leave focus mode" : "Focus on this route").setIcon("crosshair").onClick(() => { st.focus = st.focus === n.id ? null : n.id; st.edit = false; void this.render(); }));
    if (n.attrs.note) m.addItem((i) => i.setTitle("Note: " + (n.attrs.note.length > 40 ? n.attrs.note.slice(0, 39) + "…" : n.attrs.note)).setIcon("message-square-text").onClick(() => this.copyText(n.attrs.note, "Note")));
    m.addSeparator();
    if (n.kind === "text") m.addItem((i) => i.setTitle(`Create note “${n.text}”`).setIcon("file-plus").onClick(() => { void this.plugin.app.workspace.openLinkText((this.folder ? this.folder + "/" : "") + n.text, this.ctx.sourcePath, true); }));
    if (!this.state().edit) m.addItem((i) => i.setTitle("Edit map…").setIcon("pencil").onClick(() => { const st = this.state(); st.edit = true; st.sel = "n" + n.id; void this.render(); }));
    if (!smilesLike(n.text) && !inf) m.addItem((i) => i.setTitle("Copy label").setIcon("copy").onClick(() => { void navigator.clipboard.writeText(n.text); }));
    m.showAtMouseEvent(e);
  }
}

/** Where a full-screen copy of a block writes to (the note and the block's first line). */
interface FsTarget { key: string; lineStart: number; index: number; edit: boolean; close: () => void }

interface EditState {
  /** last rendered height (keeps the note from jumping while the block is rebuilt) */ lastH?: number;
  /** multi-selection (node ids) */ multi?: Set<string>;
  edit: boolean; sel: string | null; view: { x: number; y: number; k: number } | null; vw: number; vh: number;
  /** session view overrides (layout, filter, …) */ vo: Partial<ViewOpts>;
  collapsed: Set<string> | null; focus: string | null; viewOpen: boolean;
}
const EDIT_STATE = new Map<string, EditState>();

/** Pick a note (experiments folder first). */
class NotePicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private folder: string, private onPick: (f: TFile) => void) { super(app); this.setPlaceholder("Link an experiment / note…"); }
  getItems() {
    const all = this.app.vault.getMarkdownFiles();
    const f = this.folder ? all.filter((x) => x.path.startsWith(this.folder + "/")) : [];
    return [...f, ...all.filter((x) => !f.includes(x))];
  }
  getItemText(f: TFile) { return f.path; }
  onChooseItem(f: TFile) { this.onPick(f); }
}

export const SYNTH_PLAN_EXAMPLE = "```synthesis-plan\npath: ELN\ntitle: Route to <b>3a</b>\nOCCCc1ccccc1|3-phenylpropan-1-ol -[TsCl, Et3N, CH2Cl2]-> [[EXP-001]] -[NaI, acetone]-> [[EXP-002]]\n[[EXP-002]] -[NiBr2·glyme, dtbbpy, Mn, 60 °C]..> COc1ccc(CCCc2ccccc2)cc1|<b>3a</b> (target)\n```\n";

// ------------------------------------------------------------------ filter-expression helpers

/** Values of `key=a,b` in a filter expression (lower-case). */
function clauseValues(expr: string, key: string): string[] {
  const m = new RegExp(`(?:^|[;&])\\s*${key}\\s*=\\s*([^;&]*)`, "i").exec(expr);
  return m ? m[1].split(/[,|]/).map((v) => v.trim().toLowerCase()).filter(Boolean) : [];
}
/** Replace (or drop) the `key=…` clause. */
function setClause(expr: string, key: string, values: string[]): string {
  const parts = expr.split(/[;&]/).map((x) => x.trim()).filter((x) => x && !new RegExp(`^${key}\\s*!?=`, "i").test(x));
  if (values.length) parts.push(`${key}=${values.join(",")}`);
  return parts.join("; ");
}

/** A vault file as a data: URL (images inside exported SVG/PNG). */
async function dataUrl(app: App, f: TFile): Promise<string> {
  const b = new Uint8Array(await app.vault.readBinary(f));
  let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  const ext = f.extension.toLowerCase();
  const mime = ext === "svg" ? "image/svg+xml" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/" + ext;
  return `data:${mime};base64,${btoa(bin)}`;
}

// ------------------------------------------------------------------ the plan in its own tab

export const PLAN_VIEW = "chemedit-synthesis-plan";

/** Every ```synthesis-plan block in a note: first line, body (quote prefixes removed). */
export function planBlocks(text: string): Array<{ lineStart: number; body: string }> {
  const L = text.split(/\r?\n/), out: Array<{ lineStart: number; body: string }> = [];
  for (let i = 0; i < L.length; i++) {
    const m = /^(\s*(?:>\s*)*)(`{3,}|~{3,})\s*synthesis-plan\b/.exec(L[i]);
    if (!m) continue;
    const prefix = m[1], fence = m[2];
    let j = i + 1;
    while (j < L.length && !new RegExp(`^\\s*(?:>\\s*)*${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`).test(L[j])) j++;
    out.push({ lineStart: i, body: L.slice(i + 1, j).map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l.replace(/^\s*(?:>\s*)*/, ""))).join("\n") });
    i = j;
  }
  return out;
}

/** A synthesis plan opened in a workspace tab: full size, and edits never make the note jump. */
export class PlanView extends ItemView {
  private file = "";
  private index = 0;
  private edit = false;
  private child: SynthesisPlanBlock | null = null;
  private title = "Synthesis plan";
  constructor(leaf: WorkspaceLeaf, private plugin: ChemEditPlugin) { super(leaf); }
  getViewType() { return PLAN_VIEW; }
  getDisplayText() { return this.title; }
  getIcon() { return "git-fork"; }
  getState(): Record<string, unknown> { return { file: this.file, index: this.index, edit: this.edit }; }
  async setState(state: unknown, result: ViewStateResult) {
    const s = (state ?? {}) as { file?: string; index?: number; edit?: boolean };
    this.file = s.file ?? this.file; this.index = s.index ?? this.index; this.edit = s.edit ?? this.edit;
    await this.load_();
    await super.setState(state, result);
  }
  async onOpen() {
    this.contentEl.addClass("ce-sp-tab");
    this.contentEl.setCssStyles({ padding: "0", overflow: "hidden", display: "flex", flexDirection: "column" });
    this.registerEvent(this.app.vault.on("modify", (f) => {
      if (f.path !== this.file || !this.child) return;
      // re-read only when the note was changed elsewhere (our own saves are already shown)
      void this.app.vault.cachedRead(f as TFile).then((t) => { const b = planBlocks(t)[this.index]; if (b && b.body !== this.child?.source()) void this.load_(); });
    }));
  }
  async onClose() { this.dispose(); }

  private dispose() {
    if (!this.child) return;
    // carry the view (options, collapsed groups, edit mode) back to the block in the note
    const a = EDIT_STATE.get(this.key());
    const f = this.app.vault.getAbstractFileByPath(this.file);
    if (a && f instanceof TFile) void this.app.vault.cachedRead(f).then((t) => {
      const b = planBlocks(t)[this.index]; if (!b) return;
      const base = EDIT_STATE.get(this.file + "#" + b.lineStart);
      if (base) { base.vo = { ...a.vo }; base.collapsed = a.collapsed ? new Set(a.collapsed) : null; base.edit = a.edit; }
    });
    this.child.unload();
    this.child = null;
  }
  private key() { return this.file + "#tab#" + this.index; }

  private async load_() {
    const f = this.app.vault.getAbstractFileByPath(this.file);
    this.contentEl.empty();
    if (!(f instanceof TFile)) { this.contentEl.createDiv({ cls: "ce-sp-empty", text: "Note not found: " + this.file }); return; }
    const b = planBlocks(await this.app.vault.read(f))[this.index];
    if (!b) { this.contentEl.createDiv({ cls: "ce-sp-empty", text: "This synthesis plan is no longer in " + f.basename }); return; }
    this.title = (/^\s*title\s*:\s*(.+)$/m.exec(b.body)?.[1] ?? "Synthesis plan").replace(/<[^>]+>/g, "").trim() + " · " + f.basename;
    if (this.child) { this.child.unload(); this.child = null; }
    const host = this.contentEl.createDiv({ cls: "ce-sp-fs-host" });
    host.setCssStyles({ flex: "1 1 auto", minHeight: "0", display: "flex", flexDirection: "column", height: "100%" });
    const ctx: MarkdownPostProcessorContext = { docId: "", sourcePath: f.path, frontmatter: undefined, addChild: () => { /* not used */ }, getSectionInfo: () => null };
    const leaf = this.leaf;
    this.child = new SynthesisPlanBlock(this.plugin, host, b.body, ctx, { key: this.key(), lineStart: b.lineStart, index: this.index, edit: this.edit, close: () => leaf.detach() });
    this.child.load();
  }
}

/** What the user typed → a node token: [[note]], SMILES and quoted text stay as typed; anything with arrow syntax becomes a label. */
function typedToken(v: string): string {
  const t = v.trim();
  if (/^!?\[\[.*\]\]$/.test(t) || /^".*"$/.test(t) || /^smiles:/i.test(t)) return t;
  if (smilesLike(t) && okSmiles(t)) return t;
  return nodeToken({ kind: "text", text: t });
}
