// Basic ELN: ```eln reaction blocks (stoichiometry, scheme, yields), ```eln-list index, experiment notes.
import { App, setIcon, MarkdownPostProcessorContext, Menu, Modal, Notice, TFile, TFolder, Platform, normalizePath, parseYaml, stringifyYaml } from "obsidian";
import type ChemEditPlugin from "./main";
import { ChemDoc, buildGraph, components, newId } from "../chem/model";
import { parseAny, docToSmiles, reactionRoles } from "../chem/index";
import { ElnData, ElnCompound, Role, calculateEln, greenMetrics, costs, worstSolvent, fmtMass, fmtVol, fmtMmol, fmtEq, characterizationTemplate, CalcRow, ElnCalc } from "../chem/eln";
import { GUIDE_NOTE } from "../chem/solvents";

import { insertInSection, ElnCtx, StepModal, PhotoModal, ColumnModal, RecrystModal, AnalyticsModal, RisksModal, EquipmentModal, ElectroModal, ConclusionModal, insertIntoNote, nowHM, dateStamp, suggestHazards } from "./labbook";
import { TlcModal } from "./tlc";
import { attachToExperiment, askConfirm } from "./attachments";
import { formatCode } from "../attach/inbox";
import { RecordModal } from "./record";
import { ExplainModal } from "./explainview";
import { exportEln } from "./openexport";
import { FolderFiles } from "./folderfiles";
import { readClip } from "./clipboard";
import { CompoundPicker, PickedCompound } from "./lab";
import { reagentTypeahead, withNotice } from "./typeahead";
import { lockedNotice } from "./elnguard";
import { lookupCas, lookupGhs } from "./names";
import { procedurePanel } from "./procview";
import { withRefs } from "../chem/procedure";
import { shareLink } from "../chem/share";
import { Reagent, exactReagent, isCas, looksLikeSmiles, splitVolume, toCompound } from "../chem/reagents";
import { QtyKind, MASS_UNITS, parseQty, unitFor, editQty, showMass } from "../chem/qty";
import { isLocked, lock, unlock, setStatus, reseal, sealState } from "../chem/elnlock";
import { sharedSynthesis } from "./synthmap";
import { stepHistory } from "../chem/synthesis";
import { CalcPicker } from "./calcview";
import { nmrBlock } from "./nmrview";
import { setSvg } from "../render/dom";
import { errMsg } from "../chem/util";
import { str, isRecord } from "../chem/util";
import { changeBlock, changedNotice, yamlRecord } from "./blockopts";
import { isoDate } from "./dates";
/** Experiment whose "add" row was just used: the new table puts the cursor back there. */
let addAgain: { path: string; role: Role; until: number } | null = null;
/** Experiments whose "More" was clicked in the simple view. */
const fullView = new Set<string>();
const whenNow = () => `${isoDate()} ${nowHM()}`;

export const STATUSES = ["Planned", "Running", "Work-up", "Purification", "Completed", "Failed", "On hold"];

