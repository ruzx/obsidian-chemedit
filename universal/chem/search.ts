// Lab-wide search: one box that understands names/codes/CAS (text), SMILES or a drawn structure
// (substructure or exact), molecular formulas (C9H8O4) and masses (180.16 → MW or exact mass).

import { parseAny, docToSmiles } from "./index";
import { computeProperties, substructureMatch, type MolProps } from "./props";
import type { ChemDoc } from "./model";

export type StructMode = "substructure" | "exact";

export interface LabQuery {
  /** lower-case words, every one must appear in the record's text */
  words: string[];
  /** structure from a drawing or from SMILES typed in the box */
  struct: ChemDoc | null;
  structSmiles: string;
  /** the structure was read from the typed text (so the words still count as a name search too) */
  structTyped: boolean;
  /** Hill formula, compared without spaces and case-sensitive */
  formula: string | null;
  /** mass with its tolerance (± Da) */
  mass: { value: number; tol: number } | null;
}

export interface SearchTarget { text: string; smiles: string[] }
export type MatchKind = "text" | "substructure" | "exact" | "formula" | "mass";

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
  return { words, struct, structSmiles: struct ? safeSmiles(struct) : "", structTyped: !!struct && !drawn, formula, mass };
}

function safeSmiles(d: ChemDoc) { try { return docToSmiles(d); } catch { return ""; } }

const docCache = new Map<string, { doc: ChemDoc; props: MolProps | null; canon: string } | null>();
function parsed(smiles: string) {
  if (!docCache.has(smiles)) {
    try { const doc = parseAny(smiles, "smiles"); docCache.set(smiles, { doc, props: computeProperties(doc), canon: safeSmiles(doc) }); }
    catch { docCache.set(smiles, null); }
    if (docCache.size > 5000) docCache.delete(docCache.keys().next().value!);
  }
  return docCache.get(smiles)!;
}

/** How a record matches the query (first reason wins), or null. With a structure, formula or mass in the query,
 *  only the chemistry decides; otherwise every word must be in the record's text. */
export function matchTarget(t: SearchTarget, q: LabQuery, mode: StructMode = "substructure"): MatchKind | null {
  const chem = q.struct || q.formula || q.mass;
  if (chem) {
    for (const s of t.smiles) {
      if (!s) continue;
      const p = parsed(s);
      if (!p) continue;
      if (q.struct) {
        if (mode === "exact" ? p.canon !== "" && p.canon === q.structSmiles : substructureMatch(p.doc, q.struct)) return mode;
      } else if (q.formula && p.props && p.props.formula.replace(/[+-]\d*$/, "") === q.formula) return "formula";
      else if (q.mass && p.props && (Math.abs(p.props.mw - q.mass.value) <= q.mass.tol || Math.abs(p.props.exactMass - q.mass.value) <= q.mass.tol)) return "mass";
    }
    // a formula-like or SMILES-like word can still be a name or code ("C60", "EXP-012")
    if ((!q.struct || q.structTyped) && q.words.length && q.words.every((w) => t.text.includes(w))) return "text";
    return null;
  }
  return q.words.length && q.words.every((w) => t.text.includes(w)) ? "text" : null;
}
