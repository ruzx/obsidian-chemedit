// How green is the solvent? The CHEM21 selection guide (Prat et al., Green Chem. 2016, 18, 288),
// as reproduced in the ACS GCI Pharmaceutical Roundtable's solvent guides.
//
// The ranking is the one after the expert discussion in that paper, not the default one.
// S/H/E are the safety, health and environment scores (1 = best, 10 = worst).

export type Rank = "recommended" | "problematic" | "hazardous" | "highly hazardous";

export interface SolventInfo {
  name: string;
  rank: Rank;
  s: number; h: number; e: number;
  /** other names and abbreviations that people write in a notebook */
  also?: string[];
  /** usual greener replacement; only where there is a well-known one */
  better?: string;
}

export const SOLVENTS: SolventInfo[] = [
  // water and alcohols
  { name: "Water", rank: "recommended", s: 1, h: 1, e: 1, also: ["H2O", "DI water", "deionised water", "deionized water"] },
  { name: "Methanol", rank: "recommended", s: 4, h: 7, e: 5, also: ["MeOH", "CH3OH"] },
  { name: "Ethanol", rank: "recommended", s: 4, h: 3, e: 3, also: ["EtOH"] },
  { name: "n-Propanol", rank: "problematic", s: 4, h: 4, e: 3, also: ["1-propanol", "nPrOH", "n-PrOH"] },
  { name: "Isopropanol", rank: "recommended", s: 4, h: 3, e: 3, also: ["IPA", "iPrOH", "i-PrOH", "2-propanol", "isopropyl alcohol"] },
  { name: "n-Butanol", rank: "recommended", s: 3, h: 4, e: 3, also: ["1-butanol", "nBuOH", "n-BuOH"] },
  { name: "Isobutanol", rank: "recommended", s: 3, h: 4, e: 3, also: ["i-BuOH", "2-methyl-1-propanol"] },
  { name: "tert-Butanol", rank: "recommended", s: 4, h: 3, e: 3, also: ["tBuOH", "t-BuOH", "2-methyl-2-propanol"] },
  { name: "Isoamyl alcohol", rank: "recommended", s: 3, h: 2, e: 3, also: ["3-methyl-1-butanol"] },
  { name: "Benzyl alcohol", rank: "problematic", s: 1, h: 2, e: 7, also: ["BnOH"] },
  { name: "Ethylene glycol", rank: "recommended", s: 1, h: 2, e: 5, also: ["MEG", "1,2-ethanediol"] },
  { name: "1,3-Propanediol", rank: "problematic", s: 1, h: 1, e: 7 },
  { name: "Glycerol", rank: "problematic", s: 1, h: 1, e: 7, also: ["glycerine", "glycerin"] },
  // ketones
  { name: "Acetone", rank: "recommended", s: 5, h: 3, e: 5, also: ["propan-2-one", "Me2CO"] },
  { name: "MEK", rank: "recommended", s: 5, h: 3, e: 3, also: ["butanone", "2-butanone", "methyl ethyl ketone"] },
  { name: "MIBK", rank: "recommended", s: 4, h: 2, e: 3, also: ["methyl isobutyl ketone", "4-methyl-2-pentanone"] },
  { name: "Cyclohexanone", rank: "problematic", s: 3, h: 2, e: 5 },
  // esters and lactones
  { name: "Methyl acetate", rank: "problematic", s: 5, h: 3, e: 5, also: ["MeOAc"] },
  { name: "Ethyl acetate", rank: "recommended", s: 5, h: 3, e: 3, also: ["EtOAc", "AcOEt", "ethyl ethanoate"] },
  { name: "n-Propyl acetate", rank: "recommended", s: 4, h: 2, e: 3, also: ["nPrOAc"] },
  { name: "Isopropyl acetate", rank: "recommended", s: 4, h: 2, e: 3, also: ["iPrOAc", "i-PrOAc", "IPAc"] },
  { name: "n-Butyl acetate", rank: "recommended", s: 4, h: 2, e: 3, also: ["nBuOAc", "n-BuOAc"] },
  { name: "Isobutyl acetate", rank: "recommended", s: 4, h: 2, e: 3 },
  { name: "Isoamyl acetate", rank: "recommended", s: 3, h: 1, e: 5 },
  { name: "γ-Valerolactone", rank: "problematic", s: 1, h: 5, e: 7, also: ["GVL", "gamma-valerolactone"] },
  { name: "Glycol diacetate", rank: "recommended", s: 1, h: 1, e: 5 },
  { name: "Diethyl succinate", rank: "problematic", s: 1, h: 5, e: 7 },
  // ethers
  { name: "Diethyl ether", rank: "highly hazardous", s: 10, h: 3, e: 7, also: ["Et2O", "ether", "ethoxyethane"], better: "2-MeTHF or CPME" },
  { name: "Diisopropyl ether", rank: "hazardous", s: 9, h: 3, e: 5, also: ["iPr2O", "DIPE"], better: "CPME or 2-MeTHF" },
  { name: "MTBE", rank: "hazardous", s: 8, h: 3, e: 5, also: ["TBME", "tert-butyl methyl ether", "methyl tert-butyl ether"], better: "CPME or 2-MeTHF" },
  { name: "ETBE", rank: "problematic", s: 7, h: 3, e: 3 },
  { name: "TAME", rank: "recommended", s: 6, h: 2, e: 3 },
  { name: "CPME", rank: "problematic", s: 7, h: 2, e: 5, also: ["cyclopentyl methyl ether"] },
  { name: "THF", rank: "problematic", s: 6, h: 7, e: 5, also: ["tetrahydrofuran"], better: "2-MeTHF (less peroxide-forming, from renewables)" },
  { name: "2-MeTHF", rank: "problematic", s: 6, h: 5, e: 3, also: ["Me-THF", "2-methyltetrahydrofuran", "MeTHF"] },
  { name: "1,4-Dioxane", rank: "hazardous", s: 7, h: 6, e: 3, also: ["dioxane", "dioxan"], better: "2-MeTHF, CPME or anisole" },
  { name: "Anisole", rank: "recommended", s: 4, h: 1, e: 5, also: ["methoxybenzene", "PhOMe"] },
  { name: "DME", rank: "hazardous", s: 7, h: 9, e: 3, also: ["1,2-dimethoxyethane", "glyme", "monoglyme"], better: "2-MeTHF or anisole" },
  // hydrocarbons
  { name: "Pentane", rank: "hazardous", s: 8, h: 3, e: 7, better: "heptane" },
  { name: "Hexane", rank: "hazardous", s: 8, h: 7, e: 7, also: ["n-hexane", "hexanes"], better: "heptane (no neurotoxicity)" },
  { name: "Heptane", rank: "problematic", s: 6, h: 2, e: 7, also: ["n-heptane"] },
  { name: "Cyclohexane", rank: "problematic", s: 6, h: 3, e: 7 },
  { name: "Methylcyclohexane", rank: "problematic", s: 6, h: 2, e: 7 },
  { name: "Benzene", rank: "highly hazardous", s: 6, h: 10, e: 3, also: ["PhH"], better: "toluene or anisole" },
  { name: "Toluene", rank: "problematic", s: 5, h: 6, e: 3, also: ["PhMe", "methylbenzene"] },
  { name: "Xylenes", rank: "problematic", s: 4, h: 2, e: 5, also: ["xylene", "o-xylene", "m-xylene", "p-xylene"] },
  { name: "D-Limonene", rank: "problematic", s: 4, h: 2, e: 7, also: ["limonene"] },
  { name: "Turpentine", rank: "problematic", s: 4, h: 2, e: 7 },
  { name: "p-Cymene", rank: "problematic", s: 4, h: 5, e: 5, also: ["cymene"] },
  // halogenated
  { name: "Dichloromethane", rank: "hazardous", s: 1, h: 7, e: 7, also: ["DCM", "CH2Cl2", "methylene chloride"], better: "EtOAc, 2-MeTHF or anisole" },
  { name: "Chloroform", rank: "highly hazardous", s: 2, h: 7, e: 5, also: ["CHCl3", "trichloromethane"], better: "EtOAc or 2-MeTHF" },
  { name: "Carbon tetrachloride", rank: "highly hazardous", s: 2, h: 7, e: 10, also: ["CCl4", "tetrachloromethane"], better: "another solvent entirely; it also destroys ozone" },
  { name: "1,2-Dichloroethane", rank: "highly hazardous", s: 4, h: 10, e: 3, also: ["DCE", "EDC", "dichloroethane"], better: "EtOAc, 2-MeTHF or MeCN" },
  { name: "Chlorobenzene", rank: "problematic", s: 3, h: 2, e: 7, also: ["PhCl", "MCB"] },
  // polar aprotic, acids, amines, rest
  { name: "Acetonitrile", rank: "problematic", s: 4, h: 3, e: 3, also: ["MeCN", "ACN", "CH3CN"] },
  { name: "DMF", rank: "hazardous", s: 3, h: 9, e: 5, also: ["dimethylformamide", "N,N-dimethylformamide"], better: "DMSO, dimethyl carbonate or Cyrene (DMF harms the unborn child)" },
  { name: "DMAc", rank: "hazardous", s: 1, h: 9, e: 5, also: ["DMA", "dimethylacetamide", "N,N-dimethylacetamide"], better: "DMSO or Cyrene (harms the unborn child)" },
  { name: "NMP", rank: "hazardous", s: 1, h: 9, e: 7, also: ["N-methylpyrrolidone", "N-methyl-2-pyrrolidone"], better: "DMSO, Cyrene or NBP (harms the unborn child; restricted in the EU)" },
  { name: "DMPU", rank: "problematic", s: 1, h: 6, e: 7 },
  { name: "DMSO", rank: "problematic", s: 1, h: 1, e: 5, also: ["dimethyl sulfoxide", "dimethylsulfoxide"] },
  { name: "Sulfolane", rank: "hazardous", s: 1, h: 9, e: 7, better: "dimethyl carbonate or propylene carbonate" },
  { name: "Dimethyl carbonate", rank: "recommended", s: 4, h: 1, e: 3, also: ["DMC"] },
  { name: "Ethylene carbonate", rank: "problematic", s: 1, h: 2, e: 7 },
  { name: "Propylene carbonate", rank: "problematic", s: 1, h: 2, e: 7, also: ["PC"] },
  { name: "Cyrene", rank: "problematic", s: 1, h: 2, e: 7, also: ["dihydrolevoglucosenone"] },
  { name: "HMPA", rank: "highly hazardous", s: 1, h: 9, e: 7, also: ["hexamethylphosphoramide"], better: "DMPU (a known cancer risk)" },
  { name: "Nitromethane", rank: "highly hazardous", s: 10, h: 2, e: 3, also: ["MeNO2"], better: "another solvent; it can detonate" },
  { name: "Formic acid", rank: "problematic", s: 3, h: 7, e: 3, also: ["HCOOH"] },
  { name: "Acetic acid", rank: "problematic", s: 3, h: 7, e: 3, also: ["AcOH", "HOAc"] },
  { name: "Acetic anhydride", rank: "problematic", s: 3, h: 7, e: 3, also: ["Ac2O"] },
  { name: "Pyridine", rank: "hazardous", s: 3, h: 2, e: 3, also: ["py"] },
  { name: "Triethylamine", rank: "hazardous", s: 6, h: 7, e: 3, also: ["Et3N", "TEA", "NEt3"] },
  { name: "2-Methoxyethanol", rank: "hazardous", s: 3, h: 9, e: 3, also: ["methyl cellosolve"], better: "ethanol or propylene glycol ethers (harms fertility)" },
  { name: "Ethyl lactate", rank: "problematic", s: 3, h: 4, e: 5, also: ["ethyl L-lactate"] },
  { name: "Lactic acid", rank: "problematic", s: 1, h: 4, e: 7 },
  { name: "Tetrahydrofurfuryl alcohol", rank: "hazardous", s: 1, h: 9, e: 5, also: ["THFA"] },
  { name: "Carbon disulfide", rank: "highly hazardous", s: 9, h: 7, e: 7, also: ["CS2"], better: "another solvent entirely" },
];

