// Finding a reagent while typing (Inventory, Library, earlier experiments, common solvents), and CAS numbers.
import type { ElnCompound, ElnData, Role } from "./eln";

export type ReagentSource = "Inventory" | "Library" | "Used before" | "Solvent";
export interface Reagent {
  name: string; src: ReagentSource; smiles?: string; cas?: string; lot?: string; mw?: number;
  density?: number; molarity?: number; role?: Role;
  /** shown under the name: location, amount, how often used */
  extra?: string;
  /** other words that find it */
  alias?: string;
}

/** CAS Registry Number with a correct check digit. */
export function isCas(s: string): boolean {
  const m = /^(\d{2,7})-(\d{2})-(\d)$/.exec(s.trim());
  if (!m) return false;
  const digits = (m[1] + m[2]).split("").reverse();
  return digits.reduce((sum, d, i) => sum + Number(d) * (i + 1), 0) % 10 === Number(m[3]);
}
/** First valid CAS number in a list of synonyms. */
export function casFrom(synonyms: unknown): string | null {
  if (!Array.isArray(synonyms)) return null;
  for (const s of synonyms as unknown[]) if (typeof s === "string" && isCas(s)) return s.trim();
  return null;
}

const SUB = "₀₁₂₃₄₅₆₇₈₉";
const fold = (s: string) => s.toLowerCase().replace(/[₀-₉]/g, (c) => String(SUB.indexOf(c))).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** Spaces, hyphens and brackets do not matter: "n buli" finds "n-BuLi". */
const squash = (s: string) => fold(s).replace(/[\s\-–,.'()[\]{}]/g, "");

/** Squashed once per entry: a stock list can hold thousands. */
const words1 = new WeakMap<Reagent, { name: string; all: string; parts: string[] }>();
function prepared(r: Reagent) {
  let p = words1.get(r);
  if (!p) { p = { name: squash(r.name), all: squash(`${r.name} ${r.alias ?? ""} ${r.cas ?? ""}`), parts: fold(r.name).split(/[^a-z0-9]+/) }; words1.set(r, p); }
  return p;
}

function score(r: Reagent, q: string, words: string[]): number {
  const { name, all, parts } = prepared(r);
  if (r.cas && r.cas === q.trim()) return 100;
  const s = squash(q);
  if (!s) return 1;
  if (name === s || (r.alias ?? "").split("|").some((a) => squash(a) === s)) return 90;
  if (name.startsWith(s)) return 70;
  if (parts.some((w) => w.startsWith(s))) return 55;
  if (all.includes(s)) return 40;
  return words.length > 1 && words.every((w) => all.includes(w)) ? 30 : 0;
}

const ORDER: Record<ReagentSource, number> = { Inventory: 3, Library: 2, "Used before": 1, Solvent: 0 };

/** Best matches first. A compound in the inventory or library hides the same one from the other sources. */
export function findReagents(list: Reagent[], query: string, role: Role = "reactant", limit = 8): Reagent[] {
  const words = query.split(/\s+/).map(squash).filter(Boolean);
  const hits = list
    .filter((r) => role === "solvent" || r.src !== "Solvent")
    .map((r, i) => ({ r, i, s: score(r, query, words) }))
    .filter((h) => h.s > 0)
    .map((h) => ({ ...h, s: h.s + (role === "solvent" && (h.r.role === "solvent" || h.r.src === "Solvent") ? 5 : 0) }))
    .sort((a, b) => b.s - a.s || ORDER[b.r.src] - ORDER[a.r.src] || (a.r.src === "Inventory" || a.r.src === "Library" ? a.r.name.length - b.r.name.length : 0) || a.i - b.i);
  const own = new Set<string>();
  for (const { r } of hits) if (r.src === "Inventory" || r.src === "Library") for (const k of keys(r)) own.add(k);
  const seen = new Set<string>(), out: Reagent[] = [];
  for (const { r } of hits) {
    if (r.src !== "Inventory") {
      const ks = keys(r);
      if (ks.some((k) => seen.has(k)) || ((r.src === "Used before" || r.src === "Solvent") && ks.some((k) => own.has(k)))) continue;
    }
    for (const k of keys(r)) seen.add(k);
    out.push(r);
    if (out.length >= limit) break;
  }
  return out;
}
const keys = (r: Reagent) => [squash(r.name), r.cas ?? "", r.smiles ? "s:" + r.smiles : ""].filter(Boolean);

/** The one entry whose name or CAS is exactly what was typed. */
export function exactReagent(list: Reagent[], query: string, role: Role = "reactant"): Reagent | null {
  const q = query.trim();
  return q ? findReagents(list, q, role, 1).find((r) => r.cas === q || squash(r.name) === squash(q)) ?? null : null;
}

/** Reagents of earlier experiments, most used first. The lot and purity are not reused: they belong to one bottle. */
export function usedReagents(exps: Array<{ data: ElnData }>): Reagent[] {
  const m = new Map<string, { r: Reagent; n: number }>();
  for (const e of exps) for (const c of e.data.reactants ?? []) {
    const name = String(c.name ?? "").trim();
    if (!name) continue;
    const k = squash(name), was = m.get(k);
    const num = (v: unknown) => { const n = Number(v); return isFinite(n) && n > 0 ? n : undefined; };
    const smiles = c.smiles ? String(c.smiles) : undefined;
    if (was) {
      was.n++;
      was.r.smiles ??= smiles; was.r.cas ??= c.cas ? String(c.cas) : undefined;
      // a solution and the neat liquid share a name: keep a value only while all uses agree
      if (was.r.density !== num(c.density)) was.r.density = undefined;
      if (was.r.molarity !== num(c.molarity)) was.r.molarity = undefined;
      continue;
    }
    m.set(k, { n: 1, r: { name, src: "Used before", smiles, cas: c.cas ? String(c.cas) : undefined, density: num(c.density), molarity: num(c.molarity), mw: smiles ? undefined : num(c.mw), role: c.role } });
  }
  return [...m.values()].sort((a, b) => b.n - a.n).map(({ r, n }) => ({ ...r, extra: n === 1 ? "in 1 experiment" : `in ${n} experiments` }));
}

const S: Array<[string, string]> = [
  ["THF", "tetrahydrofuran"], ["2-MeTHF", "2-methyltetrahydrofuran"], ["Et₂O", "diethyl ether"], ["MTBE", "tert-butyl methyl ether"], ["1,4-Dioxane", "dioxane"], ["DME", "1,2-dimethoxyethane"],
  ["DCM", "dichloromethane|CH2Cl2|methylene chloride"], ["DCE", "1,2-dichloroethane"], ["CHCl₃", "chloroform"], ["Toluene", "PhMe|Tol"], ["Chlorobenzene", "PhCl"], ["Benzene", "PhH"],
  ["MeOH", "methanol"], ["EtOH", "ethanol"], ["iPrOH", "isopropanol|2-propanol|IPA"], ["tBuOH", "tert-butanol"], ["HFIP", "hexafluoroisopropanol"], ["TFE", "2,2,2-trifluoroethanol"], ["H₂O", "water"],
  ["MeCN", "acetonitrile|ACN"], ["DMF", "N,N-dimethylformamide"], ["DMA", "N,N-dimethylacetamide|DMAc"], ["DMSO", "dimethyl sulfoxide"], ["NMP", "N-methyl-2-pyrrolidone"], ["Acetone", "propanone"], ["EtOAc", "ethyl acetate|EA"],
  ["Pentane", "n-pentane"], ["Hexane", "n-hexane|hexanes"], ["Heptane", "n-heptane"], ["Cyclohexane", "Cy"], ["Pyridine", "py"], ["AcOH", "acetic acid"],
];
export const COMMON_SOLVENTS: Reagent[] = S.map(([name, alias]) => ({ name, alias, src: "Solvent" as const, role: "solvent" as const, extra: alias.split("|")[0] }));

/** What a picked reagent puts into the ELN row. */
export function toCompound(r: Reagent, role: Role = "reactant"): ElnCompound {
  const c: ElnCompound = { name: r.name };
  if (r.smiles) c.smiles = r.smiles; else if (r.mw) c.mw = r.mw;
  if (r.cas) c.cas = r.cas;
  if (r.lot) c.lot = r.lot;
  if (role !== "solvent") { if (r.density) c.density = r.density; if (r.molarity) c.molarity = r.molarity; c.eq = 1; }
  if (role !== "reactant") c.role = role;
  return c;
}

/** Typed text is a structure only when it cannot be an abbreviation: NBS, DCC and NCS are names. */
export function looksLikeSmiles(s: string): boolean {
  return !/\s/.test(s) && !isCas(s) && (/[=#[\]@/\\]/.test(s) || /[a-z]1|\([A-Zcnops]/.test(s) || /^[CNOPSFIBcnos]{4,}$/.test(s)) && !/[,']/.test(s);
}
/** "THF, 5 mL" → name and volume text. */
export function splitVolume(s: string): { name: string; volume: string } {
  const m = /^(.+?)[,\s]\s*([\d.,]+\s*(?:mL|[µμu]L|L))$/i.exec(s.trim());
  return m ? { name: m[1].replace(/,$/, "").trim(), volume: m[2] } : { name: s.trim(), volume: "" };
}
