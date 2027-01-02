// Structure search (fragment, SMARTS pattern or similar structures) over the whole vault: ELN reactants/products, compound records (front-matter smiles),
// ```smiles / ```mol / ```chemedit blocks and structure files (.mol .sdf .cdxml .ket .cml .mol2 .smi …).

import { App, TFile } from "obsidian";
import { parseAny, formatForExtension } from "../chem/index";
import { matchPrepared, prepareSearch, type SearchMol } from "../chem/props";
import { SIMILAR } from "../chem/search";
import { fingerprint, hasSmarts, similarity, type Smarts } from "../chem/smarts";
import type { ChemDoc } from "../chem/model";
import { parseElnYaml } from "./eln";
import { str } from "../chem/util";

export interface VaultHit { file: TFile; data: string; fmt: string; where: string; /** 0 to 1, for a search by similarity */ like?: number }
interface Entry { data: string; fmt: string; where: string }

const FILE_EXTS = new Set(["mol", "sdf", "sd", "cdxml", "ket", "cml", "mol2", "smi", "chemedit", "rxn"]);
const INDEX = new Map<string, Entry[]>();
const DOCS = new Map<string, SearchMol | null>();
/** What to look for: a fragment, a SMARTS pattern, or structures like this one (best first). */
export type VaultQuery = { doc: ChemDoc; similar?: boolean } | { smarts: Smarts };

function entriesOfNote(txt: string, fm: Record<string, unknown> | undefined): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  const add = (data: string, fmt: string, where: string) => { const k = fmt + "|" + data.trim(); if (data.trim() && !seen.has(k)) { seen.add(k); out.push({ data: data.trim(), fmt, where }); } };
  if (fm?.smiles) add(str(fm.smiles), "smiles", "Compound record");
  for (const m of txt.matchAll(/```(eln|smiles|mol|chemedit)\s*\n([\s\S]*?)\n```/g)) {
    if (m[1] === "eln") {
      try {
        const d = parseElnYaml(m[2]);
        for (const c of d.reactants ?? []) if (c.smiles) add(String(c.smiles), "smiles", c.role && c.role !== "reactant" ? `ELN ${c.role}` : "ELN reactant");
        for (const c of d.products ?? []) if (c.smiles) add(String(c.smiles), "smiles", "ELN product");
      } catch { /* not an ELN block */ }
    } else add(m[2], m[1] === "mol" ? "mol" : m[1] === "chemedit" ? "chemedit" : "smiles", "Structure block");
  }
  return out;
}

async function entriesOf(app: App, f: TFile): Promise<Entry[]> {
  const key = f.path + "@" + f.stat.mtime;
  const hit = INDEX.get(key);
  if (hit) return hit;
  let out: Entry[] = [];
  const ext = f.extension.toLowerCase();
  if (ext === "md") {
    const cache = app.metadataCache.getFileCache(f);
    const fm = cache?.frontmatter;
    const hasCode = !!cache?.sections?.some((s) => s.type === "code");
    if (fm?.smiles || hasCode) out = entriesOfNote(hasCode ? await app.vault.cachedRead(f) : "", fm);
  } else if (FILE_EXTS.has(ext) && f.stat.size < 400_000) {
    let t = await app.vault.cachedRead(f);
    if (ext === "sdf" || ext === "sd") { const i = t.indexOf("$$$$"); if (i > 0) t = t.slice(0, i); }
    out = t.trim() ? [{ data: t, fmt: ext === "sdf" || ext === "sd" ? "mol" : formatForExtension(ext), where: "Structure file" }] : [];
  }
  if (INDEX.size > 20000) INDEX.clear();
  INDEX.set(key, out);
  return out;
}

function docOf(e: Entry): SearchMol | null {
  const k = e.fmt + "|" + e.data;
  if (DOCS.has(k)) return DOCS.get(k) ?? null;
  let d: SearchMol | null = null;
  try { const doc = parseAny(e.data, e.fmt as never); if (doc.atoms.length) d = prepareSearch(doc); } catch { d = null; }
  if (DOCS.size > 5000) DOCS.clear();
  DOCS.set(k, d);
  return d;
}

/** All notes/files that hold what `query` asks for (one hit per file, first matching structure; the most similar one for a search by similarity). */
export async function searchVault(app: App, query: VaultQuery, onProgress?: (done: number, total: number) => void, limit = 200): Promise<VaultHit[]> {
  const files = app.vault.getFiles().filter((f) => f.extension === "md" || FILE_EXTS.has(f.extension.toLowerCase()));
  const hits: VaultHit[] = [];
  const q = "doc" in query ? prepareSearch(query.doc) : null, near = q && "doc" in query && query.similar ? fingerprint(q) : null;
  const score = (d: SearchMol): number => near ? similarity(fingerprint(d), near) : (q ? matchPrepared(d, q) : "smarts" in query && hasSmarts(d, query.smarts)) ? 1 : 0;
  let t0 = performance.now(), i = 0;
  for (const f of files) {
    i++;
    let best: VaultHit | null = null;
    for (const e of await entriesOf(app, f)) {
      const d = docOf(e);
      if (!d) continue;
      let v = 0;
      try { v = score(d); } catch { v = 0; }
      if (v < (near ? SIMILAR : 1) || (best && v <= (best.like ?? 1))) continue;
      best = { file: f, data: e.data, fmt: e.fmt, where: e.where, ...(near ? { like: v } : {}) };
      if (!near) break;
    }
    if (best) hits.push(best);
    if (!near && hits.length >= limit) break; // for a list by similarity the best ones may come last
    if (performance.now() - t0 > 30) { onProgress?.(i, files.length); await new Promise((r) => window.setTimeout(r, 0)); t0 = performance.now(); }
  }
  hits.sort((a, b) => (b.like ?? 0) - (a.like ?? 0) || a.file.basename.localeCompare(b.file.basename, undefined, { numeric: true }));
  return hits.slice(0, limit);
}
