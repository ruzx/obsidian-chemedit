// Your own calculator: named inputs plus formula lines in the same language as the ```chem-units block
// (units convert, uncertainties propagate). Pure logic, no DOM, so the plugin, the web app and the tests share it.

import { runCalc, CalcRow } from "../units/calc";
import { str } from "./util";

export interface CustomInput {
  /** name used in the formulas, e.g. "m" */
  k: string;
  /** label shown above the box; the name is used when it is empty */
  l?: string;
  /** unit of the typed value, e.g. "mg" */
  u?: string;
  /** what the user typed: a number, or "125.3 ± 0.2", or text */
  v?: number | string;
  /** "text" inputs are not used in the formulas, they only describe the calculation */
  t?: "num" | "text";
  /** greyed-out hint inside an empty box */
  ph?: string;
}

export interface CustomDef {
  type?: string;
  title?: string;
  desc?: string;
  icon?: string;
  inputs?: CustomInput[];
  /** formulas, one per line: "n = m / M -> mmol". Lines starting with # are notes. */
  lines?: string;
  /** which results are shown as big tiles; the last result when it is empty */
  show?: string[];
  /** colours for a tile: [good, poor]. Low is good when good < poor (e.g. pmi: [20, 100]). */
  goals?: Record<string, [number, number]>;
  /** the block is open for editing (boxes and formulas are shown) */
  edit?: boolean;
  /** the steps are unfolded */
  steps?: boolean;
  [k: string]: unknown;
}

export interface CustomTile {
  k: string;
  label: string;
  text: string;
  unit: string;
  rel: string;
  v?: number;
  grade?: "good" | "mid" | "bad";
}

export interface CustomOut {
  /** one row per line of `lines`, in order, for the steps table */
  rows: CalcRow[];
  tiles: CustomTile[];
  /** names of inputs that are still empty but used in a formula */
  missing: string[];
  /** first line that could not be read, already worded for the user */
  problem?: string;
}

/** 4 significant digits for a tile, the full value stays in the steps table */
function tileText(r: CalcRow | undefined): string {
  if (!r) return "–";
  if ((r.u ?? 0) > 0 || typeof r.v !== "number") return r.text ?? "–";
  const a = Math.abs(r.v);
  if (a !== 0 && (a >= 1e6 || a < 1e-3)) return r.v.toExponential(3);
  return String(Number(r.v.toPrecision(4)));
}

const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
export const isName = (s: string): boolean => NAME.test(s);

/** The inputs of `d`, without the broken ones. */
export function inputsOf(d: CustomDef): CustomInput[] {
  return (Array.isArray(d.inputs) ? d.inputs : []).filter((i) => i && typeof i === "object" && isName(str(i.k)));
}

const valueText = (i: CustomInput): string => {
  const v = typeof i.v === "number" ? String(i.v) : str(i.v).trim();
  if (!v) return "";
  return i.u ? `${v} ${i.u}` : v;
};

/** The whole calculation as text: the filled-in inputs first, then the formulas. */
export function customSource(d: CustomDef): string {
  const head = inputsOf(d).filter((i) => i.t !== "text" && valueText(i)).map((i) => `${i.k} = ${valueText(i)}`);
  return [...head, str(d.lines)].join("\n");
}

/** Run one custom calculator. `sig` = significant digits of the uncertainty (as in chem-units). */
export function runCustom(d: CustomDef, sig = 2): CustomOut {
  const inputs = inputsOf(d);
  const head = inputs.filter((i) => i.t !== "text" && valueText(i));
  const lines = str(d.lines).split("\n");
  const all = runCalc(customSource(d), sig);
  // rows of the formula part only: the input lines come first and are not shown again
  const rows = all.filter((r) => r.line > head.length).map((r) => ({ ...r, line: r.line - head.length }));
  const byName = new Map<string, CalcRow>();
  for (const r of rows) if (r.kind === "result" && r.name) byName.set(r.name, r);

  const empty = new Set(inputs.filter((i) => i.t !== "text" && !valueText(i)).map((i) => i.k));
  const used = (k: string) => new RegExp(`(^|[^\\p{L}\\p{N}_])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}_]|$)`, "u").test(lines.join("\n"));
  // an empty box that a formula needs: ask for it instead of showing an error
  const missing = inputs.filter((i) => empty.has(i.k) && used(i.k)).map((i) => i.k);
  // a name that could not be worked out because something above it is still missing
  const assigned = (r: CalcRow) => r.name ?? /^([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)/u.exec(str(r.text))?.[1];
  const pending = new Set(rows.filter((r) => r.kind === "error").map(assigned).filter(Boolean) as string[]);
  let problem: string | undefined;
  for (const r of rows) {
    if (r.kind !== "error" || problem) continue;
    const m = /Unknown name "([^"]+)"/.exec(r.error ?? "");
    if (m && (empty.has(m[1]) || pending.has(m[1]))) continue;
    if (m && !byName.has(m[1]) && !inputs.some((i) => i.k === m[1])) { problem = `Line ${r.line}: “${m[1]}” is not an input and not calculated above.`; continue; }
    problem = `Line ${r.line}: ${r.error ?? "cannot be read"}`;
  }

  const wanted = (Array.isArray(d.show) ? d.show : []).map(str).filter(Boolean);
  const names = wanted.length ? wanted : [...byName.keys()].slice(-1);
  const goals = (d.goals && typeof d.goals === "object" ? d.goals : {}) as Record<string, unknown>;
  const tiles: CustomTile[] = names.map((k) => {
    const r = byName.get(k);
    const g = goals[k];
    let grade: CustomTile["grade"];
    if (Array.isArray(g) && g.length >= 2 && typeof r?.v === "number") {
      const good = Number(g[0]), poor = Number(g[1]);
      if (isFinite(good) && isFinite(poor)) {
        const lowGood = good < poor;
        const ok = lowGood ? r.v <= good : r.v >= good;
        const so = lowGood ? r.v <= poor : r.v >= poor;
        grade = ok ? "good" : so ? "mid" : "bad";
      }
    }
    const label = inputs.find((i) => i.k === k)?.l;
    return { k, label: str(label) || k, text: tileText(r), unit: r?.unit ?? "", rel: r?.rel ?? "", v: r?.v, grade };
  });
  return { rows, tiles, missing, problem };
}

/** A new, empty calculator for the block menu. */
export const BLANK_CUSTOM: CustomDef = {
  type: "custom",
  title: "My calculator",
  desc: "",
  inputs: [
    { k: "m", l: "Mass", u: "mg", v: "" },
    { k: "M", l: "Molar mass", u: "g/mol", v: "" },
    { k: "V", l: "Volume", u: "mL", v: "" },
  ],
  lines: "# write one step per line; -> gives the unit of the answer\nn = m / M -> mmol\nc = n / V -> mM",
  show: ["n", "c"],
};

/** The example in the calculator list: a real, filled-in calculation. */
export const EXAMPLE_CUSTOM: CustomDef = {
  type: "custom",
  title: "Loading of a resin",
  desc: "Substitution of a solid support from the mass gain.",
  inputs: [
    { k: "m0", l: "Resin before", u: "mg", v: 250 },
    { k: "m1", l: "Resin after", u: "mg", v: 281.5 },
    { k: "M", l: "Added group", u: "g/mol", v: 203.24 },
  ],
  lines: "# mass gain, then loading per gram of loaded resin\ndm = m1 - m0 -> mg\nn = dm / M -> µmol\nload = n / m1 -> mmol/g",
  show: ["load", "n"],
  goals: { load: [0.5, 0.1] },
};
