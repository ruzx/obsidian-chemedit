/**
 * Two ways to look at a molecule as a medicinal chemist: the properties of one structure, and a table of
 * analogues with their activity, their efficiency and the same properties side by side.
 *
 * The chemistry is in src/chem/medchem.ts; this file only shows it.
 */

import { App, MarkdownPostProcessorContext, Modal } from "obsidian";
import type ChemEditPlugin from "./main";
import { ChemDoc, isEmpty } from "../chem/model";
import { parseAny } from "../chem/index";
import { MedChemProps, medchemProps, efficiency, LOGP_RMSE, parseAnalogues } from "../chem/medchem";
import { setRich, setSvg } from "../render/dom";
import { errMsg } from "../chem/util";

const num = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "—");

/** The properties of one structure, as a table with the rules underneath. */
export function propsTable(host: HTMLElement, p: MedChemProps) {
  const t = host.createEl("table", { cls: "ce-sent ce-med-table" });
  const body = t.createEl("tbody");
  const row = (name: string, value: string | HTMLElement, hint?: string) => {
    const tr = body.createEl("tr");
    const th = tr.createEl("th", { text: name });
    if (hint) th.title = hint;
    const td = tr.createEl("td", { cls: "ce-sent-result" });
    if (typeof value === "string") td.setText(value); else td.appendChild(value);
  };
  const f = createSpan();
  setRich(f, p.formulaHtml);
  row("Formula", f);
  row("MW", `${num(p.mw, 2)} g/mol`);
  row("Heavy atoms", String(p.heavy));
  row("Polar surface", `${num(p.tpsa)} Å²`, "Ertl 2000, nitrogen and oxygen. Under 90 Å² usually crosses a membrane; under 60–70 Å² is the usual target for the brain.");
  if (Math.abs(p.tpsaSP - p.tpsa) > 0.05) row("Polar surface (with S, P)", `${num(p.tpsaSP)} Å²`);
  row("logP", num(p.logP, 2), `Octanol/water, of the neutral molecule. A rough fit of our own: about ±${LOGP_RMSE} log units.`);
  row("logS", num(p.logS, 2), "log of the solubility in mol/L (ESOL, Delaney 2004). −4 is about 0.1 g/L for a normal drug.");
  row("H-bond donors / acceptors", `${p.hbd} / ${p.hba}`);
  row("Rotatable bonds", String(p.rotb));
  row("Rings (aromatic)", `${p.rings} (${p.aromaticRings})`);
  row("Fraction sp³", num(p.fsp3, 2), "Share of the carbons that are sp³. Higher usually means better solubility and fewer surprises.");
  if (p.stereo) row("Stereocentres", String(p.stereo));
  const acid = p.acids[0], base = p.bases[0];
  if (acid || base) {
    row("Strongest acid", acid ? `${acid.name}, pKa ≈ ${acid.pka}` : "—", "Typical value for the group, not a calculation.");
    row("Strongest base", base ? `${base.name}, pKa ≈ ${base.pka}` : "—", "Typical value for the group, not a calculation.");
    const q = p.chargeAt74;
    row("Charge at pH 7.4", `${q >= 0 ? "+" : ""}${num(q, 2)}`, "From the strongest acid and the strongest base only.");
  }
  const rules = host.createDiv({ cls: "ce-med-rules" });
  for (const r of p.rules) {
    const b = rules.createSpan({ cls: `ce-med-badge ${r.pass ? "is-ok" : "is-no"}` });
    b.setText(`${r.pass ? "✓" : "✗"} ${r.name}`);
    b.title = r.says;
  }
  for (const n of p.notes) host.createDiv({ cls: "ce-lab-muted", text: n });
}

/** ```medchem block: one structure with its properties beside it. */
export function medchemBlock(plugin: ChemEditPlugin, source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
  void ctx;
  let doc: ChemDoc | null = null;
  try { doc = parseAny(source.trim()); }
  catch (e) { el.createDiv({ cls: "chemedit-error" }).setText(`⚠ ${errMsg(e)}`); return; }
  if (!doc || isEmpty(doc)) { el.createDiv({ cls: "chemedit-error" }).setText("Empty structure — put a SMILES or a Molfile in the block."); return; }
  const p = medchemProps(doc);
  if (!p) { el.createDiv({ cls: "chemedit-error" }).setText("Nothing to measure."); return; }
  const wrap = el.createDiv({ cls: "chemedit-block is-left ce-med" });
  const pic = wrap.createDiv({ cls: "ce-med-pic" });
  setSvg(pic, plugin.svgFor(doc, { maxHeight: 200 }));
  propsTable(wrap.createDiv({ cls: "ce-med-side" }), p);
}

