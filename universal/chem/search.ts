// Lab-wide search: one box that understands names/codes/CAS (text), SMILES or a drawn structure
// (substructure, exact or similar), SMARTS patterns, molecular formulas (C9H8O4) and masses (180.16 → MW or exact mass).

import { parseAny, docToSmiles } from "./index";
import { computeProperties, matchPrepared, prepareSearch, type MolProps, type SearchMol } from "./props";
import { fingerprint, hasSmarts, parseSmarts, similarity, type Smarts } from "./smarts";
import type { ChemDoc } from "./model";

export type StructMode = "substructure" | "exact" | "similar";
/** Two molecules that share this much of their surroundings (ECFP4, Tanimoto) are called similar. */
export const SIMILAR = 0.35;

export interface LabQuery {
  /** lower-case words, every one must appear in the record's text */
  words: string[];
  /** structure from a drawing or from SMILES typed in the box */
  struct: ChemDoc | null;
  structSmiles: string;
  /** the structure was read from the typed text (so the words still count as a name search too) */
  structTyped: boolean;
  /** a SMARTS pattern: typed after "smarts:", or a text that is one and is not a SMILES */
  pattern: Smarts | null;
  /** what is wrong with a pattern typed after "smarts:" */
  problem: string;
  /** Hill formula, compared without spaces and case-sensitive */
  formula: string | null;
  /** mass with its tolerance (± Da) */
  mass: { value: number; tol: number } | null;
}

export interface SearchTarget { text: string; smiles: string[] }
export type MatchKind = "text" | "substructure" | "exact" | "similar" | "pattern" | "formula" | "mass";

const FORMULA = /^(?:[A-Z][a-z]?\d*){2,}$/;
const SMILES_CHARS = /^[A-Za-z0-9@+\-[\]()=#$\\/%.:*]+$/;

/** Normalise a formula to Hill order (C, H, then alphabetical), e.g. "H2O" stays, "O4C9H8" → "C9H8O4". */
export function hillFormula(f: string): string | null {
  if (!FORMULA.test(f)) return null;
  const counts = new Map<string, number>();
  for (const m of f.matchAll(/([A-Z][a-z]?)(\d*)/g)) counts.set(m[1], (counts.get(m[1]) ?? 0) + (m[2] ? parseInt(m[2], 10) : 1));
  const keys = [...counts.keys()].sort((a, b) => {
    if (counts.has("C")) { const pa = a === "C" ? 0 : a === "H" ? 1 : 2, pb = b === "C" ? 0 : b === "H" ? 1 : 2; if (pa !== pb) return pa - pb; }
    return a.localeCompare(b);
  });
  return keys.map((k) => k + (counts.get(k)! > 1 ? counts.get(k) : "")).join("");
}

/** Read what was typed (and an optional drawn structure) into a query. */
export function parseLabQuery(raw: string, drawn: ChemDoc | null = null): LabQuery {
  const q = raw.trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  let struct = drawn, formula: string | null = null, mass: LabQuery["mass"] = null;
  const single = q && !/\s/.test(q) ? q : "";
  const asked = /^smarts\s*[:=]\s*(.+)$/i.exec(q);
  if (asked) {
    let pattern: Smarts | null = null, problem = "";
    try { pattern = parseSmarts(asked[1]); } catch (e) { problem = e instanceof Error ? e.message : String(e); }
    return { words: pattern ? [] : words, struct: null, structSmiles: "", structTyped: false, pattern, problem, formula: null, mass: null };
  }
  let pattern: Smarts | null = null;
  const mm = /^(?:m(?:w|ass)?\s*[:=]?\s*)?(\d+(?:[.,]\d+)?)$/i.exec(q);
  if (mm) {
    const s = mm[1].replace(",", ".");
    const dec = s.includes(".") ? s.split(".")[1].length : 0;
    mass = { value: parseFloat(s), tol: dec >= 3 ? 0.005 : dec === 2 ? 0.05 : 0.5 };
  } else if (single && /\d/.test(single) && FORMULA.test(single)) {
    formula = hillFormula(single);
  }
  // SMILES typed in the box: only when it looks like chemistry (bonds, rings, branches, brackets, aromatic atoms)
  if (!struct && single && !mass && SMILES_CHARS.test(single) && /[=#()[\]]|[cnos]\d|^[CNOSPFIBr][a-z]?\d?[A-Z]/.test(single)) {
    try { const d = parseAny(single, "smiles"); if (d.atoms.length >= 2) struct = d; } catch { /* plain text */ }
  }
  if (!struct && single && !mass && !formula && /[[\]]/.test(single)) try { pattern = parseSmarts(single); } catch { /* plain text */ }
  return { words, struct, structSmiles: struct ? safeSmiles(struct) : "", structTyped: !!struct && !drawn, pattern, problem: "", formula, mass };
}

function safeSmiles(d: ChemDoc) { try { return docToSmiles(d); } catch { return ""; } }

const docCache = new Map<string, { search: SearchMol; props: MolProps | null; canon: string } | null>();
function parsed(smiles: string) {
  if (!docCache.has(smiles)) {
    try { const doc = parseAny(smiles, "smiles"); docCache.set(smiles, { search: prepareSearch(doc), props: computeProperties(doc), canon: safeSmiles(doc) }); }
    catch { docCache.set(smiles, null); }
    if (docCache.size > 5000) docCache.delete(docCache.keys().next().value!);
  }
  return docCache.get(smiles)!;
}

const queries = new WeakMap<ChemDoc, SearchMol>();
/** The structure asked for, prepared once per search. */
export function queryMol(d: ChemDoc): SearchMol { let m = queries.get(d); if (!m) queries.set(d, (m = prepareSearch(d))); return m; }

/** How similar the best structure of a record is to the one asked for, 0 to 1. */
export function likeness(smiles: string[], q: LabQuery): number {
  if (!q.struct) return 0;
  const f = fingerprint(queryMol(q.struct));
  return Math.max(0, ...smiles.map((s) => { const p = s ? parsed(s) : null; return p ? similarity(fingerprint(p.search), f) : 0; }));
}

/** How a record matches the query (first reason wins), or null. With a structure, formula or mass in the query,
 *  only the chemistry decides; otherwise every word must be in the record's text. */
export function matchTarget(t: SearchTarget, q: LabQuery, mode: StructMode = "substructure"): MatchKind | null {
  const chem = q.struct || q.pattern || q.formula || q.mass;
  if (chem) {
    for (const s of t.smiles) {
      if (!s) continue;
      const p = parsed(s);
      if (!p) continue;
      if (q.struct) {
        if (mode === "exact" ? p.canon !== "" && p.canon === q.structSmiles : mode === "similar" ? similarity(fingerprint(p.search), fingerprint(queryMol(q.struct))) >= SIMILAR : matchPrepared(p.search, queryMol(q.struct))) return mode;
      } else if (q.pattern) { if (hasSmarts(p.search, q.pattern)) return "pattern"; } else if (q.formula && p.props && p.props.formula.replace(/[+-]\d*$/, "") === q.formula) return "formula";
      else if (q.mass && p.props && (Math.abs(p.props.mw - q.mass.value) <= q.mass.tol || Math.abs(p.props.exactMass - q.mass.value) <= q.mass.tol)) return "mass";
    }
    // a formula-like or SMILES-like word can still be a name or code ("C60", "EXP-012")
    if ((!q.struct || q.structTyped) && q.words.length && q.words.every((w) => t.text.includes(w))) return "text";
    return null;
  }
  return q.words.length && q.words.every((w) => t.text.includes(w)) ? "text" : null;
}
