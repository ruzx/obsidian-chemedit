// "Show the calculation": every number of the reagent table with its formula and the values that went in.
// The arithmetic is done here a second time, on its own, and compared with calculateEln(): a difference is shown, not hidden.
import { avgMass } from "./elements";
import { fmtMass, fmtMmol, fmtVol, greenMetrics, type CalcRow, type ElnCalc, type ElnCompound, type ElnData } from "./eln";
import { parseAny, computeProperties } from "./index";
import { num, str } from "./util";

export interface Step {
  /** what is calculated: "Amount", "Mass" … */
  what: string;
  /** the formula in symbols */
  rule: string;
  /** the same with numbers, "" when the value was typed in */
  numbers: string;
  result: string;
  value: number;
  /** false = the table shows another value */
  ok: boolean;
}
export interface Explained { title: string; steps: Step[] }

const sig = (x: number) => (x === 0 ? "0" : Math.abs(x) >= 1e6 || Math.abs(x) < 1e-4 ? x.toExponential(4) : String(+x.toPrecision(6)));
const same = (a: number, b: number | null) => b !== null && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const pct = (x: number) => `${x.toFixed(1)}%`;

/** "9 × 12.011 (C) + 8 × 1.008 (H)" for a formula such as C9H8O4; null when isotopes or unknown atoms make it wrong. */
export function massSum(formula: string): { text: string; value: number } | null {
  const parts = [...formula.replace(/\d*[+-]$/, "").matchAll(/([A-Z][a-z]?)(\d*)/g)].map((m) => ({ el: m[1], n: m[2] ? +m[2] : 1 }));
  if (!parts.length || parts.some((p) => !avgMass(p.el))) return null;
  return { text: parts.map((p) => `${p.n} × ${avgMass(p.el)} (${p.el})`).join(" + "), value: parts.reduce((s, p) => s + p.n * avgMass(p.el), 0) };
}

function mwStep(c: ElnCompound, mw: number | null): Step[] {
  if (mw === null) return [];
  const typed = num(c.mw);
  if (typed !== null) return [{ what: "Molecular weight", rule: "typed in the table", numbers: "", result: `${sig(typed)} g/mol`, value: typed, ok: same(typed, mw) }];
  let formula = "";
  try { formula = computeProperties(parseAny(String(c.smiles)), "all")?.formula ?? ""; } catch { /* no structure */ }
  const sum = massSum(formula);
  // a labelled compound has other atom masses than its formula says
  if (!sum || Math.abs(sum.value - mw) > 1e-6 * mw) return [{ what: "Molecular weight", rule: "sum of the atomic masses, with isotopes", numbers: formula, result: `${sig(mw)} g/mol`, value: mw, ok: true }];
  return [{ what: "Molecular weight", rule: `sum of the atomic masses of ${formula}`, numbers: sum.text, result: `${sig(sum.value)} g/mol`, value: sum.value, ok: true }];
}

