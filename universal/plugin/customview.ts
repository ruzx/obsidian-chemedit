// Draws a ```chem-calc block with type: custom — your own calculator. Boxes at the top, your formulas below,
// results as tiles. "Edit formulas" shows the lines and lets you add boxes; everything is stored in the block.

import { Menu, Notice, setIcon } from "obsidian";
import type ChemEditPlugin from "./main";
import { CustomDef, inputsOf, isName, runCustom, BLANK_CUSTOM } from "../chem/customcalc";
import { saveMyCalc } from "./mycalcs";
import { str } from "../chem/util";

const HELP = "One step per line, for example  n = m / M -> mmol\n" +
  "• -> gives the unit of the answer (mmol, mL, %, kJ/mol …).\n" +
  "• ± after a value, or 2.245(5), carries the error through every step.\n" +
  "• A line that starts with # is a note.\n" +
  "• Constants: R, N_A, k_B, F, h, c, e, g.";

export class CustomCalcView {
  constructor(private d: CustomDef, private save: () => void, private plugin: ChemEditPlugin) {}

  /** Everything the Copy button puts on the clipboard (pastes into Excel). */
  private copyText(): string {
    const out = runCustom(this.d);
    const lines = [str(this.d.title) || "My calculator", "", "Input\tValue\tUnit"];
    for (const i of inputsOf(this.d)) lines.push(`${str(i.l) || i.k}\t${str(i.v)}\t${str(i.u)}`);
    lines.push("", "Result\tValue\tUnit");
    for (const t of out.tiles) lines.push(`${t.label}\t${t.text}\t${t.unit}`);
    lines.push("", "Steps");
    for (const r of out.rows) lines.push(r.kind === "comment" ? `# ${str(r.text)}` : `${str(r.name) || ""}\t${str(r.text)}\t${str(r.unit)}`);
    return lines.join("\n");
  }

  render(box: HTMLElement): void {
    box.addClass("ce-calc-custom");
    const draw = () => { box.empty(); this.body(box, draw); };
    draw();
  }

