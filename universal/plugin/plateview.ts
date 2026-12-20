// Simple HTE plate planner (```chem-calc  type: hte, default view).
// Three steps, in the order a chemist works: what varies (rows x columns),
// what is in every well, then the plate itself and the dispense list.
// The full planner (prep step, Bayesian suggestions, timepoints) is still there
// behind "Advanced planner".

import { Notice, setIcon } from "obsidian";
import type ChemEditPlugin from "./main";
import { HteData, HFactor, HLevel, HRun, lvl, recipe, Line } from "../chem/hte";
import { mwOf, fmtNum } from "./calcview";
import { str, num } from "../chem/util";

const heat = (y: number) => { const t = Math.max(0, Math.min(1, y / 100)); const h = 5 + t * 125; return `hsl(${h} 70% ${48 - t * 6}%)`; };
const letter = (i: number) => String.fromCharCode(65 + i);
const keyOf = (f: Record<string, string>) => Object.keys(f).sort().map((k) => k + "=" + f[k]).join("|");

export class PlateView {
  private d: HteData;
  private box!: HTMLElement;
  private paste = false;

  constructor(raw: object, private save: () => void, _uiKey: string, private plugin?: ChemEditPlugin, private onAdvanced?: () => void) {
    this.d = raw as HteData;
    const d = this.d;
    d.type = "hte";
    d.fixed = d.fixed ?? [];
    d.runs = d.runs ?? [];
    d.factors = d.factors ?? [];
    if (!d.factors.length) d.factors.push({ name: "", levels: [{ name: "" }, { name: "" }] });
    if (d.factors.length < 2) d.factors.push({ name: "", levels: [{ name: "" }] });
  }

  private rows = () => this.d.factors![0];
  private cols = () => this.d.factors![1];
  private using = (fn: string | null, ln: string | null) => {
    const runs = (this.d.runs ?? []).filter((r) => !r.skip);
    return fn ? runs.filter((r) => r.f[fn] === ln).length : runs.length;
  };
  private recipeFor = (f: Record<string, string>) => recipe(this.d, f, mwOf, this.using);

  /** rebuild the well list from the two factors, keeping any results already recorded */
  private syncRuns() {
    const d = this.d;
    const old = new Map<string, HRun>();
    for (const r of d.runs ?? []) old.set(keyOf(r.f), r);
    const R = this.rows().levels.map(lvl), C = this.cols().levels.map(lvl);
    const rn = this.rows().name || "rows", cn = this.cols().name || "columns";
    const runs: HRun[] = [];
    R.forEach((rl, i) => C.forEach((cl, j) => {
      const f: Record<string, string> = { [rn]: rl.name, [cn]: cl.name };
      const prev = old.get(keyOf(f));
      runs.push({ well: letter(i) + (j + 1), batch: 1, f, ...(prev ? { yield: prev.yield ?? null, note: prev.note, skip: prev.skip } : { yield: null }) });
    }));
    d.runs = runs;
    const n = runs.length;
    d.plate = String(n <= 4 ? 4 : n <= 6 ? 6 : n <= 8 ? 8 : n <= 12 ? 12 : n <= 24 ? 24 : n <= 48 ? 48 : 96);
  }

  private redraw() { const b = this.box; b.empty(); this.draw(b); }
  private commit() { this.syncRuns(); this.save(); this.redraw(); }

  render(box: HTMLElement) { this.box = box; this.syncRuns(); this.draw(box); }

  // ---------- small helpers ----------
  private field(parent: HTMLElement, label: string, value: string, ph: string, onSet: (v: string) => void, cls = "") {
    const w = parent.createDiv({ cls: "ce-pl-field " + cls });
    w.createEl("label", { text: label });
    const i = w.createEl("input", { type: "text", value, attr: { placeholder: ph } });
    i.onchange = () => { onSet(i.value.trim()); this.commit(); };
    return i;
  }

  private step(parent: HTMLElement, n: string, title: string, hint: string) {
    const s = parent.createDiv({ cls: "ce-pl-step" });
    const h = s.createDiv({ cls: "ce-pl-steph" });
    h.createSpan({ cls: "ce-pl-num", text: n });
    h.createSpan({ cls: "ce-pl-title", text: title });
    h.createSpan({ cls: "ce-pl-hint", text: hint });
    return s.createDiv({ cls: "ce-pl-stepb" });
  }