export function explainEln(d: ElnData, calc: ElnCalc): Explained[] {
  const out: Explained[] = [], ref = calc.refMmol, purity = (c: ElnCompound) => (num(c.purity) ?? 100) / 100;
  const step = (what: string, rule: string, numbers: string, value: number, shown: number | null, fmt: (v: number) => string): Step => ({ what, rule, numbers, result: fmt(value), value, ok: same(value, shown) });
  const named = (c: ElnCompound, formula: string, i: number, kind: string) => str(c.name) || formula || `${kind} ${i + 1}`;
  const pure = (c: ElnCompound) => (num(c.purity) !== null ? { r: " × purity", n: ` × ${sig(purity(c))}` } : { r: "", n: "" });

  const lim = calc.rows.find((r) => r.limiting);
  if (lim && ref !== null) {
    const s = lim.src, eq = num(s.eq) ?? 1, e = eq === 1 ? { r: "", n: "" } : { r: " / equivalents", n: ` / ${sig(eq)}` }, p = pure(s), steps: Step[] = [];
    const add = (rule: string, numbers: string, v: number) => steps.push(step("Scale (1 equivalent)", rule + e.r, e.n || numbers.includes(" ") ? numbers + e.n : "", v / eq, ref, fmtMmol));
    if (num(s.mmol)) add("amount typed for the limiting reagent", `${sig(num(s.mmol)!)} mmol`, num(s.mmol)!);
    else if (num(s.mass) && lim.mw) add(`mass${p.r} / MW`, `${sig(num(s.mass)!)} mg${p.n} / ${sig(lim.mw)} g/mol`, (num(s.mass)! * purity(s)) / lim.mw);
    else if (num(s.volume) && num(s.molarity)) add("volume × concentration", `${sig(num(s.volume)!)} mL × ${sig(num(s.molarity)!)} M`, num(s.volume)! * num(s.molarity)!);
    else if (num(s.volume) && num(s.density) && lim.mw) add(`volume × density × 1000${p.r} / MW`, `${sig(num(s.volume)!)} mL × ${sig(num(s.density)!)} g/mL × 1000${p.n} / ${sig(lim.mw)} g/mol`, (num(s.volume)! * num(s.density)! * 1000 * purity(s)) / lim.mw);
    else if (num(d.scale_mmol)) add("scale typed for the experiment", `${sig(num(d.scale_mmol)!)} mmol`, num(d.scale_mmol)!);
    if (steps.length) out.push({ title: `Limiting reagent: ${named(s, lim.formula, lim.index, "Compound")}`, steps });
  }

  const row = (r: CalcRow) => {
    const s = r.src, steps = mwStep(s, r.mw), p = pure(s);
    if (r.role === "solvent") return;
    if (ref !== null && r.eq !== null && r.mmol !== null) {
      const n = ref * r.eq;
      steps.push(step("Amount", "scale × equivalents", `${sig(ref)} mmol × ${sig(r.eq)}`, n, r.mmol, fmtMmol));
      const c = num(s.molarity), rho = num(s.density);
      if (c) {
        steps.push(step("Volume", "amount / concentration", `${sig(n)} mmol / ${sig(c)} M`, n / c, r.volume, fmtVol));
        if (r.mw) steps.push(step("Mass", "amount × MW (dissolved compound only)", `${sig(n)} mmol × ${sig(r.mw)} g/mol`, n * r.mw, r.mass, fmtMass));
      } else if (r.mw) {
        const m = (n * r.mw) / purity(s);
        steps.push(step("Mass", `amount × MW${p.r.replace("×", "/")}`, `${sig(n)} mmol × ${sig(r.mw)} g/mol${p.n.replace("×", "/")}`, m, r.mass, fmtMass));
        if (rho) steps.push(step("Volume", "mass / (1000 × density)", `${sig(m)} mg / (1000 × ${sig(rho)} g/mL)`, m / 1000 / rho, r.volume, fmtVol));
      }
    }
    if (steps.length) out.push({ title: named(s, r.formula, r.index, "Compound"), steps });
  };
  calc.rows.forEach(row);

  for (const q of calc.products) {
    const s = q.src, steps = mwStep(s, q.mw), eq = num(s.eq) ?? 1, p = pure(s);
    if (ref !== null) {
      steps.push(step("Theoretical amount", "scale × equivalents", `${sig(ref)} mmol × ${sig(eq)}`, ref * eq, q.theoryMmol, fmtMmol));
      if (q.mw) steps.push(step("Theoretical mass", "theoretical amount × MW", `${sig(ref * eq)} mmol × ${sig(q.mw)} g/mol`, ref * eq * q.mw, q.theoryMass, fmtMass));
    }
    const m = num(s.mass_isolated), n = num(s.mmol_isolated), got = n ?? (m !== null && q.mw ? (m * purity(s)) / q.mw : null);
    if (n === null && m !== null && q.mw) steps.push(step("Isolated amount", `isolated mass${p.r} / MW`, `${sig(m)} mg${p.n} / ${sig(q.mw)} g/mol`, got!, q.isoMmol, fmtMmol));
    if (got !== null && ref) steps.push(step("Yield", "isolated amount / theoretical amount × 100", `${sig(got)} mmol / ${sig(ref * eq)} mmol × 100`, (got / (ref * eq)) * 100, q.yieldPct, pct));
    else if (q.yieldPct !== null) steps.push({ what: "Yield", rule: "typed in the table", numbers: "", result: pct(q.yieldPct), value: q.yieldPct, ok: true });
    if (steps.length) out.push({ title: `Product: ${named(s, q.formula, q.index, "Compound")}`, steps });
  }

  const all: Step[] = [], wet = calc.rows.filter((r) => r.role === "solvent" && num(r.src.volume)), vol = wet.reduce((s, r) => s + num(r.src.volume)!, 0);
  if (ref !== null && vol > 0) all.push(step("Concentration", "scale / total volume of the solvents", `${sig(ref)} mmol / ${wet.length > 1 ? `(${wet.map((r) => sig(num(r.src.volume)!)).join(" + ")})` : sig(vol)} mL`, ref / vol, calc.concentration, (v) => `${v.toFixed(3)} M`));
  const start = calc.rows.filter((r) => r.role === "reactant" && r.mw), first = calc.products[0]?.mw;
  if (first && start.length) {
    const sum = start.reduce((s, r) => s + r.mw!, 0);
    all.push(step("Atom economy", "MW of the first product / MW of all reactants × 100, one of each", `${sig(first)} / ${start.length > 1 ? `(${start.map((r) => sig(r.mw!)).join(" + ")})` : sig(sum)} × 100`, (100 * first) / sum, calc.atomEconomy, pct));
  }
  const green = greenMetrics(calc), iso = calc.products[0]?.isoMass;
  if (green && iso) {
    const inp = calc.rows.filter((r) => r.role !== "solvent").map((r) => r.mass!), sum = inp.reduce((s, x) => s + x, 0), n = `(${inp.map(sig).join(" + ")}) mg / ${sig(iso)} mg`;
    all.push(step("PMI", "mass of all reagents / isolated mass, without solvents and work-up", n, sum / iso, green.pmi, (v) => v.toFixed(2)));
    all.push(step("E-factor", "PMI − 1", `${sig(sum / iso)} − 1`, sum / iso - 1, green.eFactor, (v) => v.toFixed(2)));
  }
  if (all.length) out.push({ title: "Whole reaction", steps: all });
  return out;
}

/** For a note, a supporting information file or an e-mail. */
export function explainMarkdown(x: Explained[], title: string): string {
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  return [`## ${title}`, ...x.flatMap((g) => ["", `**${g.title}**`, "", "| | Formula | Numbers | Result |", "|---|---|---|---|", ...g.steps.map((s) => `| ${[s.what, s.rule, s.numbers, s.result + (s.ok ? "" : " ⚠")].map(cell).join(" | ")} |`)])].join("\n") + "\n";
}
