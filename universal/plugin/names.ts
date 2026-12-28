// Name -> SMILES via OPSIN (IUPAC names) with PubChem fallback (trivial names).
import { requestUrl } from "obsidian";
import { iupacOf } from "./bridges/types";
import { casFrom } from "../chem/reagents";

export async function resolveName(name: string): Promise<string | null> {
  const q = name.trim();
  if (!q) return null;
  try {
    const r = await requestUrl({ url: `https://opsin.ch.cam.ac.uk/opsin/${encodeURIComponent(q)}.smi`, throw: false });
    if (r.status === 200 && r.text.trim()) return r.text.trim();
  } catch { /* offline */ }
  for (const prop of ["SMILES", "IsomericSMILES", "CanonicalSMILES"]) {
    try {
      const r = await requestUrl({ url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(q)}/property/${prop}/TXT`, throw: false });
      if (r.status === 200 && r.text.trim()) return r.text.trim().split("\n")[0].trim();
    } catch { /* offline */ }
  }
  return null;
}

export async function iupacName(smiles: string): Promise<string | null> {
  try {
    const r = await requestUrl({ url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/smiles/${encodeURIComponent(smiles)}/property/IUPACName/JSON`, throw: false });
    if (r.status === 200) return iupacOf(r.json) || null;
  } catch { /* offline */ }
  return null;
}

const GHS: Record<string, string> = { GHS01: "💣", GHS02: "🔥", GHS03: "🧪", GHS04: "🧪", GHS05: "🧪", GHS06: "☠️", GHS07: "⚠️", GHS08: "⚕️", GHS09: "🌳" };
/** GHS hazard symbols from PubChem, in the form ChemEdit 1.x stored them. null = nothing found. */
export async function lookupGhs(c: { name?: string; smiles?: string }): Promise<string[] | null> {
  const base = "https://pubchem.ncbi.nlm.nih.gov/rest", smiles = c.smiles?.trim(), name = c.name?.trim();
  if (!smiles && !name) return null;
  try {
    const r = await requestUrl(smiles
      ? { url: `${base}/pug/compound/smiles/cids/JSON`, throw: false, method: "POST", contentType: "application/x-www-form-urlencoded", body: "smiles=" + encodeURIComponent(smiles) }
      : { url: `${base}/pug/compound/name/${encodeURIComponent(name!)}/cids/JSON`, throw: false });
    const cid = r.status === 200 ? (r.json as { IdentifierList?: { CID?: number[] } } | null)?.IdentifierList?.CID?.[0] : 0;
    if (!cid) return null;
    const g = await requestUrl({ url: `${base}/pug_view/data/compound/${cid}/JSON?heading=GHS+Classification`, throw: false });
    if (g.status !== 200) return null;
    const codes = new Set(JSON.stringify(g.json).match(/GHS0[1-9]/g) ?? []), out = [...new Set([...codes].sort().map((x) => GHS[x]))];
    return out.length ? out : null;
  } catch { return null; }
}

/** CAS number from PubChem: by structure when there is one (exact), else by name. PubChem lists CAS numbers as synonyms,
 *  so the first valid one is taken; the caller should tell the user to check it against the bottle. */
export async function lookupCas(c: { name?: string; smiles?: string }): Promise<string | null> {
  const synonyms = async (path: string, body?: string): Promise<string | null> => {
    try {
      const r = await requestUrl({ url: `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/${path}/synonyms/JSON`, throw: false, ...(body ? { method: "POST", contentType: "application/x-www-form-urlencoded", body } : {}) });
      if (r.status !== 200) return null;
      const j = r.json as { InformationList?: { Information?: Array<{ Synonym?: unknown }> } } | null;
      return casFrom(j?.InformationList?.Information?.[0]?.Synonym);
    } catch { return null; }
  };
  const smiles = c.smiles?.trim(), name = c.name?.trim();
  return (smiles ? await synonyms("smiles", "smiles=" + encodeURIComponent(smiles)) : null) ?? (name && !smiles ? await synonyms(`name/${encodeURIComponent(name)}`) : null);
}