  // ---------- step 1: what varies ----------
  private axis(parent: HTMLElement, fac: HFactor, which: "rows" | "columns") {
    const wrap = parent.createDiv({ cls: "ce-pl-axis" });
    const head = wrap.createDiv({ cls: "ce-pl-axish" });
    head.createSpan({ cls: "ce-pl-axisl", text: which === "rows" ? "Down the plate (A, B, C…)" : "Across the plate (1, 2, 3…)" });
    const ni = head.createEl("input", { type: "text", cls: "ce-pl-axisname", value: fac.name, attr: { placeholder: which === "rows" ? "e.g. Catalyst" : "e.g. Base" } });
    ni.onchange = () => { fac.name = ni.value.trim(); this.commit(); };

    const list = wrap.createDiv({ cls: "ce-pl-levels" });
    fac.levels.map(lvl).forEach((L, i) => {
      const row = list.createDiv({ cls: "ce-pl-level" });
      row.createSpan({ cls: "ce-pl-tag", text: which === "rows" ? letter(i) : String(i + 1) });
      const n = row.createEl("input", { type: "text", value: L.name, attr: { placeholder: "name" } });
      n.onchange = () => { L.name = n.value.trim(); fac.levels[i] = L; this.commit(); };
      const eq = row.createEl("input", { type: "number", cls: "ce-pl-num-in", value: L.eq != null ? String(L.eq) : "", attr: { placeholder: "eq", step: "0.01" } });
      eq.onchange = () => { const v = parseFloat(eq.value); if (isFinite(v)) L.eq = v; else delete L.eq; fac.levels[i] = L; this.commit(); };
      const mw = row.createEl("input", { type: "number", cls: "ce-pl-num-in", value: L.mw != null ? String(L.mw) : "", attr: { placeholder: "M (g/mol)", step: "0.01" } });
      mw.onchange = () => { const v = parseFloat(mw.value); if (isFinite(v)) L.mw = v; else delete L.mw; fac.levels[i] = L; this.commit(); };
      const del = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Remove" } });
      setIcon(del, "trash-2");
      del.onclick = () => { if (fac.levels.length <= 1) { new Notice("Keep at least one"); return; } fac.levels.splice(i, 1); this.commit(); };
    });
    const add = wrap.createEl("button", { cls: "ce-pl-add", text: "+ Add" });
    add.onclick = () => { fac.levels.push({ name: "" } as HLevel); this.commit(); };
  }

  // ---------- step 2: in every well ----------
  private fixedTable(parent: HTMLElement) {
    const d = this.d;
    const t = parent.createDiv({ cls: "ce-pl-tablewrap" }).createEl("table", { cls: "ce-pl-table" });
    const hr = t.createEl("thead").createEl("tr");
    for (const h of ["Reagent", "eq", "M (g/mol)", "Limiting", ""]) hr.createEl("th", { text: h });
    const tb = t.createEl("tbody");
    (d.fixed ?? []).forEach((c, i) => {
      const r = tb.createEl("tr");
      const n = r.createEl("td").createEl("input", { type: "text", value: c.name, attr: { placeholder: "name" } });
      n.onchange = () => { c.name = n.value.trim(); this.commit(); };
      const eq = r.createEl("td").createEl("input", { type: "number", cls: "ce-pl-num-in", value: c.eq != null ? String(c.eq) : "", attr: { step: "0.01", placeholder: "1" } });
      eq.onchange = () => { const v = parseFloat(eq.value); if (isFinite(v)) c.eq = v; else delete c.eq; this.commit(); };
      const mw = r.createEl("td").createEl("input", { type: "number", cls: "ce-pl-num-in", value: c.mw != null ? String(c.mw) : "", attr: { step: "0.01" } });
      mw.onchange = () => { const v = parseFloat(mw.value); if (isFinite(v)) c.mw = v; else delete c.mw; this.commit(); };
      const lim = r.createEl("td").createEl("input", { type: "checkbox" });
      lim.checked = !!c.limiting;
      lim.onchange = () => { for (const o of d.fixed ?? []) delete o.limiting; if (lim.checked) c.limiting = true; this.commit(); };
      const del = r.createEl("td").createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Remove" } });
      setIcon(del, "trash-2");
      del.onclick = () => { d.fixed!.splice(i, 1); this.commit(); };
    });
    const add = parent.createEl("button", { cls: "ce-pl-add", text: "+ Add reagent" });
    add.onclick = () => { d.fixed!.push({ name: "", eq: 1 }); this.commit(); };
  }

  private conditions(parent: HTMLElement) {
    const d = this.d;
    const g = parent.createDiv({ cls: "ce-pl-cond" });
    this.field(g, "Scale per well (mmol)", d.scale_mmol != null ? String(d.scale_mmol) : "", "0.05", (v) => { const n = parseFloat(v); if (isFinite(n)) d.scale_mmol = n; });
    this.field(g, "Volume per well (µL)", d.volume_ul != null ? String(d.volume_ul) : "", "250", (v) => { const n = parseFloat(v); if (isFinite(n)) d.volume_ul = n; });
    this.field(g, "Solvent", str(d.solvent), "e.g. THF", (v) => { d.solvent = v; });
    this.field(g, "Temperature", str(d.temperature), "e.g. 60 °C", (v) => { d.temperature = v; });
    this.field(g, "Time", str(d.time), "e.g. 16 h", (v) => { d.time = v; });
    this.field(g, "Extra to make (%)", d.overage_percent != null ? String(d.overage_percent) : "", "10", (v) => { const n = parseFloat(v); if (isFinite(n)) d.overage_percent = n; });
  }