  private body(box: HTMLElement, draw: () => void): void {
    const d = this.d;
    const editing = d.edit === true;
    const out = runCustom(d);

    // ---- header: title, menu
    const h = box.createDiv({ cls: "ce-calc-head" });
    setIcon(h.createSpan({ cls: "ce-calc-icon" }), str(d.icon) || "calculator");
    const tw = h.createDiv({ cls: "ce-calc-titles" });
    const ti = tw.createEl("input", { type: "text", cls: "ce-calc-title", value: str(d.title), attr: { placeholder: "My calculator", "aria-label": "Title" } });
    ti.onchange = () => { const v = ti.value.trim(); if (v) d.title = v; else delete d.title; this.save(); };
    if (editing) {
      const de = tw.createEl("input", { type: "text", cls: "ce-calc-desc-in", value: str(d.desc), attr: { placeholder: "What it is for (one line)", "aria-label": "Description" } });
      de.onchange = () => { const v = de.value.trim(); if (v) d.desc = v; else delete d.desc; this.save(); };
    } else if (str(d.desc)) tw.createDiv({ cls: "ce-calc-sub", text: str(d.desc) });
    const act = h.createDiv({ cls: "ce-calc-actions" });
    const eb = act.createEl("button", { cls: "clickable-icon", attr: { "aria-label": editing ? "Done" : "Edit formulas" } });
    setIcon(eb, editing ? "check" : "pencil");
    eb.onclick = () => { if (editing) delete d.edit; else d.edit = true; this.save(); draw(); };
    const cb = act.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Copy (Excel)" } });
    setIcon(cb, "copy");
    cb.onclick = () => { void navigator.clipboard.writeText(this.copyText()).then(() => new Notice("Copied — paste into Excel")); };
    const mb = act.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "More" } });
    setIcon(mb, "more-vertical");
    mb.onclick = (e) => {
      const m = new Menu();
      m.addItem((i) => i.setTitle("Save to my calculators").setIcon("save").onClick(() => { void saveMyCalc(this.plugin, d); }));
      m.addItem((i) => i.setTitle("Start from an empty one").setIcon("file-plus").onClick(() => {
        for (const k of Object.keys(d)) delete d[k];
        Object.assign(d, JSON.parse(JSON.stringify(BLANK_CUSTOM)) as CustomDef, { edit: true });
        this.save(); draw();
      }));
      m.addItem((i) => i.setTitle("Help with the formulas").setIcon("help-circle").onClick(() => { new Notice(HELP, 15000); }));
      m.showAtMouseEvent(e);
    };

    // ---- input boxes
    const inputs = inputsOf(d);
    const grid = box.createDiv({ cls: "ce-calc-fields" });
    for (const i of inputs) {
      const w = grid.createDiv({ cls: "ce-calc-field" + (i.t === "text" ? " is-wide" : "") });
      const lab = w.createDiv({ cls: "ce-calc-fl" });
      lab.createSpan({ text: str(i.l) || i.k });
      if (i.u) lab.createSpan({ cls: "ce-calc-fu", text: str(i.u) });
      const inp = w.createEl("input", { type: "text", cls: "ce-calc-in" + (i.t === "text" ? "" : " is-num"), value: str(i.v), attr: { placeholder: str(i.ph) || (i.t === "text" ? "" : "–"), "aria-label": str(i.l) || i.k } });
      const set = () => { const v = inp.value.trim(); if (!v) delete i.v; else { const num = Number(v.replace(",", ".")); i.v = i.t !== "text" && isFinite(num) && v === String(num) ? num : v; } };
      inp.oninput = () => { set(); paint(); };
      inp.onchange = () => { set(); this.save(); };
      inp.onkeydown = (e) => { if (e.key === "Enter") inp.blur(); };
      if (editing) {
        const row = w.createDiv({ cls: "ce-calc-editrow" });
        const nm = row.createEl("input", { type: "text", cls: "ce-calc-name", value: i.k, attr: { placeholder: "name", "aria-label": "Name in the formulas" } });
        nm.onchange = () => {
          const v = nm.value.trim();
          if (!isName(v)) { new Notice("A name starts with a letter and has no spaces."); nm.value = i.k; return; }
          i.k = v; this.save(); draw();
        };
        const ul = row.createEl("input", { type: "text", cls: "ce-calc-unit", value: str(i.u), attr: { placeholder: "unit", "aria-label": "Unit" } });
        ul.onchange = () => { const v = ul.value.trim(); if (v) i.u = v; else delete i.u; this.save(); paint(); };
        const ll = row.createEl("input", { type: "text", cls: "ce-calc-label", value: str(i.l), attr: { placeholder: "label", "aria-label": "Label" } });
        ll.onchange = () => { const v = ll.value.trim(); if (v) i.l = v; else delete i.l; this.save(); draw(); };
        const del = row.createEl("button", { cls: "clickable-icon ce-calc-del", attr: { "aria-label": "Remove this box" } });
        setIcon(del, "x");
        del.onclick = () => { d.inputs = inputs.filter((x) => x !== i); this.save(); draw(); };
      }
    }
    if (editing) {
      const add = grid.createDiv({ cls: "ce-calc-field" }).createEl("button", { cls: "ce-calc-add", text: "+ Box" });
      add.onclick = () => {
        const used = new Set(inputs.map((x) => x.k));
        let k = "x"; for (const c of "xyzabcdefghijklmnopqrstuvw") if (!used.has(c)) { k = c; break; }
        d.inputs = [...inputs, { k, l: "", u: "", v: "" }];
        this.save(); draw();
      };
    }

    // ---- formulas
    if (editing) {
      const fs = box.createDiv({ cls: "ce-calc-formulas" });
      fs.createDiv({ cls: "ce-calc-th" }).createSpan({ text: "Formulas" });
      const ta = fs.createEl("textarea", { cls: "ce-calc-lines", attr: { rows: String(Math.max(3, str(d.lines).split("\n").length + 1)), spellcheck: "false", "aria-label": "Formulas" } });
      ta.value = str(d.lines);
      ta.oninput = () => { d.lines = ta.value; paint(); };
      ta.onchange = () => { d.lines = ta.value; this.save(); draw(); };
      fs.createDiv({ cls: "ce-calc-hint", text: HELP.split("\n")[0] });
    }

    // ---- results and steps
    const resEl = box.createDiv({ cls: "ce-calc-results" });
    const noteEl = box.createDiv({ cls: "ce-calc-notes" });
    const stepWrap = box.createDiv({ cls: "ce-calc-steps" });

    const paint = () => {
      const o = runCustom(this.d);
      resEl.empty(); noteEl.empty(); stepWrap.empty();
      for (const t of o.tiles) {
        const tile = resEl.createDiv({ cls: "ce-calc-tile" + (t === o.tiles[0] ? " is-hero" : "") + (t.grade ? ` is-${t.grade}` : "") });
        tile.createDiv({ cls: "ce-calc-tl", text: t.label });
        const val = tile.createDiv({ cls: "ce-calc-tv" });
        val.createSpan({ text: t.text });
        if (t.unit) val.createSpan({ cls: "ce-calc-tu", text: " " + t.unit });
        if (t.rel) tile.createDiv({ cls: "ce-calc-trel", text: "± " + t.rel });
      }
      if (o.problem) noteEl.createDiv({ cls: "ce-calc-problem", text: "⚠ " + o.problem });
      else if (o.missing.length) noteEl.createDiv({ cls: "ce-calc-note", text: `ⓘ Fill in: ${o.missing.map((k) => str(inputsOf(this.d).find((i) => i.k === k)?.l) || k).join(", ")}` });
      // steps: every formula line with its value
      const det = stepWrap.createEl("details", { cls: "ce-calc-stepbox" });
      if (this.d.steps === true) det.setAttr("open", "");
      det.createEl("summary", { text: "Steps" });
      det.ontoggle = () => { if (det.hasAttribute("open")) this.d.steps = true; else delete this.d.steps; };
      const table = det.createEl("table", { cls: "ce-units" });
      const src = str(this.d.lines).split("\n");
      for (const r of o.rows) {
        const tr = table.createEl("tr");
        if (r.kind === "comment") { tr.createEl("td", { cls: "ce-units-note", text: str(r.text), attr: { colspan: "2" } }); continue; }
        tr.createEl("td", { cls: "ce-units-in", text: (src[r.line - 1] ?? "").trim() });
        const td = tr.createEl("td", { cls: r.kind === "error" ? "ce-units-err" : "ce-units-out", text: r.kind === "error" ? (o.missing.length ? "waiting for a value" : r.error ?? "?") : `${str(r.text)} ${str(r.unit)}`.trim() });
        if (r.rel) td.createSpan({ cls: "ce-units-rel", text: ` (${r.rel})` });
      }
      if (!o.rows.length) det.createDiv({ cls: "ce-calc-hint", text: "No formulas yet — tap the pencil and write one, for example  n = m / M -> mmol" });
      // which results are shown as tiles
      if (this.d.edit === true) {
        const names = o.rows.filter((r) => r.kind === "result" && r.name).map((r) => r.name!);
        if (names.length) {
          const pick = det.createDiv({ cls: "ce-calc-showpick" });
          pick.createSpan({ cls: "ce-calc-hint", text: "Show as tiles:" });
          for (const nm of names) {
            const on = (Array.isArray(this.d.show) ? this.d.show : []).includes(nm);
            const b = pick.createEl("button", { cls: "ce-calc-chip" + (on ? " is-on" : ""), text: nm });
            b.onclick = () => {
              const list = (Array.isArray(this.d.show) ? this.d.show : []).filter((x) => names.includes(str(x)));
              this.d.show = on ? list.filter((x) => x !== nm) : [...list, nm];
              if (!this.d.show.length) delete this.d.show;
              this.save(); draw();
            };
          }
        }
      }
    };
    paint();
    void out;
  }
}
