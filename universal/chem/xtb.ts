// Talking to the free quantum-chemistry program xtb (GFN2-xTB, Grimme group): the command it gets, and what its results mean.
// The program itself is not part of ChemEdit, and ChemEdit does not start it: the reader does.
import { atomicNumber } from "./elements";
import { covalentRadius, Model3D } from "./geom3d";

/** Solvents of the ALPB model for GFN2-xTB, by the name xtb uses. */
export const XTB_SOLVENTS: Record<string, string> = {
  none: "No solvent (vacuum)", water: "Water", methanol: "Methanol", dmso: "DMSO", dmf: "DMF", acetonitrile: "Acetonitrile", acetone: "Acetone", thf: "THF", dioxane: "1,4-Dioxane", ether: "Diethyl ether",
  ethylacetate: "Ethyl acetate", ch2cl2: "Dichloromethane", chcl3: "Chloroform", toluene: "Toluene", benzene: "Benzene", hexane: "Hexane", octanol: "1-Octanol", nitromethane: "Nitromethane", phenol: "Phenol", aniline: "Aniline",
};
/** "in water", "in THF", "in vacuum" */
export const inSolvent = (id: string) => (id === "none" ? "in vacuum" : `in ${(XTB_SOLVENTS[id] ?? id).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`);
export type XtbJob = "opt" | "free";

/** Number of unpaired electrons: what the drawing says, and never one that the number of electrons rules out. */
export function unpaired(m: Model3D): number {
  const radicals = m.atoms.reduce((s, a) => s + (a.radical ?? 0), 0), e = m.atoms.reduce((s, a) => s + atomicNumber(a.el) - a.charge, 0);
  return (radicals + e) % 2 === 0 ? radicals : radicals + 1;
}
export const totalCharge = (m: Model3D) => m.atoms.reduce((s, a) => s + a.charge, 0);

/** Why xtb cannot take this structure; "" when it can. */
export function xtbProblem(m: Model3D): string {
  if (m.atoms.length > 300) return `Too large for xtb here: ${m.atoms.length} atoms, the most is 300.`;
  const odd = m.atoms.find((a) => a.label || !atomicNumber(a.el));
  if (odd) return "xtb needs real atoms: R groups and query atoms have no energy.";
  const heavy = m.atoms.find((a) => atomicNumber(a.el) > 86);
  return heavy ? `GFN2-xTB has no parameters for ${heavy.el}.` : "";
}

export function xtbArgs(file: string, m: Model3D, solvent: string, job: XtbJob): string[] {
  return [file, "--gfn", "2", "--chrg", String(totalCharge(m)), "--uhf", String(unpaired(m)), ...(solvent && solvent !== "none" ? ["--alpb", solvent] : []), job === "free" ? "--ohess" : "--opt", "--norestart"];
}

export const HARTREE = 627.509474;
export interface XtbResult {
  /** kcal/mol, solvent included */
  energy: number;
  /** free energy at 25 °C, kcal/mol (job "free") */
  free?: number;
  /** HOMO-LUMO gap, eV */
  gap?: number;
  /** Debye */
  dipole?: number;
  /** a minimum has none */
  imaginary?: number;
  x: Float64Array;
}

const METAL = (el: string) => { const z = atomicNumber(el); return !(z <= 2 || (z >= 5 && z <= 10) || (z >= 14 && z <= 18) || (z >= 33 && z <= 36) || (z >= 52 && z <= 54)); };
/** Bonds that are there in one shape and not in the other, by distance; bonds to metals are left out, their length says little. */
export function changedBonds(m: Model3D, x: ArrayLike<number>): string[] {
  const out: string[] = [], A = m.atoms, near = new Set(m.bonds.map((b) => Math.min(b.a, b.b) * A.length + Math.max(b.a, b.b)));
  for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) {
    if (METAL(A[i].el) || METAL(A[j].el)) continue;
    const d = Math.hypot(x[3 * i] - x[3 * j], x[3 * i + 1] - x[3 * j + 1], x[3 * i + 2] - x[3 * j + 2]), sum = covalentRadius(A[i].el) + covalentRadius(A[j].el), had = near.has(i * A.length + j);
    if (had ? d > 1.35 * sum : d < 1.12 * sum + (A[i].el === "H" && A[j].el === "H" ? 0.25 : 0)) out.push(`${A[i].el}–${A[j].el} ${had ? "broken" : "formed"} (${d.toFixed(2)} Å)`);
  }
  return out;
}
