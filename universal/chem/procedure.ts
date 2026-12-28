// Experimental procedure in ACS style that follows the stoichiometry table. The note keeps ordinary prose in which
// a compound or condition is written by name in braces: "To a solution of {benzaldehyde} in {THF} was added …".
// {name} stands for the name with its amounts, {name|mass} for one value. No Obsidian code here.
import { calculateEln, type CalcProduct, type CalcRow, type ElnCalc, type ElnCompound, type ElnData } from "./eln";
import { str } from "./util";

export type Part = "all" | "name" | "mass" | "mmol" | "equiv" | "volume" | "yield";
export interface Piece {
  /** text: typed prose; value: from the table; gap: from the table, but something is still empty there; lost: no such compound */
  kind: "text" | "value" | "gap" | "lost";
  text: string;
  ref?: string; part?: Part;
  target?: Target;
}
export interface Target { key: string; type: "row" | "product" | "condition"; index: number }

const CONDITIONS = ["temperature", "time", "solvent", "atmosphere"] as const;
type Condition = (typeof CONDITIONS)[number];
const PARTS: Part[] = ["all", "name", "mass", "mmol", "equiv", "volume", "yield"];
const TOKEN = /\{\{|\{([^{}|]+)(?:\|(\w+))?\}/g;

export const token = (ref: string, part: Part = "all") => `{${ref}${part === "all" ? "" : "|" + part}}`;
/** Typed text, safe to store next to references. */
export const escapeText = (s: string) => s.replace(/\{/g, "{{");
const low = (s: string) => s.trim().toLowerCase();

// ------------------------------------------------------------------ names

/** The name each row and product is referred to by. Repeated names get " #2", " #3". */
function keyMap(calc: ElnCalc): Map<ElnCompound, Target> {
  const seen = new Map<string, number>(CONDITIONS.map((c) => [c, 1] as [string, number])), out = new Map<ElnCompound, Target>();
  const add = (src: ElnCompound, formula: string, type: "row" | "product", index: number) => {
    const base = (str(src.name).replace(/[{}|]/g, " ").replace(/\s+/g, " ").trim()) || formula || `${type === "row" ? "compound" : "product"} ${index + 1}`;
    const n = (seen.get(low(base)) ?? 0) + 1;
    seen.set(low(base), n);
    out.set(src, { key: n > 1 ? `${base} #${n}` : base, type, index });
  };
  calc.rows.forEach((r) => add(r.src, r.formula, "row", r.index));
  calc.products.forEach((p) => add(p.src, p.formula, "product", p.index));
  return out;
}

/** Everything that can be put into the text, in table order. */
export function targets(d: ElnData, calc: ElnCalc): Target[] {
  const has: Record<Condition, unknown> = { temperature: d.temperature, time: d.duration, solvent: d.solvent, atmosphere: d.atmosphere };
  return [...keyMap(calc).values(), ...CONDITIONS.filter((c) => c === "temperature" || c === "time" || str(has[c])).map((key, index) => ({ key, type: "condition" as const, index }))];
}

// ------------------------------------------------------------------ numbers

/** Three significant figures, never in powers of ten. */
const sig3 = (v: number): string => { const r = +v.toPrecision(3), a = Math.abs(r); return a >= 100 ? r.toFixed(0) : a >= 10 ? r.toFixed(1) : a >= 1 ? r.toFixed(2) : a >= 1e-4 ? r.toFixed(2 - Math.floor(Math.log10(a))) : String(r); };
const scaled = (v: number, units: Array<[string, number]>) => {
  // the unit is chosen after rounding, so 999.7 mg becomes 1.00 g
  const [u, f] = units.find(([, min]) => +v.toPrecision(3) >= min) ?? units[units.length - 1];
  return `${sig3(v / f)} ${u}`;
};
const G: Array<[string, number]> = [["kg", 1e6], ["g", 1000], ["mg", 1]];
function mass(mg: number, unit?: string): string {
  const fixed = G.find(([u]) => u === unit);
  if (fixed && mg / fixed[1] >= 1e-3) return `${sig3(mg / fixed[1])} ${fixed[0]}`;
  return +mg.toPrecision(3) < 0.1 ? `${sig3(mg * 1000)} µg` : scaled(mg, G);
}
const amount = (mmol: number) => (+mmol.toPrecision(3) < 0.01 ? `${sig3(mmol * 1000)} µmol` : scaled(mmol, [["mol", 1000], ["mmol", 1]]));
const volume = (ml: number) => (+ml.toPrecision(3) < 0.1 ? `${sig3(ml * 1000)} µL` : scaled(ml, [["L", 1000], ["mL", 1]]));
/** a solvent volume is not weighed: "5 mL", not "5.00 mL" */
const roughly = (ml: number) => volume(ml).replace(/(\.\d*?)0+(?= )/, "$1").replace(/\.(?= )/, "");
function equiv(r: CalcRow): string {
  const e = r.eq ?? 1;
  if (r.role === "catalyst" && e < 1) return `${+(e * 100).toPrecision(3)} mol %`;
  const s = e < 0.1 ? String(+e.toPrecision(2)) : e.toFixed(2).replace(/0$/, "");
  return `${s} equiv`;
}

// ------------------------------------------------------------------ values

interface Value { text: string; gap: boolean }
const join = (name: string, parts: string[]): Value => ({ text: parts.length ? `${name} (${parts.join(", ")})` : name, gap: parts.some((p) => p.startsWith("[")) });
const one = (v: number | null, f: (x: number) => string, what: string): Value => (v === null || !isFinite(v) ? { text: `[${what}]`, gap: true } : { text: f(v), gap: false });

function rowValue(r: CalcRow, name: string, part: Part, unit?: string): Value {
  const m = one(r.mass, (x) => mass(x, unit), "mass"), n = one(r.mmol, amount, "amount");
  const v = one(r.volume, r.role === "solvent" ? roughly : volume, "volume");
  if (part === "name") return { text: name, gap: false };
  if (part === "mass") return m;
  if (part === "mmol") return n;
  if (part === "volume") return v;
  if (part === "equiv") return r.role === "solvent" ? { text: "[equiv]", gap: true } : { text: equiv(r), gap: false };
  if (r.role === "solvent") return join(name, [v.text]);
  const purity = parseFloat(str(r.src.purity).replace(",", "."));
  const parts = [purity > 0 && purity < 100 ? `${purity}% purity` : ""];
  if (r.src.molarity) parts.push(`${str(r.src.molarity)} M`, v.text);
  else parts.push(...(r.volume !== null ? [v.text] : []), m.text);
  parts.push(n.text, equiv(r));
  return join(name, parts.filter(Boolean));
}

function productValue(p: CalcProduct, name: string, part: Part, unit?: string): Value {
  const m = one(p.isoMass, (x) => mass(x, unit), "mass"), y = one(p.yieldPct, (x) => `${x.toFixed(0)}%`, "yield");
  if (part === "name") return { text: name, gap: false };
  if (part === "mass") return m;
  if (part === "mmol") return one(p.isoMmol, amount, "amount");
  if (part === "yield") return y;
  if (part !== "all") return { text: `[${part}]`, gap: true };
  return join(name, [m.text, ...(p.isoMmol !== null ? [amount(p.isoMmol)] : []), y.text]);
}

function conditionValue(d: ElnData, c: Condition): Value {
  const raw = str(c === "time" ? d.duration : d[c]).trim();
  if (!raw) return { text: `[${c}]`, gap: true };
  if (c === "temperature") return { text: /^[-−–+]?\d+([.,]\d+)?$/.test(raw) ? `${raw} °C` : raw.replace(/(\d)\s*°?\s*C\b/g, "$1 °C"), gap: false };
  if (c === "time") return { text: raw.replace(/(\d)\s*(h|min|d|s)\b/g, "$1 $2"), gap: false };
  if (c === "atmosphere") return { text: raw.replace(/\b(N|O|H)2\b/g, "$1₂"), gap: false };
  const ml = parseFloat(str(d.solvent_volume).replace(",", "."));
  return { text: ml > 0 ? `${raw} (${roughly(ml)})` : raw, gap: false };
}

// ------------------------------------------------------------------ text

/** The text in pieces, with every reference replaced by its present value. */
export function resolve(template: string, d: ElnData, calc: ElnCalc): Piece[] {
  const map = new Map([...keyMap(calc).values()].map((t) => [low(t.key), t]));
  const out: Piece[] = [];
  const text = (s: string) => { const l = out[out.length - 1]; if (!s) return; if (l?.kind === "text") l.text += s; else out.push({ kind: "text", text: s }); };
  let at = 0;
  for (const m of template.matchAll(TOKEN)) {
    text(template.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[0] === "{{") { text("{"); continue; }
    const ref = m[1].trim(), k = low(ref), part = PARTS.find((p) => p === m[2]) ?? "all";
    const ci = CONDITIONS.findIndex((c) => c === k), t = ci >= 0 ? { key: CONDITIONS[ci], type: "condition" as const, index: ci } : map.get(k);
    if (!t) { out.push({ kind: "lost", text: `[${ref}: not in the table]`, ref, part }); continue; }
    const name = t.key.replace(/ #\d+$/, "");
    const v = t.type === "condition" ? conditionValue(d, CONDITIONS[ci])
      : t.type === "row" ? rowValue(calc.rows.find((r) => r.index === t.index)!, name, part, d.mass_unit) : productValue(calc.products[t.index], name, part, d.mass_unit);
    out.push({ kind: v.gap ? "gap" : "value", text: v.text, ref: t.key, part, target: t });
  }
  text(template.slice(at));
  return out;
}
export const plain = (p: Piece[]) => p.map((x) => x.text).join("");

/** Rows and products of the table that the text does not mention. */
export function unused(p: Piece[], calc: ElnCalc): Target[] {
  const has = new Set(p.map((x) => x.target?.key));
  return [...keyMap(calc).values()].filter((t) => !has.has(t.key));
}

const list = (x: string[]) => (x.length < 3 ? x.join(" and ") : `${x.slice(0, -1).join(", ")}, and ${x[x.length - 1]}`);

/** First version of the procedure, written from the table alone. It says nothing that the table does not say. */
export function draft(d: ElnData, calc: ElnCalc): string {
  const map = keyMap(calc), tok = (r: { src: ElnCompound }) => token(map.get(r.src)!.key);
  const solids = calc.rows.filter((r) => r.role !== "solvent"), first = solids.find((r) => r.limiting) ?? solids[0];
  if (!first) return "";
  const others = solids.filter((r) => r !== first).map(tok), solv = calc.rows.filter((r) => r.role === "solvent").map(tok);
  // the free-text solvent, unless all of it is in the table as rows
  const rows = calc.rows.filter((r) => r.role === "solvent").map((r) => low(str(r.src.name))).filter(Boolean);
  if (str(d.solvent).split(/[/,+&]|\band\b/).some((x) => x.trim() && !rows.some((n) => low(x).includes(n)))) solv.unshift(token("solvent"));
  const air = str(d.atmosphere).trim() ? ` under ${token("atmosphere")}` : "", cond = `stirred at ${token("temperature")} for ${token("time")}.`;
  const main = solv.length ? `solution of ${tok(first)} in ${list(solv)}` : tok(first);
  const out = others.length
    ? [`To ${solv.length ? "a " : ""}${main}${air} ${others.length > 1 ? "were" : "was"} added ${list(others)}.`, `The mixture was ${cond}`]
    : [`${solv.length ? "A " : ""}${main} was ${air ? `kept${air} and ` : ""}${cond}`];
  if (calc.products.length) out.push(`The reaction gave ${list(calc.products.map(tok))}.`);
  return out.join(" ");
}

/** Run a change of the table and keep the references of a saved procedure on the same rows when a name changes. */
export function withRefs(d: ElnData, change: (d: ElnData) => void) {
  if (!str(d.procedure).trim()) { change(d); return; }
  const before = keyMap(calculateEln(d)), text = str(d.procedure);
  change(d);
  if (str(d.procedure) !== text) return; // the change was to the text itself
  const after = keyMap(calculateEln(d)), taken = new Set([...after.values()].map((t) => low(t.key)));
  const to = new Map<string, string>();
  for (const [src, t] of before) {
    const now = after.get(src);
    if (now) { if (now.key !== t.key) to.set(low(t.key), now.key); }
    else if (taken.has(low(t.key))) to.set(low(t.key), `${t.key} (removed)`); // another row has this name now
  }
  if (to.size) d.procedure = text.replace(TOKEN, (m, ref?: string, part?: string) => { const n = ref && to.get(low(ref)); return n ? `{${n}${part ? "|" + part : ""}}` : m; });
}

/** Text from the lab book as a start: amounts that are exactly those of the table become references, all others stay as written. */
export function fromLabBook(prose: string, calc: ElnCalc, phrase: (r: CalcRow) => string): string {
  const map = keyMap(calc);
  let s = escapeText(prose);
  for (const r of [...calc.rows].sort((a, b) => phrase(b).length - phrase(a).length)) {
    const p = escapeText(phrase(r));
    if (/\d/.test(p) && (r.role !== "solvent" ? p.endsWith(")") : r.volume !== null)) s = s.split(p).join(token(map.get(r.src)!.key));
  }
  return s;
}

/** Where the sentence about the product starts, for text that has to come before it. -1 = no product in the text. */
export function productSentence(template: string, calc: ElnCalc): number {
  const keys = new Set([...keyMap(calc).values()].filter((t) => t.type === "product").map((t) => low(t.key)));
  for (const m of template.matchAll(TOKEN)) if (m[1] && keys.has(low(m[1]))) return Math.max(template.lastIndexOf(". ", m.index) + 2, template.lastIndexOf("\n", m.index) + 1, 0) || 0;
  return -1;
}
