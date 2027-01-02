/**
 * The mass-cut window: draw a line across the structure, and see what the pieces weigh.
 *
 * The chemistry is in src/chem/masscut.ts. This file is only the window: the picture you cut on, the
 * table of pieces, the spectrum, and the two ways out (copy, or put it in the note).
 */

import { App, Modal, Notice } from "obsidian";
import { ChemDoc } from "../chem/model";
import { expandAbbreviations } from "../chem/abbrev";
import { renderSVG } from "../render/svg";
import { setSvg, setRich } from "../render/dom";
import { CutLine, CutResult, IonMode, IonLine, cutMolecule, ionsFor, massSpectrumSvg, cutTable } from "../chem/masscut";

const BL = 34; // px per bond in the picture, so that px / BL gives the drawing's own units
const SVGNS = "http://www.w3.org/2000/svg";

const MODES: Array<[IonMode, string]> = [
  ["ei", "EI — radical cations (M+•, ±H)"],
  ["esi+", "ESI positive — +H, +Na, +K, +NH₄"],
  ["esi-", "ESI negative — −H, +Cl, +HCO₂"],
];

/** Measured m/z values pasted by the user: "105.07 70", one peak a line, or just numbers. */
function parseMeasured(text: string): Array<{ mz: number; rel?: number }> {
  const out: Array<{ mz: number; rel?: number }> = [];
  for (const line of text.split(/[\n;]+/)) {
    const nums = line.match(/-?\d+(?:\.\d+)?/g);
    if (!nums || !nums.length) continue;
    if (nums.length === 1) out.push({ mz: parseFloat(nums[0]) });
    else for (let i = 0; i + 1 < nums.length; i += 2) out.push({ mz: parseFloat(nums[i]), rel: parseFloat(nums[i + 1]) });
  }
  return out.filter((p) => p.mz > 0).slice(0, 400);
}

export class MassCutModal extends Modal {
  // NB: a Modal already owns `doc` and `win` at run time, so our own fields must be called something else
  private structure: ChemDoc;
  private svg: SVGSVGElement | null = null;
  private overlay: SVGGElement | null = null;
  private cut: CutLine | null = null;
  private drag: { x: number; y: number } | null = null;
  private mode: IonMode = "ei";
  private ppm = 10;
  private measured: Array<{ mz: number; rel?: number }> = [];
  private result: CutResult | null = null;
  private lines: IonLine[] = [];
  private tableEl!: HTMLElement;
  private plotEl!: HTMLElement;
  private hintEl!: HTMLElement;

  constructor(app: App, doc: ChemDoc, private onInsert?: (markdown: string) => void | Promise<void>) {
    super(app);
    this.structure = expandAbbreviations(doc);
  }