/** Quote unquoted SMILES values (they may contain '#', ':' or '[') before YAML parsing — same trick as ChemEdit 1.x. */
export function parseElnYaml(source: string): ElnData {
  const safe = source.replace(/^([ \t]*-?[ \t]*smiles:[ \t]*)(.*)$/gm, (m: string, pre: string, v: string) => {
    let s = v.trim();
    if (!s) return m;
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return m;
    s = s.replace(/\s+#.*$/, "");
    return `${pre}'${s.replace(/'/g, "''")}'`;
  });
  const raw: unknown = parseYaml(safe) ?? {};
  if (!isRecord(raw)) throw new Error("ELN block must be YAML key: value pairs");
  const d = raw as ElnData;
  d.reactants ??= [];
  d.products ??= [];
  return d;
}

function clean(d: ElnData): ElnData {
  // drop empty / computed keys before writing
  const strip = (c: ElnCompound) => {
    const o: ElnCompound = {};
    for (const [k, v] of Object.entries(c)) {
      if (v === undefined || v === null || v === "") continue;
      if (["theory_mass", "theory_mmol"].includes(k)) continue;
      o[k] = v;
    }
    return o;
  };
  return { ...d, reactants: (d.reactants ?? []).map(strip), products: (d.products ?? []).map(strip) };
}

export function elnYaml(d: ElnData): string { return stringifyYaml(clean(d)); }

/** Reaction scheme document from ELN data (structures + conditions text on the arrow). */
export function schemeDoc(d: ElnData): ChemDoc | null {
  const R = (d.reactants ?? []).filter((r) => (r.role ?? "reactant") === "reactant" && r.smiles);
  const P = (d.products ?? []).filter((p) => p.smiles);
  if (!R.length && !P.length) return null;
  let doc: ChemDoc;
  try { doc = parseAny(`${R.map((r) => r.smiles).join(".")}>>${P.map((p) => p.smiles).join(".")}`); } catch { return null; }
  const ar = doc.arrows[0];
  if (!ar) return doc;
  const above = (d.reactants ?? []).filter((r) => r.role === "reagent" || r.role === "catalyst").map((r) => r.name || r.smiles || "").filter(Boolean).join(", ");
  const solv = [d.solvent, ...(d.reactants ?? []).filter((r) => r.role === "solvent").map((r) => r.name)].filter(Boolean).join(", ");
  const below = [solv, d.temperature, d.duration, d.atmosphere, d.conditions].filter(Boolean).join(", ");
  const need = Math.max(above.length, below.length) * 0.34 + 0.8;
  const len = ar.x2 - ar.x1;
  if (need > len) {
    const delta = need - len;
    for (const a of doc.atoms) if (a.x > ar.x2) a.x += delta;
    for (const p of doc.pluses) if (p.x > ar.x2) p.x += delta;
    ar.x2 += delta;
  }
  const mx = (ar.x1 + ar.x2) / 2;
  if (above) doc.texts.push({ id: newId(doc), x: mx, y: ar.y1 - 0.5, text: above });
  if (below) doc.texts.push({ id: newId(doc), x: mx, y: ar.y1 + 0.55, text: below });
  return doc;
}

/** Update reactant/product SMILES from a reaction drawn in the editor. */
export function applySchemeToData(d: ElnData, doc: ChemDoc) {
  const g = buildGraph(doc);
  const comps = components(doc, g).sort((a, b) => cxOf(g, a) - cxOf(g, b));
  const roles = reactionRoles(doc, comps);
  const sub = (ids: number[]) => {
    const s = new Set(ids);
    return docToSmiles({ atoms: doc.atoms.filter((a) => s.has(a.id)), bonds: doc.bonds.filter((b) => s.has(b.a) && s.has(b.b)), arrows: [], pluses: [], texts: [], nextId: 0 });
  };
  const rs = comps.filter((_, i) => !roles || roles[i] === "r").map(sub);
  const ps = roles ? comps.filter((_, i) => roles[i] === "p").map(sub) : [];
  const ags = roles ? comps.filter((_, i) => roles[i] === "a").map(sub) : [];
  const reactants = d.reactants ?? [];
  const mainIdx = reactants.map((r, i) => ((r.role ?? "reactant") === "reactant" ? i : -1)).filter((i) => i >= 0);
  rs.forEach((smi, k) => {
    if (k < mainIdx.length) { const r = reactants[mainIdx[k]]; if (r.smiles !== smi) { r.smiles = smi; delete r.mw; } }
    else reactants.push({ name: "", smiles: smi, eq: 1 });
  });
  // remove reactants whose structure disappeared (only those that had a structure)
  for (let k = mainIdx.length - 1; k >= rs.length; k--) if (reactants[mainIdx[k]].smiles) reactants.splice(mainIdx[k], 1);
  for (const smi of ags) if (!reactants.some((r) => r.smiles === smi)) reactants.push({ name: "", smiles: smi, eq: 1, role: "reagent" });
  const products = d.products ?? [];
  ps.forEach((smi, k) => {
    if (k < products.length) { if (products[k].smiles !== smi) { products[k].smiles = smi; delete products[k].mw; } }
    else products.push({ name: "", smiles: smi, eq: 1 });
  });
  if (ps.length < products.length) products.splice(ps.length);
  d.reactants = reactants; d.products = products;
}
function cxOf(g: ReturnType<typeof buildGraph>, c: number[]) { let s = 0; for (const id of c) s += g.atomById.get(id)!.x; return s / c.length; }

export class PromptModal extends Modal {
  constructor(app: App, private title: string, private placeholder: string, private initial: string, private onOk: (v: string) => void | Promise<void>) { super(app); }
  onOpen() {
    this.titleEl.setText(this.title);
    const inp = this.contentEl.createEl("input", { type: "text", placeholder: this.placeholder, value: this.initial });
    inp.addClass("ce-full-width");
    const row = this.contentEl.createDiv({ cls: "chemedit-modal-buttons ce-modal-row-end" });
    const ok = row.createEl("button", { text: "OK", cls: "mod-cta" });
    const go = () => { const v = inp.value.trim(); this.close(); if (v) void this.onOk(v); };
    ok.onclick = go;
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    window.setTimeout(() => { inp.focus(); inp.select(); }, 20);
  }
  onClose() { this.contentEl.empty(); }
}

/** Hazard symbols stored with a compound (also by ChemEdit 1.x). */
function hazards(host: HTMLElement, c: ElnCompound) {
  const g = Array.isArray(c.ghs) ? (c.ghs as unknown[]).map(str).filter(Boolean) : [];
  if (g.length) host.createDiv({ cls: "ce-eln-ghs", text: g.join(" "), attr: { "aria-label": "GHS hazard symbols (PubChem)" } });
}

/** Code, title, project and date, and the note's own name. */
class DetailsModal extends Modal {
  constructor(app: App, private file: TFile, private d: ElnData, private save: (m: (d: ElnData) => void) => void) { super(app); }
  onOpen() {
    this.titleEl.setText("Experiment details");
    const v = { code: this.d.code ?? this.file.basename, title: this.d.title ?? "", project: this.d.project ?? "", date: this.d.date ?? "" };
    const g = this.contentEl.createDiv({ cls: "ce-eln-details" });
    for (const [k, label] of [["code", "Code"], ["title", "Title"], ["project", "Project"], ["date", "Date"]] as const) {
      const l = g.createEl("label");
      l.createSpan({ text: label });
      const inp = l.createEl("input", { type: k === "date" && /^(\d{4}-\d\d-\d\d)?$/.test(str(v.date)) ? "date" : "text", value: str(v[k]) });
      inp.oninput = () => { v[k] = inp.value.trim(); };
    }
    const c = this.contentEl.createEl("label", { cls: "ce-lb-check" }), rename = c.createEl("input", { type: "checkbox" });
    rename.checked = this.file.basename === v.code;
    c.appendText(" Rename the note to the code");
    const ok = this.contentEl.createDiv({ cls: "chemedit-modal-buttons ce-modal-row-end" }).createEl("button", { text: "Save", cls: "mod-cta" });
    ok.onclick = async () => {
      if (!v.code) { new Notice("The code cannot be empty"); return; }
      const name = v.code.replace(/[\\/:*?"<>|#^[\]]/g, "-"), move = rename.checked && name !== this.file.basename;
      if (move && !this.free(name)) { new Notice(`There is already a note called ${name}`); return; }
      this.close();
      this.save((x) => { for (const k of ["code", "title", "project", "date"] as const) if (v[k]) x[k] = v[k]; else delete x[k]; });
      await this.app.fileManager.processFrontMatter(this.file, (fm: Record<string, unknown>) => { for (const k of ["project", "date"] as const) if (fm[k] !== undefined) fm[k] = v[k]; });
      if (move) await this.rename(name);
    };
  }
  private free(name: string) {
    const dir = experimentParent(this.file), pre = dir ? dir + "/" : "";
    return !this.app.vault.getAbstractFileByPath(isFolderNote(this.file) ? `${pre}${name}` : `${pre}${name}.md`);
  }
  /** A folder note is renamed together with its folder. */
  private async rename(name: string) {
    const f = this.file, folder = isFolderNote(f) ? f.parent : null, dir = experimentParent(f), pre = dir ? dir + "/" : "";
    try {
      if (folder) await this.app.fileManager.renameFile(folder, normalizePath(pre + name));
      await this.app.fileManager.renameFile(f, normalizePath(`${folder ? pre + name + "/" : pre}${name}.md`));
    } catch (e) { new Notice(`Saved, but the note could not be renamed: ${errMsg(e)}`); }
  }
  onClose() { this.contentEl.empty(); }
}

export class ElnRenderer {
  constructor(private plugin: ChemEditPlugin) {}

  private async save(el: HTMLElement, ctx: MarkdownPostProcessorContext, d: ElnData, source: string) {
    if (!ctx.getSectionInfo(el)) { new Notice("Couldn't locate the ELN block in the note."); return; }
    const body = elnYaml(d).replace(/\n$/, "");
    if (!await changeBlock(this.plugin.app, el, ctx, source, () => ({ body }))) changedNotice();
  }

  render(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
    let d: ElnData;
    try { d = parseElnYaml(source); }
    catch (e) { el.createDiv({ cls: "chemedit-error", text: `ELN: ${errMsg(e)}` }); return; }
    const calc = calculateEln(d);
    const locked = isLocked(d);
    const simpleOn = this.plugin.settings.elnSimple === true, simple = simpleOn && !fullView.has(ctx.sourcePath);
    const write = (mut: (d: ElnData) => void) => { withRefs(d, mut); void this.save(el, ctx, d, source); };
    const save = (mut: (d: ElnData) => void) => { if (locked) { lockedNotice(); return; } write(mut); };
    const edit = (run: () => void) => { if (locked) lockedNotice(); else run(); };
    const box = el.createDiv({ cls: "ce-eln" + (locked ? " is-locked" : "") });

    // header
    const head = box.createDiv({ cls: "ce-eln-head" });
    const title = head.createDiv({ cls: "ce-eln-title" });
    title.createSpan({ cls: "ce-eln-code", text: d.code || ctx.sourcePath.split("/").pop()!.replace(/\.md$/, "") });
    if (d.title) title.createSpan({ cls: "ce-eln-sub", text: d.title });
    const file = this.plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!locked && file instanceof TFile) {
      const pen = title.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Edit code, title, project and date" } });
      setIcon(pen, "pencil");
      pen.onclick = () => new DetailsModal(this.plugin.app, file, d, save).open();
    }
    const status = head.createEl("button", { cls: `ce-eln-status ce-st-${(d.status ?? "Planned").toLowerCase().replace(/\s/g, "")}`, text: d.status ?? "Planned" });
    status.onclick = (e) => {
      const m = new Menu();
      for (const s of STATUSES) m.addItem((i) => i.setTitle(s).onClick(() => save((x) => { setStatus(x, s, whenNow(), this.plugin.settings.elnLockCompleted !== false, this.plugin.settings.userName); })));
      edit(() => m.showAtMouseEvent(e));
    };
    this.lockBar(box, d, locked, write, file instanceof TFile ? file : null);
    const meta = box.createDiv({ cls: "ce-eln-meta" });
    for (const [k, v] of [["Project", d.project], ["Date", d.date]] as const) if (v) meta.createSpan({ text: `${k}: ${v}` });

    // scheme
    const sch = schemeDoc(d);
    const schemeEl = box.createDiv({ cls: "ce-eln-scheme" });
    if (sch) setSvg(schemeEl, this.plugin.svgFor(sch, { maxHeight: 220 }));
    else schemeEl.createDiv({ cls: "ce-eln-empty", text: "No structures yet — double-click to draw the reaction" });
    schemeEl.title = "Double-click to edit the reaction scheme";
    const editScheme = () => edit(() => this.plugin.openEditor(sch ?? null, (r) => save((x) => applySchemeToData(x, r.doc)), { title: "Edit reaction scheme", saveLabel: "Update experiment" }));
    schemeEl.addEventListener("dblclick", (e) => { e.preventDefault(); editScheme(); });

    // conditions line (editable)
    const cond = box.createDiv({ cls: "ce-eln-cond" });
    for (const [k, label] of [["solvent", "Solvent"], ["temperature", "Temp"], ["duration", "Time"], ["atmosphere", "Atm."]] as const) {
      const c = cond.createSpan({ cls: "ce-eln-chip" });
      c.createSpan({ cls: "ce-eln-chip-k", text: label });
      this.editable(c.createSpan({ cls: "ce-eln-chip-v", text: d[k] ?? "–" }), String(d[k] ?? ""), "text", (v) => save((x) => { if (v) x[k] = v; else delete x[k]; }));
    }
    if (calc.refMmol !== null) cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `Scale ${fmtMmol(calc.refMmol)}` });
    const solvents = calc.rows.filter((r) => r.role === "solvent" && r.volume);
    if (solvents.length > 1) cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `Solvent ${fmtVol(solvents.reduce((s, r) => s + r.volume!, 0))} in total` });
    if (calc.concentration !== null) cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `c = ${calc.concentration.toFixed(calc.concentration < 0.1 ? 3 : 2)} M` });
    if (calc.atomEconomy !== null && !simple) cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `Atom economy ${calc.atomEconomy.toFixed(0)}%` });
    const green = simple ? null : greenMetrics(calc);
    if (green) for (const [k, v] of [["E-factor", green.eFactor], ["PMI", green.pmi]] as const) cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `${k} ${v.toFixed(2)}`, attr: { "aria-label": "From the reagents alone, without solvents and work-up" } });
    if (!simple) {
      const money = costs(d, calc);
      if (money.total !== null) {
        const cur = money.currency ? ` ${money.currency}` : "";
        const per = money.perGram !== null ? ` · ${money.perGram.toFixed(money.perGram < 10 ? 2 : 0)}${cur} per g of product` : "";
        cond.createSpan({ cls: "ce-eln-chip ce-eln-calc", text: `Cost ${money.total.toFixed(money.total < 10 ? 2 : 0)}${cur}${per}`, attr: { "aria-label": money.missing.length ? `No price for: ${money.missing.join(", ")}` : "From the prices written on the compounds" } });
      }
      const worst = worstSolvent(d);
      if (worst) {
        const cls = worst.rank === "recommended" ? " is-good" : worst.rank === "problematic" ? " is-mid" : " is-bad";
        cond.createSpan({
          cls: "ce-eln-chip ce-eln-calc ce-eln-solv" + cls,
          text: `Solvent: ${worst.name} ${worst.rank}`,
          attr: { "aria-label": `${GUIDE_NOTE} ${worst.name}: S ${worst.s} / H ${worst.h} / E ${worst.e}.${worst.better ? ` Greener: ${worst.better}.` : ""}` },
        });
        if (worst.better && (worst.rank === "hazardous" || worst.rank === "highly hazardous")) cond.createSpan({ cls: "ce-eln-chip ce-eln-hint", text: `try ${worst.better}` });
      }
    }

    // stoichiometry table
    const wrap = box.createDiv({ cls: "ce-eln-tablewrap" });
    const t = wrap.createEl("table", { cls: "ce-eln-table" });
    const hr = t.createEl("thead").createEl("tr");
    const massUnit = MASS_UNITS.find((u) => u === d.mass_unit) ?? "auto";
    const massHead = (tr: HTMLElement, label: string) => {
      const b = tr.createEl("th").createEl("button", { cls: "ce-eln-unit", text: `${label} (${massUnit}) ▾`, attr: { "aria-label": "Unit for masses" } });
      b.onclick = (e) => {
        const m = new Menu();
        for (const u of MASS_UNITS) m.addItem((i) => i.setTitle(u === "auto" ? "Automatic (µg, mg, g, kg)" : u).setChecked(u === massUnit).onClick(() => save((x) => { if (u === "auto") delete x.mass_unit; else x.mass_unit = u; })));
        edit(() => m.showAtMouseEvent(e));
      };
    };
    for (const h of ["", "Compound", "MW", "eq", "n", "m", "V", "ρ / c", ""]) if (h === "m") massHead(hr, "m"); else hr.createEl("th", { text: h });
    const tb = t.createEl("tbody");
    calc.rows.forEach((r) => this.reagentRow(tb, r, d, save, calc.refMmol, massUnit));
    if (!calc.rows.length) tb.createEl("tr").createEl("td", { attr: { colspan: 9 }, cls: "ce-eln-empty", text: "No reagents yet" });
    if (!locked) this.addRow(tb, save, ctx.sourcePath);

    // products
    const pt = wrap.createEl("table", { cls: "ce-eln-table ce-eln-prod" });
    const phr = pt.createEl("thead").createEl("tr");
    for (const h of ["", "Product", "MW", "eq", "Theory n", "Theory m", "Isolated", "Yield", ""]) if (h === "Isolated") massHead(phr, h); else phr.createEl("th", { text: h });
    const ptb = pt.createEl("tbody");
    for (const p of calc.products) {
      const tr = ptb.createEl("tr", { attr: { "data-src": `product${p.index}` } });
      const src = (x: ElnData) => x.products![p.index];
      this.thumbCell(tr, p.src.smiles, () => this.plugin.openEditor(p.src.smiles ?? null, (r) => save((x) => { x.products![p.index].smiles = r.smiles; delete x.products![p.index].mw; }), { title: "Edit product" }));
      const nameTd = tr.createEl("td");
      this.editable(nameTd.createDiv({ cls: "ce-eln-name", text: p.src.name || "(unnamed)" }), p.src.name ?? "", "text", (v) => save((x) => { x.products![p.index].name = v; }));
      hazards(nameTd, p.src);
      if (p.formula) nameTd.createDiv({ cls: "ce-eln-formula", text: p.formula });
      this.mwCell(tr, p.src, p.mw, src, save);
      this.editable(tr.createEl("td", { cls: "ce-eln-input", text: String(+(Number(p.src.eq) || 1).toFixed(3)) }), str(p.src.eq ?? 1), "number", (v) => save((x) => { if (v === "") delete src(x).eq; else src(x).eq = +v; }));
      tr.createEl("td", { text: fmtMmol(p.theoryMmol) });
      tr.createEl("td", { text: massText(p.theoryMass, massUnit) });
      const iso = p.isoMass, isoTd = tr.createEl("td");
      this.qtyCell(isoTd.createDiv(), "mass", iso, iso === null ? "—" : massText(iso, massUnit), massUnit, (v) => save((x) => { const pp = x.products![p.index]; if (v === null) delete pp.mass_isolated; else pp.mass_isolated = v; delete pp.yield; delete pp.mmol_isolated; }));
      if (p.isoMmol !== null) this.qtyCell(isoTd.createDiv({ cls: "ce-eln-formula" }), "amount", p.isoMmol, fmtMmol(p.isoMmol), "auto", (v) => save((x) => { const pp = src(x); delete pp.mass_isolated; delete pp.yield; if (v === null) delete pp.mmol_isolated; else pp.mmol_isolated = v; }));
      const y = tr.createEl("td", { cls: "ce-eln-yield" });
      if (p.yieldPct !== null && isFinite(p.yieldPct)) {
        y.setText(p.yieldPct.toFixed(0) + "%");
        y.addClass(p.yieldPct >= 70 ? "ce-good" : p.yieldPct >= 30 ? "ce-mid" : "ce-bad");
      } else y.setText("–");
      const act = tr.createEl("td", { cls: "ce-eln-act" });
      const mb = act.createEl("button", { cls: "clickable-icon", text: "⋯" });
      mb.onclick = (e) => {
        const m = new Menu();
        if (!locked) m.addItem((i) => i.setTitle("Edit structure").setIcon("pencil").onClick(() => this.plugin.openEditor(p.src.smiles ?? null, (r) => save((x) => { x.products![p.index].smiles = r.smiles; delete x.products![p.index].mw; }))));
        if (!locked) m.addItem((i) => i.setTitle("Purity (%)…").onClick(() => new PromptModal(this.plugin.app, "Purity (%)", "e.g. 97", str(p.src.purity ?? ""), (v) => { const n = parseFloat(v.replace(",", ".")); if (n > 0 && n <= 100) save((x) => { src(x).purity = n; }); else new Notice("Please enter a number from 0 to 100"); }).open()));
        if (!locked && this.plugin.settings.nameLookup) this.hazardItem(m, p.src, src, save);
        if (p.src.smiles) m.addItem((i) => i.setTitle("Copy characterization template").setIcon("clipboard").onClick(async () => { await navigator.clipboard.writeText(characterizationTemplate(String(p.src.smiles))); new Notice("Characterization template copied (HRMS calcd, EA…)"); }));
        if (p.src.smiles) m.addItem((i) => i.setTitle("Predict NMR → Analytical Data").setIcon("activity").onClick(async () => {
          const f = this.plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
          if (f instanceof TFile) await insertIntoNote(this.plugin.app, f, nmrBlock(String(p.src.smiles), "both", p.src.name ? `name: ${p.src.name}\n` : "").trimEnd(), "analytical");
        }));
        if (!locked) m.addItem((i) => i.setTitle("Remove product").setIcon("trash").onClick(() => save((x) => { x.products!.splice(p.index, 1); })));
        m.showAtMouseEvent(e);
      };
    }
    if (!calc.products.length) ptb.createEl("tr").createEl("td", { attr: { colspan: 9 }, cls: "ce-eln-empty", text: "No product yet" });

    for (const w of calc.warnings) box.createDiv({ cls: "ce-eln-warn", text: "⚠ " + w });

    if (file instanceof TFile && !simple && this.plugin.settings.elnProcedure !== false) procedurePanel(this.plugin, box, d, calc, { file, locked, commit: async (text) => {
      // the note may have been drawn again while the text was open: write to the file, not to the old block
      let ok = false;
      const set = (x: ElnData) => { if (text) x.procedure = text; else delete x.procedure; };
      await updateElnInFile(this.plugin.app, file, (x) => { if (x.code === d.code) { set(x); ok = true; } });
      if (!ok) save(set);
    } });

    if (file instanceof TFile && !simple && this.plugin.settings.elnShowFiles !== false) ctx.addChild(new FolderFiles(this.plugin, box.createDiv(), file));

    // actions
    const bar = box.createDiv({ cls: "ce-eln-bar" });
    const btn = (label: string, fn: (e: MouseEvent) => void | Promise<void>) => { const b = bar.createEl("button", { text: label }); b.onclick = (e) => { void fn(e); }; return b; };
    if (!locked) btn("+ Reagent", (e) => {
      const m = new Menu();
      const add = (role: Role) => (c: ElnCompound) => save((x) => { x.reactants!.push({ ...c, role: role === "reactant" ? undefined : role, eq: role === "solvent" ? undefined : c.eq ?? 1 }); });
      m.addItem((i) => i.setTitle("Draw structure…").setIcon("hexagon").onClick(() => this.plugin.openEditor(null, (r) => add("reactant")({ name: "", smiles: r.smiles }), { title: "New reagent", saveLabel: "Add" })));
      m.addItem((i) => i.setTitle("From name or SMILES…").setIcon("search").onClick(() => this.addByName((c) => add("reactant")(c))));
      m.addItem((i) => i.setTitle("From library / inventory…").setIcon("library").onClick(() => new CompoundPicker(this.plugin, (c) => add("reactant")(toCompound(fromPicked(c)))).open()));
      m.addItem((i) => i.setTitle("Reagent / catalyst (above arrow)…").setIcon("flask-conical").onClick(() => this.addByName((c) => add("reagent")(c))));
      m.addItem((i) => i.setTitle("Solvent…").setIcon("droplet").onClick(() => new PromptModal(this.plugin.app, "Solvent", "e.g. THF, 5 mL", "", (v) => add("solvent")(solventFrom(v))).open()));
      m.showAtMouseEvent(e);
    });
    if (!locked) btn("+ Product", () => this.plugin.openEditor(null, (r) => save((x) => { x.products!.push({ name: "", smiles: r.smiles, eq: 1 }); }), { title: "New product", saveLabel: "Add" }));
    if (!locked) btn("Edit scheme", () => editScheme());
    if (!locked && !simple && Platform.isDesktopApp) btn("Paste scheme", () => this.pasteScheme(d, save)).setAttribute("aria-label", "Paste a reaction or molecule copied in ChemDraw");
    this.labBookBar(box, el, ctx, d, calc, source, simple);
    if (simpleOn) {
      const b = btn(simple ? "More…" : "Less", () => { if (simple) fullView.add(ctx.sourcePath); else fullView.delete(ctx.sourcePath); el.empty(); this.render(source, el, ctx); });
      b.setAttribute("aria-label", simple ? "Show the procedure, files, calculators and all other tools" : "Back to the simple view");
    }
    if (simple) return;
    void this.history(box.createDiv({ cls: "ce-eln-history" }), ctx.sourcePath);
    btn("Copy table", async () => {
      const lines = ["Role\tCompound\tSMILES\tMW\teq\tmmol\tmass (mg)\tvolume (mL)"];
      for (const r of calc.rows) lines.push([r.role, r.src.name ?? "", r.src.smiles ?? "", r.mw?.toFixed(2) ?? "", r.eq ?? "", r.mmol?.toFixed(3) ?? "", r.mass?.toFixed(2) ?? "", r.volume?.toFixed(3) ?? ""].join("\t"));
      for (const p of calc.products) lines.push(["product", p.src.name ?? "", p.src.smiles ?? "", p.mw?.toFixed(2) ?? "", "", p.theoryMmol?.toFixed(3) ?? "", p.isoMass?.toFixed(2) ?? "", p.yieldPct !== null ? p.yieldPct.toFixed(1) + "%" : ""].join("\t"));
      await navigator.clipboard.writeText(lines.join("\n"));
      new Notice("Table copied (paste into Excel)");
    });
    btn("Show the calculation", () => new ExplainModal(this.plugin.app, d, calc).open()).setAttribute("aria-label", "Every number of the table with its formula and the values that went in");
    if (file instanceof TFile) btn("Open export", async () => { await exportEln(this.plugin, [file]); }).setAttribute("aria-label", "Everything of this experiment as one .eln file (ZIP) that other lab notebooks can read");
    btn("Share link", async () => { await navigator.clipboard.writeText(shareLink(d, calc)); new Notice("Link copied. The whole table, the conditions and the procedure are inside it: anyone who has the link can read them."); });
    if (file instanceof TFile) btn("Duplicate", async () => { const f = await duplicateExperiment(this.plugin.app, file, this.plugin.settings.elnPrefix || "EXP"); await this.plugin.app.workspace.getLeaf(false).openFile(f); new Notice(`Created ${f.basename}`); });
  }

  /** Optimisation history: the other experiments that made the same product from the same starting material. */
  private async history(host: HTMLElement, path: string) {
    let rows;
    try { const s = await sharedSynthesis(this.plugin); rows = stepHistory(s.graph, s.exps, path); } catch { return; }
    if (!rows.length) { host.remove(); return; }
    const h = host.createDiv({ cls: "ce-eln-historyh" });
    setIcon(h.createSpan({ cls: "ce-eln-historyicon" }), "refresh-cw");
    h.createSpan({ text: `Optimisation history (same step, ${rows.length} attempts)` });
    const t = host.createDiv({ cls: "ce-eln-tablewrap" }).createEl("table", { cls: "ce-eln-table ce-eln-histtable" });
    const hr = t.createEl("thead").createEl("tr");
    for (const x of ["Experiment", "Date", "Yield", "Scale", "Solvent", "Temp", "Time", "Status"]) hr.createEl("th", { text: x });
    const tb = t.createEl("tbody");
    for (const r of rows) {
      const tr = tb.createEl("tr", { cls: r.current ? "is-current" : "" });
      const a = tr.createEl("td").createEl("a", { cls: "internal-link", text: r.code + (r.current ? " (this)" : "") });
      a.onclick = (e) => { e.preventDefault(); if (!r.current) void this.plugin.app.workspace.openLinkText(r.path, path); };
      tr.createEl("td", { text: r.date || "–" });
      const y = tr.createEl("td", { cls: "ce-eln-yield", text: r.yieldPct !== null ? `${r.yieldPct.toFixed(0)}%` : "–" });
      if (r.yieldPct !== null) y.addClass(r.yieldPct >= 70 ? "ce-good" : r.yieldPct >= 30 ? "ce-mid" : "ce-bad");
      tr.createEl("td", { text: r.scaleMmol !== null ? fmtMmol(r.scaleMmol) : "–" });
      tr.createEl("td", { text: r.solvent || "–" });
      tr.createEl("td", { text: r.temperature || "–" });
      tr.createEl("td", { text: r.duration || "–" });
      tr.createEl("td", { text: r.status || "–" });
    }
  }

  private labBookBar(box: HTMLElement, el: HTMLElement, ctx: MarkdownPostProcessorContext, d: ElnData, calc: ElnCalc, source: string, simple = false) {
    const file = this.plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(file instanceof TFile)) return;
    const lc: ElnCtx = { plugin: this.plugin, file, data: d, calc };
    const bar = box.createDiv({ cls: "ce-eln-bar ce-eln-lb" });
    const locked = isLocked(d), OPEN = ["TLC", "Photo", "Attach", "Analytics", "Conclusion", "Map", "Next step"];
    const b = (icon: string, text: string, fn: () => void | Promise<void>, title?: string) => {
      if ((locked && !OPEN.includes(text)) || (simple && !["Step", "Photo", "TLC", "Attach"].includes(text))) return;
      const x = bar.createEl("button", { cls: "ce-eln-lbbtn", attr: { "aria-label": title ?? text } });
      setIcon(x.createSpan(), icon);
      x.createSpan({ text });
      x.onclick = (e) => { e.preventDefault(); void fn(); };
    };
    b("list-plus", "Step", () => new StepModal(lc, "experimental").open(), "Add numbered step (reagent phrases, time stamps)");
    b("eye", "Observe", () => new StepModal(lc, "experimental", true).open(), "Observation");
    b("clock", "Time", () => insertIntoNote(this.plugin.app, file, `(${/start/i.test(d.status ?? "") || d.status === "Running" ? "End" : "Start"}: ${nowHM()})`, "experimental", { date: true }), "Insert Start/End time stamp");
    b("scan-line", "TLC", () => new TlcModal(lc).open(), "TLC photo → Rf");
    b("camera", "Photo", () => new PhotoModal(lc).open());
    b("paperclip", "Attach", () => attachToExperiment(lc), "Attach files: spectra (JCAMP-DX), Excel/CSV tables, PDFs, images, anything. Kept with the experiment and shown in the note.");
    b("filter", "Work-up", () => new StepModal(lc, "workup").open());
    b("columns-3", "Column", () => new ColumnModal(lc).open());
    b("snowflake", "Recryst.", () => new RecrystModal(lc).open());
    b("table", "Analytics", () => new AnalyticsModal(lc).open());
    b("alert-triangle", "Risks", () => new RisksModal(lc).open());
    b("wrench", "Equipment", () => new EquipmentModal(lc).open());
    if (d.type === "electrochemistry" || d.charge_F !== undefined) b("zap", "Electrolysis", () => new ElectroModal(lc).open());
    b("flag", "Conclusion", () => new ConclusionModal(lc).open());
    b("calculator", "Calculator", () => new CalcPicker(this.plugin.app, (block) => { void this.plugin.app.vault.process(file, insertInSection(block.trimEnd(), "experimental")); }).open(), "Insert a lab calculator into this note");
    b("git-fork", "Map", () => this.plugin.openLab("synthesis", file.path), "Show this experiment in the synthesis map");
    b("arrow-right-circle", "Next step", () => this.nextStep(file, d, calc), "New experiment using this product as starting material");
    const st = bar.createEl("select", { cls: "dropdown ce-eln-stsel" });
    for (const v of STATUSES) st.createEl("option", { value: v, text: v });
    st.value = d.status ?? "Planned";
    st.disabled = locked;
    st.onchange = () => { setStatus(d, st.value, whenNow(), this.plugin.settings.elnLockCompleted !== false, this.plugin.settings.userName); if (st.value === "Running" && !d.started) d.started = new Date().toISOString().slice(0, 16).replace("T", " "); void this.save(el, ctx, d, source); };
  }

  private nextStep(file: TFile, d: ElnData, calc: ElnCalc) {
    const p = calc.products.find((x) => x.src.smiles || x.src.name);
    if (!p) { new Notice("Add a product first"); return; }
    this.plugin.newExperiment(undefined, {
      project: d.project, previous: `[[${file.basename}]]`,
      reactants: [{ name: p.src.name ?? "starting material", ...(p.src.smiles ? { smiles: p.src.smiles } : {}), eq: 1, is_limiting: true, ...(p.isoMmol ? { mmol: +p.isoMmol.toFixed(3) } : {}) }],
      products: [],
    });
  }

  /** A reaction copied in ChemDraw fills the table; single molecules are added as reactants. */
  private async pasteScheme(d: ElnData, save: (m: (d: ElnData) => void) => void) {
    const { doc, formats } = await readClip(null);
    if (!doc) { new Notice(`No structure on the clipboard. Copy the reaction in ChemDraw first. (Found: ${formats.join(", ") || "nothing"})`, 8000); return; }
    if (!doc.arrows.length) {
      const all = elnFromDoc(doc).reactants ?? [];
      save((x) => { for (const r of all) x.reactants!.push({ name: "", smiles: r.smiles, eq: 1 }); });
      new Notice(`Added ${all.length} structure${all.length === 1 ? "" : "s"} as reactants (no reaction arrow in the drawing)`);
      return;
    }
    const filled = [...(d.reactants ?? []), ...(d.products ?? [])].some((c) => c.smiles);
    if (filled && !(await askConfirm(this.plugin.app, "Replace the reaction in this table? Rows whose structure changes lose their name, CAS number and lot. Equivalents and amounts stay.", "Replace"))) return;
    save((x) => {
      const before = new Map([...(x.reactants ?? []), ...(x.products ?? [])].map((c) => [c, c.smiles] as const));
      applySchemeToData(x, doc);
      for (const [c, smiles] of before) if (smiles && c.smiles !== smiles) for (const k of ["name", "cas", "lot", "ghs", "density", "molarity", "purity"]) delete c[k];
    });
    new Notice("Reaction pasted");
  }

  /** Lock state, the button that changes it, and the experiment's change log. */
  private lockBar(box: HTMLElement, d: ElnData, locked: boolean, write: (m: (d: ElnData) => void) => void, file: TFile | null) {
    const done = locked || d.status === "Completed", changes = Array.isArray(d.changes) ? (d.changes as unknown[]).map(str) : [];
    if (!done && !changes.length) return;
    const bar = box.createDiv({ cls: "ce-eln-lock" });
    setIcon(bar.createSpan({ cls: "ce-eln-lockicon" }), locked ? "lock" : "lock-open");
    bar.createSpan({ text: locked ? "Locked. Analytical data can still be added." : "Not locked" });
    if (locked && file && d.seal) {
      const seal = bar.createSpan({ cls: "ce-eln-seal" });
      void this.plugin.app.vault.cachedRead(file).then((txt) => {
        const ok = sealState(txt) !== "changed";
        seal.setText(ok ? "✓ Unchanged since then" : "⚠ Changed after it was locked");
        seal.toggleClass("is-bad", !ok);
        seal.setAttribute("aria-label", ok ? "The checksum of the locked text is still right." : "The locked text is not the same as when it was locked. It was edited outside ChemEdit, or a link in it was renamed. Obsidian's File recovery or your backup shows the older text.");
      });
    }
    if (changes.length) bar.createSpan({ cls: "ce-eln-lockinfo", text: `Last change: ${changes[changes.length - 1]}`, attr: { "aria-label": changes.join("\n") } });
    if (file && this.plugin.settings.elnRecord !== false) bar.createEl("button", { text: "Final record…", attr: { "aria-label": "One PDF with everything, the originals inside and a checksum" } }).onclick = () => new RecordModal(this.plugin, file).open();
    const b = bar.createEl("button", { text: locked ? "Unlock…" : "Lock" });
    b.onclick = () => {
      if (!locked) { write((x) => lock(x, whenNow(), this.plugin.settings.userName)); return; }
      new PromptModal(this.plugin.app, "Unlock this experiment", "Reason (kept in the note)", "", (v) => write((x) => unlock(x, whenNow(), v, this.plugin.settings.userName))).open();
    };
  }

  /** Last table row: pick a role, type a name, CAS number or SMILES, choose a match or press Enter. */
  private addRow(tb: HTMLElement, save: (m: (d: ElnData) => void) => void, path: string) {
    const tr = tb.createEl("tr", { cls: "ce-eln-addrow" });
    const again = addAgain && addAgain.path === path && addAgain.until > Date.now() ? addAgain : null;
    addAgain = null;
    const cell = tr.createEl("td", { attr: { colspan: 9 } }).createDiv({ cls: "ce-eln-add" });
    const sel = cell.createEl("select", { cls: "dropdown", attr: { "aria-label": "Role of the new row" } });
    for (const r of ["reactant", "reagent", "catalyst", "solvent"]) sel.createEl("option", { value: r, text: r[0].toUpperCase() + r.slice(1) });
    sel.value = again?.role ?? "reactant";
    const role = () => sel.value as Role;
    const inp = cell.createEl("input", { type: "text", cls: "ce-eln-addinp" });
    const hint = () => { inp.placeholder = role() === "solvent" ? "Add a solvent: type a name, e.g. THF, 5 mL" : "Add a row: type a name, CAS number or SMILES"; };
    hint();
    let busy = false;
    const put = (c: ElnCompound) => { addAgain = { path, role: role(), until: Date.now() + 4000 }; save((x) => { x.reactants!.push(c); }); };
    const ta = reagentTypeahead(this.plugin, inp, role, (r) => put(toCompound(r, role())));
    sel.onchange = () => { hint(); inp.focus(); };
    const typed = async () => {
      const v = inp.value.trim();
      if (!v || busy) return;
      busy = true; inp.disabled = true; ta.close();
      try {
        const { name, volume } = role() === "solvent" ? splitVolume(v) : { name: v, volume: "" };
        const known = exactReagent(await ta.list, name, role());
        const c: ElnCompound = known ? toCompound(known, role()) : role() === "solvent" ? solventFrom(name) : { ...(await this.fromText(name)), eq: 1, ...(role() === "reactant" ? {} : { role: role() }) };
        const ml = volume ? parseQty(volume, "volume") : null;
        if (ml !== null) c.volume = ml;
        put(c);
      } finally { busy = false; inp.disabled = false; }
    };
    inp.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (ta.key(e)) return;
      if (e.key === "Enter") { e.preventDefault(); void typed(); }
      if (e.key === "Escape") { inp.value = ""; inp.blur(); }
    });
    if (again) window.setTimeout(() => { if (inp.isConnected) inp.focus({ preventScroll: true }); }, 60);
  }

  /** A compound from typed text: SMILES, CAS number or name. Looks names and numbers up online when that is allowed. */
  private async fromText(v: string): Promise<ElnCompound> {
    if (looksLikeSmiles(v)) { try { parseAny(v, "smiles"); return { name: "", smiles: v }; } catch { /* a name after all */ } }
    if (!this.plugin.settings.nameLookup) return isCas(v) ? { name: v, cas: v } : { name: v };
    return withNotice(`Looking up ${v}…`, async () => {
      const smiles = await this.plugin.resolveName(v);
      if (!smiles) { new Notice(`Could not find “${v}” online. Added by name only.`); return isCas(v) ? { name: v, cas: v } : { name: v }; }
      const cas = isCas(v) ? v : await lookupCas({ smiles });
      return { name: v, smiles, ...(cas ? { cas } : {}) };
    });
  }

  private addByName(onOk: (c: ElnCompound) => void) {
    new PromptModal(this.plugin.app, "Add compound", "Name (e.g. benzaldehyde), CAS number or SMILES", "", async (v) => { onOk(await this.fromText(v)); }).open();
  }

  /** Molar mass: calculated from the structure unless a value is typed; an empty cell goes back to the structure. */
  private mwCell(tr: HTMLElement, c: ElnCompound, mw: number | null, at: (x: ElnData) => ElnCompound, save: (m: (d: ElnData) => void) => void) {
    const td = tr.createEl("td", { cls: "ce-eln-input", text: mw ? mw.toFixed(2) : "–" });
    td.title = "Double-click to type a molar mass; leave it empty to use the structure";
    this.editable(td, mw ? String(+mw.toFixed(3)) : "", "number", (v) => save((x) => { if (v === "" || +v <= 0) delete at(x).mw; else at(x).mw = +v; }));
  }

  private hazardItem(m: Menu, c: ElnCompound, at: (x: ElnData) => ElnCompound, save: (m: (d: ElnData) => void) => void) {
    if (c.smiles || c.name) m.addItem((i) => i.setTitle("Find hazard symbols online").setIcon("alert-triangle").onClick(async () => {
      const g = await withNotice("Looking up hazard symbols…", () => lookupGhs({ name: c.name, smiles: c.smiles }));
      if (g) { save((x) => { at(x).ghs = g; }); new Notice("Hazard symbols from PubChem. The safety data sheet decides."); } else new Notice("No hazard symbols found. That does not mean it is harmless.");
    }));
  }

  private thumbCell(tr: HTMLElement, smiles: string | undefined, onEdit: () => void) {
    const td = tr.createEl("td", { cls: "ce-eln-thumb" });
    if (smiles) {
      try { setSvg(td, this.plugin.svgFor(parseAny(String(smiles)), { maxHeight: 44, padding: 2 })); } catch { td.setText("?"); }
    } else td.setText("+");
    td.title = "Double-click to draw / edit";
    const host = this.plugin as ChemEditPlugin & { structureMenu?: (e: MouseEvent, smiles: string) => void };
    if (smiles && host.structureMenu) td.addEventListener("contextmenu", (e) => host.structureMenu!(e, String(smiles)));
    td.addEventListener("dblclick", (e) => { e.preventDefault(); if (td.closest(".ce-eln.is-locked")) lockedNotice(); else onEdit(); });
  }

  private reagentRow(tb: HTMLElement, r: CalcRow, d: ElnData, save: (m: (d: ElnData) => void) => void, refMmol: number | null = null, massUnit = "auto") {
    const tr = tb.createEl("tr", { cls: `ce-role-${r.role}` + (r.limiting ? " ce-limiting" : ""), attr: { "data-src": `row${r.index}` } });
    const at = (x: ElnData) => x.reactants![r.index];
    this.thumbCell(tr, r.src.smiles, () => this.plugin.openEditor(r.src.smiles ?? null, (res) => save((x) => { at(x).smiles = res.smiles; delete at(x).mw; }), { title: "Edit structure" }));
    const nameTd = tr.createEl("td");
    const nm = nameTd.createDiv({ cls: "ce-eln-name", text: r.src.name || r.formula || "(unnamed)" });
    this.editable(nm, r.src.name ?? "", "text", (v) => save((x) => { at(x).name = v; }), (inp, done) => reagentTypeahead(this.plugin, inp, () => r.role, (p) => {
      done();
      save((x) => {
        // the row becomes the picked compound; amounts and role stay
        const c = at(x);
        for (const k of ["smiles", "cas", "lot", "mw", "density", "molarity", "purity"]) delete c[k];
        const { eq: _eq, role: _role, ...rest } = toCompound(p, r.role);
        Object.assign(c, rest);
      });
    }));
    hazards(nameTd, r.src);
    const tags = nameTd.createDiv({ cls: "ce-eln-formula" });
    tags.setText([r.limiting ? "limiting" : r.role !== "reactant" ? r.role : "", r.src.name && r.formula ? r.formula : "", r.src.cas ? "CAS " + str(r.src.cas) : ""].filter(Boolean).join(" · "));
    this.mwCell(tr, r.src, r.mw, at, save);
    const setNum = (key: string, v: number | null) => save((x) => {
        const c = at(x);
        if (v === null) delete c[key]; else c[key] = v;
        // a measured amount on the limiting reagent defines the scale; clear conflicting inputs
        if (r.role !== "solvent" && ["mass", "volume", "mmol"].includes(key) && v !== null) {
          for (const o of ["mass", "volume", "mmol"]) if (o !== key) delete c[o];
          if (!r.limiting) { for (const rr of x.reactants!) delete rr.is_limiting; c.is_limiting = true; }
        }
    });
    if (r.role === "solvent") {
      tr.createEl("td", { text: "" }); tr.createEl("td", { text: "" }); tr.createEl("td", { text: "" });
      this.qtyCell(tr.createEl("td"), "volume", r.volume, r.volume !== null ? fmtVol(r.volume) : "—", "auto", (v) => setNum("volume", v));
      tr.createEl("td", { text: "" });
    } else {
      this.editable(tr.createEl("td", { cls: "ce-eln-input", text: fmtEq(r) }), str(r.src.eq ?? 1), "number", (v) => setNum("eq", v === "" ? null : +v));
      // n (mmol): on the limiting reagent it sets the scale; on another reagent it sets its equivalents
      const nTd = tr.createEl("td");
      nTd.title = r.limiting || refMmol === null ? "Double-click: amount in mmol (sets the scale)" : "Double-click: amount in mmol (sets the equivalents)";
      this.qtyCell(nTd, "amount", r.mmol, fmtMmol(r.mmol), "auto", (n) => save((x) => {
        const c = at(x);
        if (n === null) { delete c.mmol; return; }
        if (!r.limiting && refMmol) { c.eq = +(n / refMmol).toFixed(3); delete c.mmol; return; }
        c.mmol = n;
        for (const o of ["mass", "volume"]) delete c[o];
        if (!r.limiting) { for (const rr of x.reactants!) delete rr.is_limiting; c.is_limiting = true; }
      }));
      this.qtyCell(tr.createEl("td"), "mass", r.mass, massText(r.mass, massUnit), massUnit, (v) => setNum("mass", v));
      this.qtyCell(tr.createEl("td"), "volume", r.volume, r.volume !== null ? fmtVol(r.volume) : "–", "auto", (v) => setNum("volume", v));
      const dc = tr.createEl("td");
      const pur = Number(r.src.purity);
      dc.setText([r.src.molarity ? `${r.src.molarity} M` : r.src.density ? `${r.src.density} g/mL` : "", pur > 0 && pur < 100 ? `${pur}%` : ""].filter(Boolean).join(" · ") || "–");
      dc.addClass("ce-eln-input");
      dc.title = "Double-click: density (g/mL) — or type e.g. '2.5 M' for a solution";
      this.editable(dc, r.src.molarity ? `${r.src.molarity} M` : String(r.src.density ?? ""), "text", (v) => save((x) => {
        const c = at(x);
        delete c.molarity; delete c.density;
        const m = /^([\d.,]+)\s*(m|mol\/l)?$/i.exec(v.trim());
        if (!m) return;
        const val = parseFloat(m[1].replace(",", "."));
        if (m[2]) c.molarity = val; else c.density = val;
      }));
    }
    const act = tr.createEl("td", { cls: "ce-eln-act" });
    if (isLocked(d)) return;
    const mb = act.createEl("button", { cls: "clickable-icon", text: "⋯" });
    mb.onclick = (e) => {
      const m = new Menu();
      if (r.role !== "solvent") m.addItem((i) => i.setTitle("Set as limiting reagent").setIcon("target").onClick(() => save((x) => { for (const rr of x.reactants!) delete rr.is_limiting; at(x).is_limiting = true; })));
      for (const role of ["reactant", "reagent", "catalyst", "solvent"] as Role[]) {
        if (role !== r.role) m.addItem((i) => i.setTitle(`Mark as ${role}`).onClick(() => save((x) => { if (role === "reactant") delete at(x).role; else at(x).role = role; })));
      }
      m.addItem((i) => i.setTitle("Purity (%)…").onClick(() => new PromptModal(this.plugin.app, "Purity (%)", "e.g. 97", String(r.src.purity ?? ""), (v) => save((x) => { at(x).purity = parseFloat(v); })).open()));
      if (this.plugin.settings.nameLookup && !r.src.smiles && r.src.name) m.addItem((i) => i.setTitle("Find structure online").setIcon("search").onClick(async () => {
        const s = await withNotice(`Looking up ${str(r.src.name)}…`, () => this.plugin.resolveName(str(r.src.cas) || str(r.src.name)));
        if (s) save((x) => { at(x).smiles = s; delete at(x).mw; }); else new Notice("Not found");
      }));
      if (this.plugin.settings.nameLookup && !r.src.cas && (r.src.smiles || r.src.name)) m.addItem((i) => i.setTitle("Find CAS number online").setIcon("search").onClick(async () => {
        const cas = await withNotice("Looking up the CAS number…", () => lookupCas({ name: r.src.name, smiles: r.src.smiles }));
        if (cas) { save((x) => { at(x).cas = cas; }); new Notice(`CAS ${cas} (PubChem). Please check it against the bottle.`); } else new Notice("No CAS number found");
      }));
      if (this.plugin.settings.nameLookup) this.hazardItem(m, r.src, at, save);
      m.addItem((i) => i.setTitle("Edit structure").setIcon("pencil").onClick(() => this.plugin.openEditor(r.src.smiles ?? null, (res) => save((x) => { at(x).smiles = res.smiles; delete at(x).mw; }))));
      m.addItem((i) => i.setTitle("Remove").setIcon("trash").onClick(() => save((x) => { x.reactants!.splice(r.index, 1); })));
      m.showAtMouseEvent(e);
    };
  }

  /** An amount: shows its unit, and a new number means that unit unless another one is typed ("2.5 g"). */
  private qtyCell(cell: HTMLElement, kind: QtyKind, value: number | null, shown: string, chosen: string, commit: (v: number | null) => void) {
    const unit = unitFor(value, kind, chosen);
    cell.setText(shown);
    cell.addClass("ce-eln-input");
    if (!cell.title) cell.title = `Double-click to edit. A number alone is in ${unit}; you can also type a unit.`;
    this.editable(cell, editQty(value, kind, unit), (v) => parseQty(v, kind, unit) !== null, (v) => commit(v === "" ? null : parseQty(v, kind, unit)));
  }

  /** Double-click (or tap on mobile) to edit a value in place. `type` may be a check for the typed text. */
  private editable(cell: HTMLElement, raw: string, type: "text" | "number" | ((v: string) => boolean), commit: (v: string) => void, suggest?: (inp: HTMLInputElement, done: () => void) => { key(e: KeyboardEvent): boolean; close(): void }) {
    cell.addClass("ce-eln-editable");
    const start = (e: Event) => {
      e.preventDefault(); e.stopPropagation();
      if (cell.querySelector("input")) return;
      if (cell.closest(".ce-eln.is-locked")) { lockedNotice(); return; }
      const old = Array.from(cell.childNodes);
      cell.empty();
      const inp = cell.createEl("input", { type: "text", value: raw });
      inp.inputMode = type === "number" ? "decimal" : "text";
      inp.className = "ce-eln-cellinput" + (suggest ? " is-wide" : "");
      inp.focus(); inp.select();
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return; done = true;
        ta?.close();
        const v = type === "number" ? inp.value.trim().replace(",", ".") : inp.value.trim();
        if (!ok || v === raw) { cell.empty(); cell.append(...old); return; }
        if (v !== "" && (type === "number" ? !isFinite(+v) : typeof type === "function" && !type(v))) { cell.empty(); cell.append(...old); new Notice(type === "number" ? "Please enter a number" : "Please enter a number, with or without a unit (e.g. 2.5 g)"); return; }
        commit(v);
      };
      const ta = suggest?.(inp, () => { done = true; });
      inp.addEventListener("keydown", (ev) => { ev.stopPropagation(); if (ta?.key(ev)) return; if (ev.key === "Enter") finish(true); if (ev.key === "Escape") finish(false); });
      inp.addEventListener("blur", () => finish(true));
    };
    cell.addEventListener("dblclick", start);
    cell.addEventListener("click", (e) => { if ((activeDocument.body.classList.contains("is-mobile"))) start(e); });
  }

  // ------------------------------------------------------------------ index block
  async renderList(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
    const cfg = yamlRecord(source);
    const folder: string = (str(cfg.folder) || str(cfg.path) || this.plugin.settings.elnFolder || "").replace(/\/$/, "");
    const statusFilter: string | undefined = str(cfg.status) || undefined;
    const files = this.plugin.app.vault.getMarkdownFiles().filter((f) => !folder || f.path.startsWith(folder + "/"));
    const rows: Array<{ f: TFile; d: ElnData; calc: ReturnType<typeof calculateEln> }> = [];
    for (const f of files) {
      const txt = await this.plugin.app.vault.cachedRead(f);
      const m = /```eln\s*\n([\s\S]*?)\n```/.exec(txt);
      if (!m) continue;
      try { const d = parseElnYaml(m[1]); if (statusFilter && d.status !== statusFilter) continue; rows.push({ f, d, calc: calculateEln(d) }); } catch { /* skip */ }
    }
    rows.sort((a, b) => (b.d.date ?? "").localeCompare(a.d.date ?? "") || b.f.stat.mtime - a.f.stat.mtime);
    const box = el.createDiv({ cls: "ce-eln ce-eln-list" });
    const head = box.createDiv({ cls: "ce-eln-head" });
    head.createSpan({ cls: "ce-eln-code", text: `Experiments${folder ? " · " + folder : ""}` });
    const nb = head.createEl("button", { text: "+ New experiment" });
    nb.onclick = () => this.plugin.newExperiment(folder || undefined);
    const t = box.createDiv({ cls: "ce-eln-tablewrap" }).createEl("table", { cls: "ce-eln-table" });
    const hr = t.createEl("thead").createEl("tr");
    for (const h of ["Code", "Product", "Project", "Yield", "Status", "Date"]) hr.createEl("th", { text: h });
    const tb = t.createEl("tbody");
    for (const { f, d, calc } of rows) {
      const tr = tb.createEl("tr");
      const a = tr.createEl("td").createEl("a", { cls: "internal-link", text: d.code || f.basename });
      a.onclick = (e) => { e.preventDefault(); void this.plugin.app.workspace.getLeaf(false).openFile(f); };
      const p = calc.products[0];
      const th = tr.createEl("td", { cls: "ce-eln-thumb" });
      if (p?.src.smiles) { try { setSvg(th, this.plugin.svgFor(parseAny(String(p.src.smiles)), { maxHeight: 50, padding: 2 })); } catch { /* */ } }
      tr.createEl("td", { text: d.project ?? "" });
      tr.createEl("td", { text: p?.yieldPct !== null && p?.yieldPct !== undefined && isFinite(p.yieldPct) ? p.yieldPct.toFixed(0) + "%" : "–" });
      tr.createEl("td").createSpan({ cls: `ce-eln-status ce-st-${(d.status ?? "Planned").toLowerCase().replace(/\s/g, "")}`, text: d.status ?? "Planned" });
      tr.createEl("td", { text: d.date ?? "" });
    }
    if (!rows.length) tb.createEl("tr").createEl("td", { attr: { colspan: 6 }, cls: "ce-eln-empty", text: "No experiments found" });
  }
}