/** The properties of the structure in a window of its own. */
export class MedChemModal extends Modal {
  // NB: a Modal already owns `doc` and `win` at run time, so our own fields must be called something else
  constructor(app: App, private structure: ChemDoc, private picture?: string) { super(app); }
  onOpen() {
    this.titleEl.setText("Medicinal-chemistry properties");
    this.modalEl.addClass("ce-med-modal");
    const p = medchemProps(this.structure);
    if (!p) { this.contentEl.createDiv({ cls: "chemedit-error" }).setText("Nothing to measure."); return; }
    const wrap = this.contentEl.createDiv({ cls: "ce-med" });
    if (this.picture) setSvg(wrap.createDiv({ cls: "ce-med-pic" }), this.picture);
    propsTable(wrap.createDiv({ cls: "ce-med-side" }), p);
  }
  onClose() { this.contentEl.empty(); }
}

// ------------------------------------------------------------------ the analogue table

/** ```sar block: analogues side by side, with what they are worth for their size. */
export function sarBlock(plugin: ChemEditPlugin, source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
  void ctx;
  const { rows, sort } = parseAnalogues(source);
  if (!rows.length) {
    el.createDiv({ cls: "chemedit-error" }).setText("Write one compound a line: name | SMILES | activity (for example `A | CC(=O)Oc1ccccc1C(O)=O | 120 nM`).");
    return;
  }
  const made = rows.map((r) => {
    const p = r.doc ? medchemProps(r.doc) : null;
    const eff = p && r.potency ? efficiency(r.potency.molar, p.heavy, p.logP) : null;
    return { r, p, eff };
  });
  if (sort === "potency") made.sort((a, b) => (a.r.potency?.molar ?? Infinity) - (b.r.potency?.molar ?? Infinity));
  else if (sort === "le") made.sort((a, b) => (b.eff?.le ?? -Infinity) - (a.eff?.le ?? -Infinity));
  else if (sort === "lle") made.sort((a, b) => (b.eff?.lle ?? -Infinity) - (a.eff?.lle ?? -Infinity));
  else if (sort === "mw") made.sort((a, b) => (a.p?.mw ?? 0) - (b.p?.mw ?? 0));

  const wrap = el.createDiv({ cls: "chemedit-block is-left ce-sar" });
  const table = wrap.createEl("table", { cls: "ce-sent ce-sar-table" });
  const head = table.createEl("thead").createEl("tr");
  const best = { le: Math.max(...made.map((m) => m.eff?.le ?? -Infinity)), lle: Math.max(...made.map((m) => m.eff?.lle ?? -Infinity)) };
  for (const h of ["", "Name", "Activity", "pIC50", "MW", "logP", "PSA", "HBD/HBA", "LE", "LLE"]) head.createEl("th", { text: h });
  const body = table.createEl("tbody");
  for (const { r, p, eff } of made) {
    const tr = body.createEl("tr");
    const pic = tr.createEl("td", { cls: "ce-sar-pic" });
    if (r.doc) setSvg(pic, plugin.svgFor(r.doc, { maxHeight: 110 }));
    else pic.setText("—");
    const nameTd = tr.createEl("td");
    nameTd.createDiv({ text: r.name });
    if (r.note) nameTd.createDiv({ cls: "ce-lab-muted", text: r.note });
    if (r.error) nameTd.createDiv({ cls: "ce-lab-muted is-error", text: r.error });
    tr.createEl("td", { cls: "ce-sent-result", text: r.potency?.shown ?? "—" });
    tr.createEl("td", { cls: "ce-sent-result", text: eff ? num(eff.p, 2) : "—" });
    tr.createEl("td", { cls: "ce-sent-result", text: p ? num(p.mw, 1) : "—" });
    tr.createEl("td", { cls: "ce-sent-result", text: p ? num(p.logP, 2) : "—" });
    tr.createEl("td", { cls: "ce-sent-result", text: p ? num(p.tpsa, 0) : "—" });
    tr.createEl("td", { cls: "ce-sent-result", text: p ? `${p.hbd}/${p.hba}` : "—" });
    const le = tr.createEl("td", { cls: "ce-sent-result", text: eff ? num(eff.le, 2) : "—" });
    if (eff && eff.le === best.le) le.addClass("ce-med-best");
    const lle = tr.createEl("td", { cls: "ce-sent-result", text: eff ? num(eff.lle, 2) : "—" });
    if (eff && eff.lle === best.lle) lle.addClass("ce-med-best");
  }
  wrap.createDiv({
    cls: "ce-lab-muted",
    text: `LE = 1.37 × pIC50 / heavy atoms (kcal/mol per atom), LLE = pIC50 − logP. The best of each is marked. logP is a rough fit, about ±${LOGP_RMSE}.`,
  });
}

