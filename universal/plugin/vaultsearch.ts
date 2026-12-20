// Substructure search over the whole vault: ELN reactants/products, compound records (front-matter smiles),
// ```smiles / ```mol / ```chemedit blocks and structure files (.mol .sdf .cdxml .ket .cml .mol2 .smi …).

import { App, TFile } from "obsidian";
import { parseAny, formatForExtension } from "../chem/index";
import { substructureMatch } from "../chem/props";
import type { ChemDoc } from "../chem/model";
import { parseElnYaml } from "./eln";
import { str } from "../chem/util";

export interface VaultHit { file: TFile; data: string; fmt: string; where: string }
interface Entry { data: string; fmt: string; where: string }

const FILE_EXTS = new Set(["mol", "sdf", "sd", "cdxml", "ket", "cml", "mol2", "smi", "chemedit", "rxn"]);
const INDEX = new Map<string, Entry[]>();
const DOCS = new Map<string, ChemDoc | null>();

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
    const fm = cache?.frontmatter as Record<string, unknown> | undefined;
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

function docOf(e: Entry): ChemDoc | null {
  const k = e.fmt + "|" + e.data;
  if (DOCS.has(k)) return DOCS.get(k) ?? null;
  let d: ChemDoc | null = null;
  try { d = parseAny(e.data, e.fmt as never); if (!d.atoms.length) d = null; } catch { d = null; }
  if (DOCS.size > 5000) DOCS.clear();
  DOCS.set(k, d);
  return d;
}

/** All notes/files that contain `query` as a substructure (one hit per file, first matching structure). */
export async function searchVault(app: App, query: ChemDoc, onProgress?: (done: number, total: number) => void, limit = 200): Promise<VaultHit[]> {
  const files = app.vault.getFiles().filter((f) => f.extension === "md" || FILE_EXTS.has(f.extension.toLowerCase()));
  const hits: VaultHit[] = [];
  let t0 = performance.now(), i = 0;
  for (const f of files) {
    i++;
    for (const e of await entriesOf(app, f)) {
      const d = docOf(e);
      if (!d) continue;
      let ok = false;
      try { ok = substructureMatch(d, query); } catch { ok = false; }
      if (ok) { hits.push({ file: f, data: e.data, fmt: e.fmt, where: e.where }); break; }
    }
    if (hits.length >= limit) break;
    if (performance.now() - t0 > 30) { onProgress?.(i, files.length); await new Promise((r) => window.setTimeout(r, 0)); t0 = performance.now(); }
  }
  hits.sort((a, b) => a.file.basename.localeCompare(b.file.basename, undefined, { numeric: true }));
  return hits;
}