  // ---------- step 3: the plate ----------
  private plate(parent: HTMLElement) {
    const d = this.d;
    const R = this.rows().levels.map(lvl), C = this.cols().levels.map(lvl);
    const rn = this.rows().name || "rows", cn = this.cols().name || "columns";
    const byKey = new Map<string, HRun>();
    for (const r of d.runs ?? []) byKey.set(keyOf(r.f), r);

    const t = parent.createDiv({ cls: "ce-pl-tablewrap" }).createEl("table", { cls: "ce-pl-plate" });
    const hr = t.createEl("thead").createEl("tr");
    hr.createEl("th", { cls: "ce-pl-corner", text: `${rn} \\ ${cn}` });
    C.forEach((cl, j) => hr.createEl("th", { text: `${j + 1} · ${cl.name || "—"}` }));
    const tb = t.createEl("tbody");
    R.forEach((rl, i) => {
      const tr = tb.createEl("tr");
      tr.createEl("th", { cls: "ce-pl-rowh", text: `${letter(i)} · ${rl.name || "—"}` });
      C.forEach((cl) => {
        const f: Record<string, string> = { [rn]: rl.name, [cn]: cl.name };
        const run = byKey.get(keyOf(f));
        const td = tr.createEl("td", { cls: "ce-pl-well" });
        const y = run?.yield;
        if (run?.skip) td.addClass("is-skip");
        if (typeof y === "number") { td.style.background = heat(y); td.addClass("is-filled"); }
        const inp = td.createEl("input", { type: "number", cls: "ce-pl-yield", value: typeof y === "number" ? String(y) : "", attr: { placeholder: "%", step: "0.1", "aria-label": `${rl.name} / ${cl.name}` } });
        inp.onchange = () => { if (!run) return; const v = parseFloat(inp.value); run.yield = isFinite(v) ? v : null; this.save(); this.redraw(); };
      });
    });

    const best = (d.runs ?? []).filter((r) => typeof r.yield === "number").sort((a, b) => (b.yield ?? 0) - (a.yield ?? 0))[0];
    const foot = parent.createDiv({ cls: "ce-pl-foot" });
    if (best) foot.createSpan({ cls: "ce-pl-best", text: `Best so far: ${fmtNum(best.yield ?? 0, 1)}% — ${Object.values(best.f).filter(Boolean).join(" + ")}` });
    const pb = foot.createEl("button", { cls: "ce-pl-add", text: this.paste ? "Close paste box" : "Paste results" });
    pb.onclick = () => { this.paste = !this.paste; this.redraw(); };
    if (this.paste) {
      const box = parent.createDiv({ cls: "ce-pl-paste" });
      box.createDiv({ cls: "ce-pl-hint", text: "Paste a block of numbers from Excel, one row per plate row, in the same order as the table." });
      const ta = box.createEl("textarea", { attr: { rows: String(Math.max(3, R.length)), placeholder: "72\t65\t41\n80\t58\t12" } });
      const go = box.createEl("button", { cls: "mod-cta", text: "Fill the plate" });
      go.onclick = () => {
        const grid = ta.value.trim().split(/\r?\n/).map((l) => l.split(/[\t,;]|\s{2,}/).map((x) => parseFloat(x.replace("%", "").replace(",", "."))));
        let n = 0;
        R.forEach((rl, i) => C.forEach((cl, j) => {
          const v = grid[i]?.[j];
          const run = byKey.get(keyOf({ [rn]: rl.name, [cn]: cl.name }));
          if (run && isFinite(v)) { run.yield = v; n++; }
        }));
        this.paste = false; this.save(); this.redraw();
        new Notice(n ? `Filled ${n} wells` : "Nothing to read in that block");
      };
    }
  }

