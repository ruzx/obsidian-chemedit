// Look-up links for the context panel: "https://…{{smiles}}…" templates filled in with the compound.
export interface ContextLink { label: string; url: string }

export const DEFAULT_CONTEXT_LINKS: ContextLink[] = [
  { label: "PubChem", url: "https://pubchem.ncbi.nlm.nih.gov/#query={{smiles}}" },
];

export function expandLink(url: string, c: { smiles?: string; name?: string; inchikey?: string }): string {
  return url.replace(/\{\{\s*(smiles|name|inchikey)\s*\}\}/gi, (_m, k: string) => encodeURIComponent((c as Record<string, string | undefined>)[k.toLowerCase()] ?? ""));
}

/** A link is usable when every placeholder it contains has a value. */
export function linkUsable(url: string, c: { smiles?: string; name?: string; inchikey?: string }): boolean {
  return [...url.matchAll(/\{\{\s*(smiles|name|inchikey)\s*\}\}/gi)].every((m) => !!(c as Record<string, string | undefined>)[m[1].toLowerCase()]);
}