const norm = (s: string) => s.toLowerCase().replace(/[\s_]+/g, "").replace(/[-–—]/g, "").replace(/^\(|\)$/g, "");
const INDEX = new Map<string, SolventInfo>();
for (const s of SOLVENTS) { INDEX.set(norm(s.name), s); for (const a of s.also ?? []) if (!INDEX.has(norm(a))) INDEX.set(norm(a), s); }

/** Look a solvent up by the name as written in a notebook. Returns null when it is not in the guide. */
export function solventInfo(name: string): SolventInfo | null {
  const k = norm(String(name ?? ""));
  if (!k) return null;
  if (INDEX.has(k)) return INDEX.get(k)!;
  // "THF (anhydrous)", "dry DCM", "EtOAc/hexane 4:1" — try the words on their own
  for (const part of String(name).split(/[/,;:()]|\b(?:dry|anhydrous|abs\.?|absolute|degassed|aqueous|sat\.?|saturated)\b/i)) {
    const p = norm(part);
    if (p && INDEX.has(p)) return INDEX.get(p)!;
  }
  return null;
}

export const RANK_ORDER: Record<Rank, number> = { recommended: 0, problematic: 1, hazardous: 2, "highly hazardous": 3 };

/** Every solvent of a mixture, in the order written. */
export function solventsIn(text: string): Array<{ written: string; info: SolventInfo | null }> {
  return String(text ?? "")
    .split(/[/,;+]|\s+and\s+/i)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((written) => ({ written, info: solventInfo(written) }));
}

export const GUIDE_NOTE = "CHEM21 solvent guide (Prat et al., Green Chem. 2016, 18, 288). S/H/E: safety / health / environment, 1 is best, 10 worst.";