  onOpen() {
    this.titleEl.setText("Mass cuts");
    this.modalEl.addClass("ce-cut-modal");
    const pic = this.contentEl.createDiv({ cls: "ce-cut-pic" });
    setSvg(pic, renderSVG(this.structure, { bondLength: BL, padding: 20, color: "currentColor" }));
    this.svg = pic.querySelector("svg");
    if (!this.svg) { this.contentEl.createDiv({ cls: "chemedit-error" }).setText("Nothing to cut."); return; }
    this.overlay = activeDocument.createElementNS(SVGNS, "g");
    this.svg.appendChild(this.overlay);
    this.svg.addEventListener("pointerdown", (e) => {
      const p = this.at(e);
      this.drag = p;
      this.cut = { x1: p.x, y1: p.y, x2: p.x, y2: p.y };
      (e.target as Element).setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    this.svg.addEventListener("pointermove", (e) => {
      if (!this.drag || !this.cut) return;
      const p = this.at(e);
      this.cut = { x1: this.drag.x, y1: this.drag.y, x2: p.x, y2: p.y };
      this.paint();
    });
    const end = () => { if (this.drag) { this.drag = null; this.recalc(); } };
    this.svg.addEventListener("pointerup", end);
    this.svg.addEventListener("pointercancel", end);

    this.hintEl = this.contentEl.createDiv({ cls: "ce-lab-muted ce-cut-hint" });
    this.hintEl.setText("Drag a line across the bonds you want to break.");

    const bar = this.contentEl.createDiv({ cls: "ce-cut-bar" });
    const sel = bar.createEl("select", { cls: "dropdown" });
    for (const [v, name] of MODES) sel.createEl("option", { value: v, text: name });
    sel.value = this.mode;
    sel.onchange = () => { this.mode = sel.value as IonMode; this.recalc(); };
    const ppm = bar.createEl("input", { cls: "ce-cut-ppm", attr: { type: "number", min: "1", max: "200", step: "1", "aria-label": "Tolerance in ppm" } });
    ppm.value = String(this.ppm);
    ppm.onchange = () => { this.ppm = Math.max(1, Math.min(200, parseFloat(ppm.value) || 10)); this.recalc(); };
    bar.createSpan({ cls: "ce-lab-muted", text: "ppm" });
    const clear = bar.createEl("button", { text: "Clear cut" });
    clear.onclick = () => { this.cut = null; this.result = null; this.lines = []; this.paint(); this.recalc(); };

    const meas = this.contentEl.createEl("textarea", { cls: "ce-cut-measured", attr: { rows: "2", placeholder: "Measured m/z, one a line (\"105.0699 100\" for m/z and height). Matched peaks turn green." } });
    meas.oninput = () => { this.measured = parseMeasured(meas.value); this.draw(); };

    this.plotEl = this.contentEl.createDiv({ cls: "ce-cut-plot" });
    this.tableEl = this.contentEl.createDiv({ cls: "ce-cut-table" });

    const foot = this.contentEl.createDiv({ cls: "ce-3d-foot" });
    foot.createSpan({ cls: "ce-lab-muted", text: "The pieces are what you cut, drawn at the same height. Real intensities are not predicted." });
    const copy = foot.createEl("button", { text: "Copy table" });
    copy.onclick = async () => {
      if (!this.result) { new Notice("Draw a cut first."); return; }
      await navigator.clipboard.writeText(cutTable(this.result, this.lines));
      new Notice("Table copied");
    };
    if (this.onInsert) {
      const ins = foot.createEl("button", { cls: "mod-cta", text: "Insert into the note" });
      ins.onclick = async () => {
        if (!this.result) { new Notice("Draw a cut first."); return; }
        await this.onInsert!(cutTable(this.result, this.lines));
        this.close();
      };
    }
    this.recalc();
  }

  /** Where a mouse event is, in the units of the drawing. */
  private at(e: PointerEvent): { x: number; y: number } {
    const svg = this.svg!;
    const box = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const x = vb.x + ((e.clientX - box.left) / (box.width || 1)) * vb.width;
    const y = vb.y + ((e.clientY - box.top) / (box.height || 1)) * vb.height;
    return { x: x / BL, y: y / BL };
  }

  /** The cut line and a mark on every bond it breaks. */
  private paint() {
    const g = this.overlay;
    if (!g) return;
    while (g.firstChild) g.removeChild(g.firstChild);
    if (!this.cut) return;
    const c = this.cut;
    const line = activeDocument.createElementNS(SVGNS, "line");
    line.setAttribute("x1", String(c.x1 * BL)); line.setAttribute("y1", String(c.y1 * BL));
    line.setAttribute("x2", String(c.x2 * BL)); line.setAttribute("y2", String(c.y2 * BL));
    line.setAttribute("stroke", "#e5484d");
    line.setAttribute("stroke-width", "2");
    line.setAttribute("stroke-dasharray", "6 4");
    line.setAttribute("stroke-linecap", "round");
    g.appendChild(line);
    // a circle where the line meets each bond it cuts
    const at = new Map(this.structure.atoms.map((a) => [a.id, a]));
    for (const b of this.structure.bonds) {
      const A = at.get(b.a), B = at.get(b.b);
      if (!A || !B) continue;
      const hit = meet(A.x, A.y, B.x, B.y, c.x1, c.y1, c.x2, c.y2);
      if (!hit) continue;
      const dot = activeDocument.createElementNS(SVGNS, "circle");
      dot.setAttribute("cx", String(hit.x * BL)); dot.setAttribute("cy", String(hit.y * BL));
      dot.setAttribute("r", "5");
      dot.setAttribute("fill", "none");
      dot.setAttribute("stroke", "#e5484d");
      dot.setAttribute("stroke-width", "2");
      g.appendChild(dot);
    }
  }

  private recalc() {
    this.result = this.cut ? cutMolecule(this.structure, this.cut) : null;
    this.lines = this.result ? ionsFor(this.result, { mode: this.mode }) : [];
    this.paint();
    this.draw();
  }

  private draw() {
    const r = this.result;
    this.plotEl.empty();
    this.tableEl.empty();
    if (!r) { this.hintEl.setText("Drag a line across the bonds you want to break."); return; }
    this.hintEl.setText(
      r.bonds.length
        ? `${r.bonds.length} bond${r.bonds.length === 1 ? "" : "s"} cut, ${r.pieces.length} piece${r.pieces.length === 1 ? "" : "s"}. ${r.notes.join(" ")}`
        : "The line crosses no bond — try again across a bond.",
    );
    if (!this.lines.length) return;
    setSvg(this.plotEl, massSpectrumSvg(this.lines, {
      width: 600, height: 300, measured: this.measured, ppm: this.ppm,
      dark: activeDocument.body.hasClass("theme-dark"),
    }));
    const table = this.tableEl.createEl("table", { cls: "ce-sent" });
    const head = table.createEl("thead").createEl("tr");
    for (const h of ["Piece", "Formula", "Exact mass", "Ion", "m/z", "Measured"]) head.createEl("th", { text: h });
    const body = table.createEl("tbody");
    for (const l of this.lines) {
      const piece = l.piece >= 0 ? r.pieces[l.piece] : r.whole;
      const tr = body.createEl("tr");
      tr.createEl("td", { text: l.piece >= 0 ? String(l.piece + 1) : "whole" });
      setRich(tr.createEl("td"), piece.formulaHtml);
      tr.createEl("td", { cls: "ce-sent-result", text: piece.exactMass.toFixed(4) });
      tr.createEl("td", { text: l.label });
      tr.createEl("td", { cls: "ce-sent-result", text: l.mz.toFixed(4) });
      const hit = this.measured
        .map((m) => ({ m, err: ((m.mz - nearest(l, m.mz)) / l.mz) * 1e6 }))
        .filter((h) => Math.abs(h.err) <= this.ppm)
        .sort((a, b) => Math.abs(a.err) - Math.abs(b.err))[0];
      const td = tr.createEl("td", { cls: "ce-sent-result" });
      if (hit) { td.setText(`${hit.m.mz.toFixed(4)} (${hit.err >= 0 ? "+" : ""}${hit.err.toFixed(1)} ppm)`); td.addClass("ce-eln-seal"); }
      else td.setText("—");
    }
  }

  onClose() { this.contentEl.empty(); }
}

/** Where two segments meet, or null. */
function meet(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): { x: number; y: number } | null {
  const r = { x: bx - ax, y: by - ay }, s = { x: dx - cx, y: dy - cy };
  const den = r.x * s.y - r.y * s.x;
  if (!den) return null;
  const t = ((cx - ax) * s.y - (cy - ay) * s.x) / den;
  const u = ((cx - ax) * r.y - (cy - ay) * r.x) / den;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  return { x: ax + t * r.x, y: ay + t * r.y };
}

/** The line of an ion's isotope pattern that is nearest a measured value. */
function nearest(l: IonLine, mz: number): number {
  let best = l.mz, d = Infinity;
  for (const p of l.pattern) { const e = Math.abs(p.mz - mz); if (e < d) { d = e; best = p.mz; } }
  return best;
}
