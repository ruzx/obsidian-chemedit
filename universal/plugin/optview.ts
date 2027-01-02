// ```chem-calc with `type: optimize` — your experiments in a table, and what to run next.
// Works with any experiments, not only a plate: factors, one or more goals, the runs you have done.

import { Notice, setIcon } from "obsidian";
import {
  advice, costOf, importance, isNumeric, keyOf, levelNames, levelOf, measured, numOf, objectives,
  optCsv, pareto, replay, space, suggest, type OFactor, type OObjective, type OptData, type ORun, type Pick, type SuggestOut,
} from "../chem/optimize";
import { errMsg, str } from "../chem/util";
import { setSvg } from "../render/dom";
import { fmtNum } from "./calcview";

const NBSP = "\u00a0";

/** A small "best so far" chart: the model-led order against the average of random orders. */
function replaySvg(bo: number[], rnd: number[], sd: number[], start: number, goalMin: boolean): string {
  const W = 320, H = 150, L = 38, B = 26, T = 8, R = 8;
  const all = [...bo, ...rnd];
  let y0 = Math.min(...all), y1 = Math.max(...all);
  if (y1 === y0) y1 = y0 + 1;
  const pad = (y1 - y0) * 0.1;
  const lo = Math.min(...all);
  y0 = lo >= 0 && y0 - pad < 0 ? 0 : y0 - pad;
  y1 += pad;
  const x = (i: number) => L + (i / Math.max(1, bo.length - 1)) * (W - L - R);
  const y = (v: number) => H - B - ((v - y0) / (y1 - y0)) * (H - B - T);
  const line = (vals: number[]) => vals.map((v, i) => `${x(i)},${y(v)}`).join(" ");
  const band = [...rnd.map((v, i) => `${x(i)},${y(v + sd[i])}`), ...rnd.map((v, i) => `${x(rnd.length - 1 - i)},${y(rnd[rnd.length - 1 - i] - sd[rnd.length - 1 - i])}`)].join(" ");
  let s = `<svg class="ce-opt-plot" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">`;
  s += `<line x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}" class="ax"/><line x1="${L}" y1="${T}" x2="${L}" y2="${H - B}" class="ax"/>`;
  for (let i = 0; i <= 3; i++) {
    const v = y0 + ((y1 - y0) * i) / 3;
    s += `<text x="${L - 4}" y="${y(v) + 3}" class="tk" text-anchor="end">${+v.toPrecision(3)}</text>`;
    if (i) s += `<line x1="${L}" y1="${y(v)}" x2="${W - R}" y2="${y(v)}" class="gr"/>`;
  }
  s += `<polygon class="ce-opt-band" points="${band}"/>`;
  s += `<polyline class="ce-opt-rnd" fill="none" points="${line(rnd)}"/>`;
  s += `<polyline class="ce-opt-bo" fill="none" points="${line(bo)}"/>`;
  if (start > 0 && start < bo.length) s += `<line x1="${x(start - 1)}" y1="${T}" x2="${x(start - 1)}" y2="${H - B}" class="ce-opt-startline"/>`;
  s += `<text x="${(L + W - R) / 2}" y="${H - 6}" class="lb" text-anchor="middle">experiments · ${goalMin ? "lowest" : "best"} so far</text>`;
  return s + "</svg>";
}

export class OptView {
  constructor(private d: OptData, private save: () => void) {}

  private factors(): OFactor[] { return (this.d.factors = this.d.factors ?? []); }
  private runs(): ORun[] { return (this.d.runs = this.d.runs ?? []); }

  render(host: HTMLElement) {
    host.empty();
    const box = host.createDiv({ cls: "ce-opt" });
    try {
      this.head(box);
      this.setup(box);
      this.table(box);
      this.next(box);
      this.learned(box);
    } catch (e) {
      box.createDiv({ cls: "chemedit-error", text: `Optimisation: ${errMsg(e)}` });
    }
  }

