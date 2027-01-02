// The text of a 3D card on the Canvas: one ```chem3d block with its option lines and its structure.
import type { ChemDoc } from "./model";
import { computeProperties, docToMolfile, docToSmiles, parseAny } from "./index";

const OPTION = /^\s*(style|hydrogens|labels|height|spin|turn|zoom)\s*:/i;

/** A card that is one code block: its language, option lines (chem3d only) and structure. */
export function readCard(text: string): { lang: string; options: string[]; body: string } | null {
  const lines = text.trim().split(/\r?\n/), open = /^(`{3,}|~{3,})\s*([\w-]+)\s*$/.exec(lines[0]);
  if (!open || lines.length < 3) return null;
  const end = lines.findIndex((l, i) => i > 0 && l.trim().startsWith(open[1]));
  if (end !== lines.length - 1) return null;
  const inside = lines.slice(1, end), lang = open[2].toLowerCase();
  let k = 0;
  if (lang === "chem3d") while (k < inside.length && (!inside[k].trim() || OPTION.test(inside[k]))) k++;
  return { lang, options: inside.slice(0, k).filter((l) => l.trim()), body: inside.slice(k).join("\n") };
}

export const writeCard = (options: string[], body: string) => ["```chem3d", ...options, body.replace(/\s+$/, ""), "```"].join("\n");

/** Option lines with some of them replaced. */
export function setOptions(options: string[], now: Record<string, string>): string[] {
  const name = (l: string) => l.split(":")[0].trim().toLowerCase();
  return [...options.filter((l) => !(name(l) in now)), ...Object.entries(now).map(([k, v]) => `${k}: ${v}`)];
}

/** SMILES when it says everything about the molecule, otherwise a Molfile. */
export function bodyOf(doc: ChemDoc): string {
  try {
    const smiles = docToSmiles(doc), back = parseAny(smiles, "smiles");
    const a = computeProperties(doc), b = computeProperties(back);
    if (a && b && a.formula === b.formula && doc.atoms.length === back.atoms.length) return smiles;
  } catch { /* a Molfile then */ }
  return docToMolfile(doc, "Structure");
}