const massText = (mg: number | null, unit: string) => (unit === "auto" ? fmtMass(mg) : showMass(mg, unit));
const fromPicked = (c: PickedCompound): Reagent => ({ name: c.name, src: c.src === "Inventory" ? "Inventory" : "Library", smiles: c.smiles || undefined, cas: c.cas, lot: c.lot, mw: c.mw });
/** "THF, 5 mL" → a solvent row */
function solventFrom(text: string): ElnCompound {
  const { name, volume } = splitVolume(text), ml = volume ? parseQty(volume, "volume") : null;
  return { name, role: "solvent", ...(ml !== null ? { volume: ml } : {}) };
}

export type TemplateKind = "simple" | "classic" | "electro" | "legacy";

export function experimentTemplate(code: string, date: string, data: ElnData, sections: string[], kind: TemplateKind = "classic"): string {
  const prod = data.products?.find((p) => p.smiles);
  const charact = prod?.smiles ? characterizationTemplate(String(prod.smiles)) : sections.map((s) => `- **${s}:** `).join("\n");
  const block = "```eln\n" + elnYaml({ code, date, status: "Planned", ...(kind === "electro" ? { type: "electrochemistry", charge_F: 2.0, current_mA: 5, electrolyte: "nBu₄NBF₄", electrolyte_M: 0.05, anode: "graphite", cathode: "graphite" } : {}), ...data }).replace(/\n$/, "") + "\n```";
  const fm = `---\ntags: [experiment]\ndate: ${date}\nproject: ${data.project ?? ""}\nstatus: Planned\n---\n\n`;
  if (kind === "simple") return `${fm}${block}\n\n## Procedure\n1. \n\n## Analytical Data\n${charact}\n\n## Conclusion\n\n`;
  if (kind === "legacy") return `${fm}${block}\n\n## Aim\n\n\n## Procedure\n1.\n\n## Observations\n\n\n## TLC / Work-up\n\n\n## Characterization\n${charact}\n\n## Conclusion\n\n`;
  const hz = suggestHazards({ code, ...data });
  const risks = hz.length ? hz.map((h) => "- " + h.text).join("\n") : "- ";
  const electro = kind === "electro"
    ? "\n- Electrochemical set-up: undivided cell, constant current; electrodes cleaned/polished before use.\n- Power supply / potentiostat: \n- Supporting electrolyte dried under vacuum before use.\n"
    : "";
  return `${fm}${block}

## General Remarks
**Purpose:** 
**Literature:** 
**Risks & quenching:**
${risks}

## Chemicals & Equipment
- Glassware: 
- Inert gas: 
- Anhydrous solvents: ${electro}

## Experimental
**${dateStamp()}**

## Work-up/Purification


## Analytical Data
| ¹H NMR | ¹³C NMR | TLC (SiO₂) | HPLC (RP-C18) | GC |
|---|---|---|---|---|
|  |  |  |  |  |

✓ = analysis done; ✗ = analysis not applicable.

${charact}

## Conclusion

`;
}