  // ---------- step 4: dispense list ----------
  private dispense(parent: HTMLElement) {
    const d = this.d;
    const wells = (d.runs ?? []).filter((r) => !r.skip);
    const over = 1 + (num(d.overage_percent) ?? 10) / 100;
    const agg = new Map<string, { name: string; mg: number | null; ul: number | null; n: number; how: string; warn?: string }>();
    let solvent = 0;
    const warn = new Set<string>();
    for (const r of wells) {
      const rc = this.recipeFor(r.f);
      for (const w of rc.warnings) warn.add(w);
      if (rc.solventUl != null) solvent += rc.solventUl;
      for (const ln of rc.lines as Line[]) {
        const e = agg.get(ln.name) ?? { name: ln.name, mg: null, ul: null, n: 0, how: ln.how, warn: ln.warn };
        if (ln.mg != null) e.mg = (e.mg ?? 0) + ln.mg;
        if (ln.ul != null) e.ul = (e.ul ?? 0) + ln.ul;
        e.n++;
        agg.set(ln.name, e);
      }
    }
    if (!wells.length || !agg.size) { parent.createDiv({ cls: "ce-pl-hint", text: "Fill in the reagents above and the amounts appear here." }); return; }

    const t = parent.createDiv({ cls: "ce-pl-tablewrap" }).createEl("table", { cls: "ce-pl-table" });
    const hr = t.createEl("thead").createEl("tr");
    for (const h of ["Component", "Wells", "Per well", `Make up (+${Math.round((over - 1) * 100)}%)`, "How"]) hr.createEl("th", { text: h });
    const tb = t.createEl("tbody");
    const amount = (mg: number | null, ul: number | null) => [mg != null ? `${fmtNum(mg, 2)} mg` : "", ul != null ? `${fmtNum(ul, 1)} µL` : ""].filter(Boolean).join(" / ") || "—";
    for (const e of agg.values()) {
      const tr = tb.createEl("tr");
      tr.createEl("td", { text: e.name });
      tr.createEl("td", { text: String(e.n) });
      tr.createEl("td", { text: amount(e.mg != null ? e.mg / e.n : null, e.ul != null ? e.ul / e.n : null) });
      tr.createEl("td", { text: amount(e.mg != null ? e.mg * over : null, e.ul != null ? e.ul * over : null) });
      tr.createEl("td", { cls: "ce-pl-how", text: e.warn ? `${e.how} — ${e.warn}` : e.how });
    }
    if (solvent > 0) {
      const tr = tb.createEl("tr");
      tr.createEl("td", { text: str(d.solvent) || "Solvent" });
      tr.createEl("td", { text: String(wells.length) });
      tr.createEl("td", { text: `${fmtNum(solvent / wells.length, 1)} µL` });
      tr.createEl("td", { text: `${fmtNum(solvent * over / 1000, 2)} mL` });
      tr.createEl("td", { cls: "ce-pl-how", text: "makes each well up to volume" });
    }
    for (const w of warn) { const b = parent.createDiv({ cls: "ce-pl-warn" }); setIcon(b.createSpan(), "alert-triangle"); b.createSpan({ text: w }); }

    const copy = parent.createEl("button", { cls: "ce-pl-add", text: "Copy for Excel" });
    copy.onclick = () => {
      const rows = [["Component", "Wells", "mg per well", "µL per well", "mg total", "µL total"].join("\t")];
      for (const e of agg.values()) rows.push([e.name, e.n, e.mg != null ? fmtNum(e.mg / e.n, 3) : "", e.ul != null ? fmtNum(e.ul / e.n, 2) : "", e.mg != null ? fmtNum(e.mg * over, 2) : "", e.ul != null ? fmtNum(e.ul * over, 1) : ""].join("\t"));
      void navigator.clipboard.writeText(rows.join("\n")).then(() => new Notice("Copied — paste into Excel"));
    };
  }

  // ---------- page ----------
  private draw(box: HTMLElement) {
    const d = this.d;
    const head = box.createDiv({ cls: "ce-pl-head" });
    setIcon(head.createSpan({ cls: "ce-pl-icon" }), "grid-3x3");
    const tw = head.createDiv({ cls: "ce-pl-titles" });
    const ti = tw.createEl("input", { type: "text", cls: "ce-pl-titlein", value: str(d.title), attr: { placeholder: "Screen title" } });
    ti.onchange = () => { if (ti.value.trim()) d.title = ti.value.trim(); else delete d.title; this.save(); };
    const n = (d.runs ?? []).length;
    tw.createDiv({ cls: "ce-pl-sub", text: `${n} well${n === 1 ? "" : "s"}${d.scale_mmol ? ` · ${fmtNum(num(d.scale_mmol)! * 1000, 0)} µmol each` : ""}` });
    const adv = head.createEl("button", { cls: "ce-pl-adv", text: "Advanced planner" });
    adv.onclick = () => this.onAdvanced?.();

    const s1 = this.step(box, "1", "What are you screening?", "one thing down the plate, one across");
    const axes = s1.createDiv({ cls: "ce-pl-axes" });
    this.axis(axes, this.rows(), "rows");
    this.axis(axes, this.cols(), "columns");

    const s2 = this.step(box, "2", "The same in every well", "substrate, reagents and conditions");
    this.fixedTable(s2);
    this.conditions(s2);

    const s3 = this.step(box, "3", "Plate and results", "type or paste the yields");
    this.plate(s3);

    const s4 = this.step(box, "4", "Dispense list", "what to weigh out for the whole plate");
    this.dispense(s4);
  }
}