  private head(box: HTMLElement) {
    const h = box.createDiv({ cls: "ce-calc-head" });
    setIcon(h.createSpan({ cls: "ce-calc-icon" }), "target");
    const tw = h.createDiv({ cls: "ce-calc-titles" });
    const ti = tw.createEl("input", { type: "text", cls: "ce-calc-title", value: str(this.d.title), attr: { placeholder: "What are you optimising?", "aria-label": "Title" } });
    ti.onchange = () => { const v = ti.value.trim(); if (v) this.d.title = v; else delete this.d.title; this.save(); };
    const objs = objectives(this.d);
    const sp = space(this.factors());
    tw.createDiv({ cls: "ce-calc-sub", text: `${objs.map((o) => `${o.goal === "min" ? "lowest" : "highest"} ${o.name}`).join(" · ")} — ${measured(this.d).length} of ${sp.total.toLocaleString()} combinations done` });
    const act = h.createDiv({ cls: "ce-calc-actions" });
    const cp = act.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Copy the table (Excel, or to train a model)" } });
    setIcon(cp, "copy");
    cp.onclick = () => { void navigator.clipboard.writeText(optCsv(this.d)).then(() => new Notice("Copied — paste into Excel")); };
  }

  /** Factors, levels and goals. */
  private setup(box: HTMLElement) {
    const det = box.createEl("details", { cls: "ce-opt-setup" });
    if (!this.factors().length) det.setAttr("open", "");
    det.createEl("summary", { text: "What varies, and what counts as better" });

    const ft = det.createDiv({ cls: "ce-opt-factors" });
    ft.createDiv({ cls: "ce-calc-sub", text: "Factors — write the levels separated by commas. A cost after a level, like “XPhos = 4.1”, lets the tool prefer cheap experiments." });
    this.factors().forEach((f, i) => {
      const row = ft.createDiv({ cls: "ce-opt-frow" });
      const nm = row.createEl("input", { type: "text", cls: "ce-opt-fname", value: str(f.name), attr: { placeholder: "Ligand", "aria-label": "Factor" } });
      nm.onchange = () => { const old = str(f.name); f.name = nm.value.trim(); for (const r of this.runs()) if (r.f && old in r.f) { r.f[f.name] = r.f[old]; delete r.f[old]; } this.save(); };
      const lv = row.createEl("input", { type: "text", cls: "ce-opt-flevels", value: (f.levels ?? []).map(levelOf).map((l) => (l.cost === undefined ? l.name : `${l.name} = ${l.cost}`)).join(", "), attr: { placeholder: "none, dppf, XPhos", "aria-label": "Levels" } });
      lv.onchange = () => {
        f.levels = lv.value.split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
          const m = /^(.*?)\s*=\s*(-?\d+(?:[.,]\d+)?)$/.exec(s);
          return m ? { name: m[1].trim(), cost: parseFloat(m[2].replace(",", ".")) } : s;
        });
        this.save();
      };
      const un = row.createEl("input", { type: "text", cls: "ce-opt-funit", value: str(f.unit), attr: { placeholder: "unit", "aria-label": "Unit" } });
      un.onchange = () => { const v = un.value.trim(); if (v) f.unit = v; else delete f.unit; this.save(); };
      const del = row.createEl("button", { cls: "clickable-icon ce-calc-del", attr: { "aria-label": "Remove factor" } });
      setIcon(del, "x");
      del.onclick = () => { this.factors().splice(i, 1); this.save(); };
    });
    const addF = ft.createEl("button", { cls: "ce-calc-add", text: "+ Factor" });
    addF.onclick = () => { this.factors().push({ name: "", levels: [] }); this.save(); };

    const ot = det.createDiv({ cls: "ce-opt-objs" });
    ot.createDiv({ cls: "ce-calc-sub", text: "Goals — yield, but also cost, waste or purity if they matter." });
    const objs = (this.d.objectives = this.d.objectives?.length ? this.d.objectives : [{ name: "yield", goal: "max", unit: "%" }]);
    objs.forEach((o: OObjective, i: number) => {
      const row = ot.createDiv({ cls: "ce-opt-orow" });
      const nm = row.createEl("input", { type: "text", cls: "ce-opt-oname", value: str(o.name), attr: { placeholder: "yield", "aria-label": "Goal" } });
      nm.onchange = () => { o.name = nm.value.trim(); this.save(); };
      const sel = row.createEl("select", { cls: "ce-opt-ogoal", attr: { "aria-label": "Higher or lower is better" } });
      for (const [v, t] of [["max", "higher is better"], ["min", "lower is better"]] as const) sel.createEl("option", { value: v, text: t }).selected = (o.goal ?? "max") === v;
      sel.onchange = () => { o.goal = sel.value === "min" ? "min" : "max"; this.save(); };
      const un = row.createEl("input", { type: "text", cls: "ce-opt-ounit", value: str(o.unit), attr: { placeholder: "%", "aria-label": "Unit" } });
      un.onchange = () => { const v = un.value.trim(); if (v) o.unit = v; else delete o.unit; this.save(); };
      const fromC = row.createEl("label", { cls: "ce-opt-from" });
      const cb = fromC.createEl("input", { type: "checkbox" });
      cb.checked = o.from === "cost";
      cb.onchange = () => { if (cb.checked) o.from = "cost"; else delete o.from; this.save(); };
      fromC.createSpan({ text: `${NBSP}add up from the level costs` });
      if (objs.length > 1) {
        const del = row.createEl("button", { cls: "clickable-icon ce-calc-del", attr: { "aria-label": "Remove goal" } });
        setIcon(del, "x");
        del.onclick = () => { objs.splice(i, 1); this.save(); };
      }
    });
    const addO = ot.createEl("button", { cls: "ce-calc-add", text: "+ Goal" });
    addO.onclick = () => { objs.push({ name: "", goal: "max" }); this.save(); };

    const opt = det.createDiv({ cls: "ce-opt-opts" });
    const num = (label: string, key: "suggest" | "budget", ph: string) => {
      const w = opt.createDiv({ cls: "ce-calc-field" });
      w.createDiv({ cls: "ce-calc-fl", text: label });
      const inp = w.createEl("input", { type: "text", cls: "ce-calc-in is-num", value: str(this.d[key] ?? ""), attr: { placeholder: ph, "aria-label": label } });
      inp.inputMode = "numeric";
      inp.onchange = () => { const v = numOf(inp.value); if (v === null) delete this.d[key]; else this.d[key] = v; this.save(); };
    };
    num("Suggest at a time", "suggest", "4");
    num("Experiments you can afford", "budget", "24");
    const ca = opt.createDiv({ cls: "ce-calc-field" });
    ca.createDiv({ cls: "ce-calc-fl", text: "Prefer cheap experiments" });
    const cab = ca.createEl("input", { type: "checkbox" });
    cab.checked = this.d.cost_aware === true;
    cab.onchange = () => { if (cab.checked) this.d.cost_aware = true; else delete this.d.cost_aware; this.save(); };
    const ex = det.createDiv({ cls: "ce-calc-field is-wide" });
    ex.createDiv({ cls: "ce-calc-fl", text: "Combinations that cannot be run" });
    const exi = ex.createEl("input", { type: "text", cls: "ce-calc-in", value: (this.d.exclude ?? []).join("; "), attr: { placeholder: "Ligand=none & Base=Et3N; Temperature!=120", "aria-label": "Excluded combinations" } });
    exi.onchange = () => { const v = exi.value.split(";").map((s) => s.trim()).filter(Boolean); if (v.length) this.d.exclude = v; else delete this.d.exclude; this.save(); };
  }

  /** The experiments themselves. */
  private table(box: HTMLElement) {
    const factors = this.factors().filter((f) => levelNames(f).length);
    const objs = objectives(this.d);
    const sec = box.createDiv({ cls: "ce-opt-runs" });
    const th = sec.createDiv({ cls: "ce-calc-th" });
    th.createSpan({ text: "Experiments" });
    const add = th.createEl("button", { cls: "ce-calc-add", text: "+ Experiment" });
    add.onclick = () => { this.runs().push({ f: {}, y: {} }); this.save(); };
    const wrap = sec.createDiv({ cls: "ce-calc-tablewrap" });
    const tb = wrap.createEl("table", { cls: "ce-calc-table ce-opt-table" });
    const hr = tb.createEl("thead").createEl("tr");
    hr.createEl("th", { text: "#" });
    for (const f of factors) hr.createEl("th", { text: f.unit ? `${f.name} (${f.unit})` : f.name });
    for (const o of objs) hr.createEl("th", { cls: "is-out", text: o.unit ? `${o.name} (${o.unit})` : o.name });
    hr.createEl("th", { text: "Note" });
    hr.createEl("th");
    const body = tb.createEl("tbody");
    const list = this.runs();
    list.forEach((r, i) => {
      r.f = r.f ?? {}; r.y = r.y ?? {};
      const tr = body.createEl("tr", { cls: r.skip ? "is-skipped" : "" });
      tr.createEl("td", { cls: "ce-opt-no", text: String(i + 1) });
      for (const f of factors) {
        const td = tr.createEl("td");
        const sel = td.createEl("select", { cls: "ce-opt-pick", attr: { "aria-label": f.name } });
        sel.createEl("option", { value: "", text: "–" });
        for (const l of levelNames(f)) sel.createEl("option", { value: l, text: l }).selected = str(r.f[f.name]) === l;
        sel.onchange = () => { if (sel.value) r.f[f.name] = sel.value; else delete r.f[f.name]; this.save(); };
      }
      for (const o of objs) {
        const td = tr.createEl("td", { cls: "is-out" });
        if (o.from === "cost") { td.setText(fmtNum(costOf(r.f, factors), 2)); continue; }
        const inp = td.createEl("input", { type: "text", cls: "ce-calc-in is-num", value: str(r.y?.[o.name] ?? ""), attr: { placeholder: "–", "aria-label": o.name } });
        inp.inputMode = "decimal";
        inp.onchange = () => { const v = numOf(inp.value); const y = (r.y = r.y ?? {}); if (v === null) delete y[o.name]; else y[o.name] = v; this.save(); };
      }
      const nt = tr.createEl("td").createEl("input", { type: "text", cls: "ce-calc-in", value: str(r.note), attr: { placeholder: "", "aria-label": "Note" } });
      nt.onchange = () => { const v = nt.value.trim(); if (v) r.note = v; else delete r.note; this.save(); };
      const acts = tr.createEl("td", { cls: "ce-opt-acts" });
      const sk = acts.createEl("button", { cls: "clickable-icon", attr: { "aria-label": r.skip ? "Use this experiment again" : "Leave this experiment out" } });
      setIcon(sk, r.skip ? "eye-off" : "eye");
      sk.onclick = () => { if (r.skip) delete r.skip; else r.skip = true; this.save(); };
      const del = acts.createEl("button", { cls: "clickable-icon ce-calc-del", attr: { "aria-label": "Remove experiment" } });
      setIcon(del, "x");
      del.onclick = () => { list.splice(i, 1); this.save(); };
    });
    if (!list.length) body.createEl("tr").createEl("td", { attr: { colspan: factors.length + objs.length + 3 }, cls: "ce-eln-empty", text: "No experiments yet — tap “+ Experiment”, or paste your table into the note." });
  }

  private addPick(p: Pick) {
    const objs = objectives(this.d);
    const y: Record<string, unknown> = {};
    for (const o of objs) if (o.from === "cost") y[o.name] = costOf(p.f, this.factors());
    this.runs().push({ f: { ...p.f }, y });
    this.save();
  }

  /** What to run next. */
  private next(box: HTMLElement) {
    const sec = box.createDiv({ cls: "ce-opt-next" });
    const factors = this.factors().filter((f) => levelNames(f).length);
    if (!factors.length) return;
    const th = sec.createDiv({ cls: "ce-calc-th" });
    th.createSpan({ text: "What to run next" });
    const n = Math.max(1, Math.min(24, numOf(this.d.suggest) ?? 4));
    let s: SuggestOut;
    try { s = suggest(this.d, n); } catch (e) { sec.createDiv({ cls: "chemedit-error", text: errMsg(e) }); return; }
    const objs = objectives(this.d);
    const main = objs[0];

    if (s.picks.length) {
      const all = th.createEl("button", { cls: "ce-calc-add", text: `Add all ${s.picks.length} to the table` });
      all.onclick = () => { for (const p of s.picks) this.addPick(p); };
      const wrap = sec.createDiv({ cls: "ce-calc-tablewrap" });
      const tb = wrap.createEl("table", { cls: "ce-calc-table ce-opt-sugg" });
      const hr = tb.createEl("thead").createEl("tr");
      for (const f of factors) hr.createEl("th", { text: f.name });
      for (const o of objs) hr.createEl("th", { cls: "is-out", text: `${o.name} (predicted)` });
      hr.createEl("th", { text: "Why" });
      hr.createEl("th");
      const body = tb.createEl("tbody");
      for (const p of s.picks) {
        const tr = body.createEl("tr");
        for (const f of factors) tr.createEl("td", { text: str(p.f[f.name]) });
        for (const o of objs) {
          const pr = p.pred[o.name];
          tr.createEl("td", { cls: "is-out", text: pr ? (pr.sd > 0 ? `${fmtNum(pr.mean, 1)} ± ${fmtNum(pr.sd, 1)}` : fmtNum(pr.mean, 2)) : "–" });
        }
        tr.createEl("td", { cls: "ce-opt-why", text: p.why });
        const b = tr.createEl("td").createEl("button", { cls: "ce-calc-add", text: "Add" });
        b.onclick = () => this.addPick(p);
      }
    } else {
      sec.createDiv({ cls: "ce-eln-empty", text: "Nothing to suggest yet." });
    }
    if (s.looError !== null && s.looError !== undefined) {
      sec.createDiv({ cls: "ce-calc-note", text: `ⓘ Predictions for ${main.name} are good to about ±${s.looError.toFixed(1)}${main.unit ? " " + main.unit : ""}, measured by leaving each of your results out in turn.` });
    }
    for (const t of s.notes) sec.createDiv({ cls: "ce-calc-note", text: "ⓘ " + t });
    for (const a of advice(this.d, s)) sec.createDiv({ cls: `ce-opt-adv is-${a.k}`, text: (a.k === "warn" ? "⚠ " : a.k === "stop" ? "■ " : a.k === "ok" ? "✓ " : "ⓘ ") + a.t });
  }

  /** What mattered, the trade-off, and the check against a random order. */
  private learned(box: HTMLElement) {
    const objs = objectives(this.d);
    const main = objs[0];
    const unit = main.unit ? " " + main.unit : "";
    const det = box.createEl("details", { cls: "ce-opt-learned" });
    det.createEl("summary", { text: "What your results say" });

    const imp = importance(this.d);
    const ib = det.createDiv({ cls: "ce-opt-imp" });
    ib.createDiv({ cls: "ce-calc-sub", text: imp.ok ? "How much the model needs each factor (without it, how much worse it predicts)" : "Which levels have been tried, and what they gave" });
    for (const f of imp.list) {
      const row = ib.createDiv({ cls: "ce-opt-improw" });
      row.createDiv({ cls: "ce-opt-impname", text: f.factor });
      if (imp.ok) {
        const bar = row.createDiv({ cls: "ce-opt-impbar" });
        bar.createDiv({ cls: "ce-opt-impfill" }).setCssStyles({ width: `${Math.round(f.share * 100)}%` });
        row.createDiv({ cls: "ce-opt-impval", text: f.worseBy > 0 ? `${Math.round(f.share * 100)} % · ±${f.worseBy.toFixed(1)}${unit} worse without it` : "no effect that the model can see" });
      }
      const lv = row.createDiv({ cls: "ce-opt-implevels" });
      for (const l of f.levels) lv.createSpan({ cls: "ce-opt-lvl" + (l.n ? "" : " is-untried"), text: `${l.name}: ${l.mean === null ? "not tried" : `${fmtNum(l.mean, 1)}${unit} (${l.n})`}` });
    }
    if (!imp.ok) det.createDiv({ cls: "ce-calc-note", text: "ⓘ Six results and two factors are needed before the shares mean anything." });

    if (objs.length > 1) {
      const pts = pareto(this.d);
      const front = pts.filter((p) => p.front);
      if (front.length) {
        const pb = det.createDiv({ cls: "ce-opt-pareto" });
        pb.createDiv({ cls: "ce-calc-sub", text: "The trade-off: experiments that nothing else beats on every goal" });
        for (const p of front) {
          pb.createDiv({ cls: "ce-opt-parline", text: `${objs.map((o) => `${o.name} ${fmtNum(p.y[o.name], 1)}${o.unit ? " " + o.unit : ""}`).join(" · ")} — ${Object.entries(p.f).map(([k, v]) => `${k} ${v}`).join(", ")}` });
        }
      }
    }

    const rep = replay(this.d);
    const rb = det.createDiv({ cls: "ce-opt-replay" });
    rb.createDiv({ cls: "ce-calc-sub", text: "Would picking at random have done as well?" });
    if (!rep) rb.createDiv({ cls: "ce-calc-note", text: "ⓘ Needs about eight results before this check says anything." });
    else {
      setSvg(rb.createDiv({ cls: "ce-opt-plotwrap" }), replaySvg(rep.bo, rep.random, rep.randomSd, rep.start, main.goal === "min"));
      rb.createDiv({ cls: "ce-opt-legend", text: "■ model-led order   ■ average of 200 random orders (shaded: ±1 sd)" });
      rb.createDiv({ cls: "ce-opt-verdict", text: rep.verdict });
      rb.createDiv({ cls: "ce-calc-note", text: "ⓘ This replays the rule over the experiments you already ran, so it is a check on your own data, not a general claim." });
    }
    void keyOf; void isNumeric;
  }
}