/** Folder note: ELN/EXP-001/EXP-001.md, the note named like its folder (same rule as the Folder Notes plugin). */
export function isFolderNote(file: TFile): boolean { return !!file.parent && file.parent.path !== "/" && file.parent.name === file.basename; }
/** Where photos, TLC images and attachments of an experiment go: its own folder, or the shared media folder. */
export function mediaFolderFor(file: TFile, fallback: string): string { return isFolderNote(file) ? file.parent!.path : fallback; }
/** The folder that holds the experiment (for a folder note: the folder around its own folder). */
export function experimentParent(file: TFile): string {
  const p = isFolderNote(file) ? file.parent!.parent : file.parent;
  return !p || p.path === "/" ? "" : p.path;
}

/** New experiment note; with `asFolder` it is a folder note ELN/EXP-001/EXP-001.md. */
export async function createExperimentFile(app: App, folder: string, code: string, content: string, asFolder = false): Promise<TFile> {
  const dir = normalizePath(folder || "/");
  const pre = dir === "/" ? "" : dir + "/";
  if (dir !== "/" && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
  const safe = code.replace(/[\\/:*?"<>|]/g, "-");
  // a folder with this code that has no note yet holds pictures and files that came first: the note goes into it
  const early = app.vault.getAbstractFileByPath(normalizePath(pre + safe));
  if (early instanceof TFolder && !app.vault.getAbstractFileByPath(normalizePath(`${pre}${safe}/${safe}.md`)) && !app.vault.getAbstractFileByPath(normalizePath(`${pre}${safe}.md`))) {
    const waits = `Photos ${safe}`;
    if (app.vault.getAbstractFileByPath(normalizePath(`${pre}${safe}/${waits}.md`))) content = insertInSection(`![[${waits}]]`, "experimental")(content);
    return app.vault.create(normalizePath(`${pre}${safe}/${safe}.md`), content);
  }
  const at = (name: string) => normalizePath(asFolder ? `${pre}${name}/${name}.md` : `${pre}${name}.md`);
  let name = safe, n = 1;
  while (app.vault.getAbstractFileByPath(at(name)) || (asFolder && app.vault.getAbstractFileByPath(normalizePath(pre + name)))) name = `${safe}-${n++}`;
  if (asFolder) await app.vault.createFolder(normalizePath(pre + name)).catch(() => {});
  return app.vault.create(at(name), content);
}

/**
 * Move single-note experiments into their own folders (EXP-001.md → EXP-001/EXP-001.md), with the images and files
 * the note embeds or links when they are not used by another note. Obsidian's own rename keeps every link right.
 */
export async function moveExperimentsToFolders(app: App, folder: string): Promise<{ moved: number; files: number; skipped: number }> {
  const notes = app.vault.getMarkdownFiles().filter((f) => (!folder || f.path.startsWith(folder + "/")) && !isFolderNote(f));
  let moved = 0, files = 0, skipped = 0;
  for (const f of notes) {
    const txt = await app.vault.cachedRead(f);
    if (!/```eln\s*\n/.test(txt)) continue;
    const base = f.parent && f.parent.path !== "/" ? f.parent.path + "/" : "";
    const dir = normalizePath(base + f.basename);
    if (app.vault.getAbstractFileByPath(dir)) { skipped++; continue; }
    await app.vault.createFolder(dir);
    // attachments only this note uses
    const links = app.metadataCache.resolvedLinks;
    for (const target of Object.keys(links[f.path] ?? {})) {
      if (target.endsWith(".md")) continue;
      const users = Object.entries(links).filter(([src, t]) => src !== f.path && t[target]).length;
      const af = app.vault.getAbstractFileByPath(target);
      if (users || !(af instanceof TFile)) continue;
      try { await app.fileManager.renameFile(af, normalizePath(`${dir}/${af.name}`)); files++; } catch { /* leave it */ }
    }
    await app.fileManager.renameFile(f, normalizePath(`${dir}/${f.name}`));
    moved++;
  }
  return { moved, files, skipped };
}

export function nextExperimentCode(app: App, folder: string, prefix: string): string {
  const re = new RegExp(`^${prefix.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")}-?(\\d+)`);
  let max = 0;
  const names: string[] = [];
  for (const f of app.vault.getMarkdownFiles()) {
    if (folder && !f.path.startsWith(folder + "/")) continue;
    const m = re.exec(f.basename);
    if (m) { max = Math.max(max, parseInt(m[1])); names.push(f.basename); }
  }
  return formatCode(max + 1, prefix, names);
}

/** ELN data skeleton from a reaction drawn in the editor. */
export function elnFromDoc(doc: ChemDoc): ElnData {
  const d: ElnData = { reactants: [], products: [] };
  applySchemeToData(d, doc);
  if (d.reactants!.length) d.reactants![0].is_limiting = true;
  return d;
}

// ------------------------------------------------------------------ edit experiments from elsewhere (plans, dashboards)

/** Locate the first ```eln block (line based — never crosses into neighbouring lines; CRLF safe). */
function findEln(txt: string): { lines: string[]; eol: string; start: number; end: number; prefix: string; fence: string; body: string } | null {
  const eol = txt.includes("\r\n") ? "\r\n" : "\n";
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^([ \t]*(?:>[ \t]*)*)(`{3,}|~{3,})eln[ \t]*$/.exec(lines[i]);
    if (!m) continue;
    const prefix = m[1], fence = m[2];
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j].slice(prefix.length).trim();
      if (l.startsWith(fence[0].repeat(fence.length)) && /^(`{3,}|~{3,})$/.test(l)) {
        return { lines, eol, start: i, end: j, prefix, fence, body: lines.slice(i + 1, j).map((x) => (x.startsWith(prefix) ? x.slice(prefix.length) : x)).join("\n") };
      }
    }
    return null;
  }
  return null;
}

/** Read the first ```eln block of a note. */
export async function readEln(app: App, file: TFile): Promise<ElnData | null> {
  const b = findEln(await app.vault.cachedRead(file));
  if (!b) return null;
  try { return parseElnYaml(b.body); } catch { return null; }
}

/** Replace the body of the first ```eln block with `d`. */
function withEln(b: NonNullable<ReturnType<typeof findEln>>, d: ElnData, after: string[] = []): string {
  const body = elnYaml(d).replace(/\n$/, "").split("\n").map((l) => b.prefix + l);
  const out = [...b.lines.slice(0, b.start + 1), ...body, ...b.lines.slice(b.end, b.end + 1), ...after, ...b.lines.slice(b.end + 1)];
  return out.join(b.eol);
}

/** Change the first ```eln block of a note in place (and keep the front-matter status in step). A locked experiment is left alone. */
export async function updateElnInFile(app: App, file: TFile, mut: (d: ElnData) => void, lockCompleted = false): Promise<boolean> {
  let ok = false, status: string | undefined;
  await app.vault.process(file, (txt) => {
    const b = findEln(txt);
    if (!b) return txt;
    let d: ElnData;
    try { d = parseElnYaml(b.body); } catch { return txt; }
    // refuse to write back something that does not look like an ELN block (protects hand-written notes)
    if (!d.reactants && !d.products && !d.code) return txt;
    if (isLocked(d)) { lockedNotice(); return txt; }
    const was = d.status;
    withRefs(d, mut);
    if (d.status && d.status !== was) { const s = d.status; d.status = was; setStatus(d, s, whenNow(), lockCompleted); }
    status = d.status;
    ok = true;
    return reseal(withEln(b, d), txt);
  });
  if (ok && status) await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => { if (fm.status !== undefined || fm.tags !== undefined) fm.status = status; });
  return ok;
}

/** Add to the change log of an experiment, also of a locked one. Only the lock and the log can change here. */
export async function noteInLog(app: App, file: TFile, mut: (d: ElnData) => void): Promise<boolean> {
  let ok = false;
  await app.vault.process(file, (txt) => {
    const b = findEln(txt);
    if (!b) return txt;
    let d: ElnData;
    try { d = parseElnYaml(b.body); } catch { return txt; }
    const x: ElnData = { locked: d.locked, changes: d.changes };
    mut(x);
    if (x.locked === undefined) delete d.locked; else d.locked = x.locked;
    d.changes = x.changes; ok = true;
    if (!isLocked(d)) delete d.seal;
    return reseal(withEln(b, d), txt);
  });
  return ok;
}

/** Draw the open notes again, in reading view and live preview. */
export function redrawNotes(app: App) {
  for (const leaf of app.workspace.getLeavesOfType("markdown")) {
    const l = leaf as unknown as { rebuildView?: () => void; view: { getMode?: () => string; previewMode?: { rerender?: (full: boolean) => void } } };
    if (l.view.getMode?.() === "source" && l.rebuildView) l.rebuildView(); else l.view.previewMode?.rerender?.(true);
  }
}

/** Quick test for menus and commands, without reading the file. */
export function hasExperiment(app: App, file: TFile): boolean {
  return !!app.metadataCache.getFileCache(file)?.sections?.some((x) => x.type === "code");
}
export function toggleLock(app: App, file: TFile, locked: boolean) {
  if (!locked) { void noteInLog(app, file, (d) => lock(d, whenNow())).then(() => { new Notice("Locked"); }); return; }
  new PromptModal(app, "Unlock this experiment", "Reason (kept in the note)", "", async (v) => { await noteInLog(app, file, (d) => unlock(d, whenNow(), v)); new Notice("Unlocked"); }).open();
}

/** Repeat an experiment: same note with a new code, status Planned, results cleared. */
export async function duplicateExperiment(app: App, file: TFile, prefix: string): Promise<TFile> {
  const txt = await app.vault.read(file);
  const d0 = await readEln(app, file);
  const folder = experimentParent(file);
  const pfx = (d0?.code ?? file.basename).replace(/-?\d+[a-z]?$/i, "") || prefix;
  const code = nextExperimentCode(app, folder, pfx);
  const date = isoDate();
  let out = txt;
  const b = findEln(out);
  if (b && d0) {
    const d: ElnData = JSON.parse(JSON.stringify(d0)) as ElnData;
    d.code = code; d.date = date; d.status = "Planned";
    delete d.started; delete d.finished; delete d.locked; delete d.seal; delete d.changes;
    for (const p of d.products ?? []) { delete p.mass_isolated; delete p.mmol_isolated; delete p.yield; }
    out = withEln(b, d, ["", `> Repeat of [[${file.basename}]]`]);
  }
  out = out.replace(/^(#\s.*)$/m, (h) => h.split(file.basename).join(code));
  const f = await createExperimentFile(app, folder, code, out, isFolderNote(file));
  await app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => { fm.status = "Planned"; fm.date = date; });
  return f;
}
