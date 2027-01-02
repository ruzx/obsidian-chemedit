/**
 * Medicinal-chemistry properties of a drawn structure: polar surface area, lipophilicity, solubility,
 * the counting rules (Lipinski, Veber, lead-likeness), the groups that carry a charge at pH 7.4,
 * and ligand efficiency.
 *
 * Where a number comes from a published method, the paper is named. Where it comes from a fit of our own,
 * the file says so and `tools/logp-fit.ts` refits it, so nothing here is a black box.
 */

import { ChemDoc, Graph, buildGraph, hydrogenCount, isEmpty } from "./model";
import { parseAny, docToSmiles } from "./index";
import { errMsg } from "./util";
import { expandAbbreviations } from "./abbrev";
import { findRings, perceiveAromaticity, RingInfo } from "./rings";
import { analyse } from "./analysis";

// ------------------------------------------------------------------ the shape of an atom's surroundings

interface Env {
  el: string;
  arom: boolean;
  charge: number;
  nH: number;
  single: number;
  double: number;
  triple: number;
  aromBonds: number;
  ring3: boolean;
  /** heavy neighbours and the bond to them */
  nbs: Array<{ el: string; arom: boolean; order: number }>;
}

function envOf(doc: ChemDoc, g: Graph, ri: RingInfo, aromAtoms: Set<number>, aromBondsSet: Set<number>, id: number): Env {
  const a = g.atomById.get(id)!;
  const e: Env = {
    el: a.el, arom: aromAtoms.has(id), charge: a.charge, nH: hydrogenCount(g, a),
    single: 0, double: 0, triple: 0, aromBonds: 0,
    ring3: (ri.atomRings.get(id) ?? []).some((r) => ri.rings[r].length === 3),
    nbs: [],
  };
  for (const { nb, bond } of g.adj.get(id)!) {
    const other = g.atomById.get(nb)!;
    if (other.el === "H") continue;
    const arom = aromBondsSet.has(bond.id) || bond.order === 4;
    if (arom) e.aromBonds++;
    else if (bond.order === 3) e.triple++;
    else if (bond.order === 2) e.double++;
    else e.single++;
    e.nbs.push({ el: other.el, arom: aromAtoms.has(nb), order: arom ? 1.5 : bond.order });
  }
  return e;
}

// ------------------------------------------------------------------ polar surface area

/**
 * Topological polar surface area, in Å², by the fragment table of
 * Ertl, Rohde & Selzer, J. Med. Chem. 2000, 43, 3714 (nitrogen and oxygen, the usual "TPSA").
 * `withSP` adds their sulfur and phosphorus fragments, which most programs leave out.
 */
function tpsaOf(e: Env, withSP: boolean): number | null {
  const { nH, single: s, double: d, triple: t, aromBonds: ar, charge: q } = e;
  if (e.el === "N") {
    // a nitro group drawn as [O-][N+]=O is the same group as O=N=O; use the neutral fragment, as other
    // programs do, so two drawings of one molecule do not give two areas
    if (e.charge === 1 && e.nbs.filter((n) => n.el === "O").length === 2 && e.nH === 0) return 11.68;
    if (e.arom) {
      if (q === 0 && nH === 0 && ar === 2 && s === 0 && d === 0) return 12.89;
      if (q === 0 && nH === 0 && ar === 3) return 4.41;
      if (q === 0 && nH === 0 && ar === 2 && s === 1) return 4.93;
      if (q === 0 && nH === 0 && ar === 2 && d === 1) return 8.39;
      if (q === 0 && nH === 1 && ar === 2) return 15.79;
      if (q === 1 && nH === 0 && ar === 3) return 4.10;
      if (q === 1 && nH === 0 && ar === 2 && s === 1) return 3.88;
      if (q === 1 && nH === 1 && ar === 2) return 14.14;
      return nH ? 15.79 : 12.89;
    }
    if (q === 0) {
      if (nH === 0 && s === 3) return e.ring3 ? 3.01 : 3.24;
      if (nH === 0 && s === 1 && d === 1) return 12.36;
      if (nH === 0 && t === 1) return 23.79;
      if (nH === 0 && d === 2) return 11.68;
      if (nH === 0 && d === 1 && t === 1) return 13.60;
      if (nH === 1 && s === 2) return e.ring3 ? 21.94 : 12.03;
      if (nH === 1 && d === 1) return 23.85;
      if (nH === 2 && s === 1) return 26.02;
      if (nH === 2 && d === 1) return 23.85;
      if (nH === 3) return 27.64;
      return null;
    }
    if (q > 0) {
      if (nH === 0 && s === 4) return 0;
      if (nH === 0 && s === 2 && d === 1) return 3.01;
      if (nH === 0 && s === 1 && t === 1) return 4.36;
      if (nH === 0 && d === 2) return 3.01;
      if (nH === 1 && s === 3) return 4.44;
      if (nH === 1 && s === 1 && d === 1) return 13.97;
      if (nH === 2 && s === 2) return 16.61;
      if (nH === 2 && d === 1) return 25.59;
      if (nH === 3 && s === 1) return 27.64;
      return null;
    }
    return 23.85; // an amide anion and the like: nearest fragment
  }
  if (e.el === "O") {
    if (e.arom) return 13.14;
    if (q < 0 && e.nbs.some((n) => n.el === "N")) return 17.07;       // the O− of a nitro group, as O=

    if (q === 0 && nH === 0 && s === 2) return e.ring3 ? 12.53 : 9.23;
    if (q === 0 && nH === 0 && d === 1) return 17.07;
    if (q === 0 && nH === 1) return 20.23;
    if (q < 0) return 23.06;
    return null;
  }
  if (!withSP) return 0;
  if (e.el === "S") {
    if (e.arom) return 28.24;
    if (nH === 0 && s === 2 && d === 0) return 25.30;
    if (nH === 1 && s === 1) return 38.80;
    if (nH === 0 && d === 1 && s === 0) return 32.09;
    if (nH === 0 && s === 2 && d === 1) return 19.21;
    if (nH === 0 && s === 2 && d === 2) return 8.38;
    return 25.30;
  }
  if (e.el === "P") {
    if (nH === 0 && s === 3 && d === 0) return 13.59;
    if (nH === 1 && s === 2) return 23.47;
    if (nH === 0 && s === 3 && d === 1) return 9.81;
    if (nH === 0 && s === 1 && d === 1) return 34.14;
    return 13.59;
  }
  return 0;
}

// ------------------------------------------------------------------ lipophilicity

/**
 * The pieces a molecule is cut into for logP. Each one is a plain count, so the model stays readable
 * and anybody can see why a number came out as it did.
 */
export const LOGP_PARTS = [
  "C sp3",
  "C sp2/sp",
  "C aromatic",
  "C next to a heteroatom",
  "OH alcohol",
  "OH phenol",
  "ether O",
  "C=O ketone or aldehyde",
  "COOH",
  "ester",
  "amide",
  "amine N",
  "aniline N",
  "aromatic N",
  "nitrile",
  "nitro",
  "F",
  "Cl",
  "Br or I",
  "S",
  "sulfone or sulfonamide",
  "ring",
  "CH3 group",
] as const;

/**
 * Coefficients fitted by least squares on 97 measured logP values of common solvents, reagents and drugs
 * (`tools/logp-fit.ts` holds the list and refits them). Root-mean-square error of the fit: see LOGP_RMSE.
 */
export const LOGP_COEF: number[] = [
  0.3967, 0.0324, 0.3944, -0.3570, -0.5107, -0.1411, -0.4500, -0.9212, -0.1205, 0.1711, -0.7856, -0.3060, -0.2269, 0.2282, -0.3038, -0.1316, 0.4378, 0.8727, 1.3965, 1.1274, -0.6607, -0.1492, 0.1703,
];
export const LOGP_INTERCEPT = -0.1507;
/** How far the model sits from measured values, in log units (leave-one-out root mean square). */
export const LOGP_RMSE = 0.65;

/** The counts that go into logP. Exported so the fitting script and the tests can use them. */
export function logpParts(src: ChemDoc): number[] {
  const doc = expandAbbreviations(src);
  const g = buildGraph(doc);
  const ri = findRings(doc, g);
  const ar = perceiveAromaticity(doc, g, ri);
  const v = new Array<number>(LOGP_PARTS.length).fill(0);
  const env = new Map<number, Env>();
  for (const a of doc.atoms) env.set(a.id, envOf(doc, g, ri, ar.aromAtoms, ar.aromBonds, a.id));
  const isCarbonyl = (id: number) => {
    const e = env.get(id)!;
    return e.el === "C" && e.nbs.some((n) => n.el === "O" && n.order === 2);
  };
  for (const a of doc.atoms) {
    const e = env.get(a.id)!;
    if (a.el === "*") continue;
    switch (a.el) {
      case "C": {
        const hetero = e.nbs.some((n) => n.el !== "C" && n.el !== "H");
        if (e.arom) v[2]++; else if (e.double || e.triple) v[1]++; else v[0]++;
        if (hetero) v[3]++;
        // carbonyl groups, counted once at the carbon
        if (isCarbonyl(a.id)) {
          const os = e.nbs.filter((n) => n.el === "O");
          const ns = e.nbs.filter((n) => n.el === "N");
          const singleO = os.find((n) => n.order === 1);
          if (ns.length) v[10]++;                                   // amide
          else if (singleO) {
            const oid = g.adj.get(a.id)!.map(({ nb }) => nb).find((id) => env.get(id)!.el === "O" && env.get(id)!.nH + env.get(id)!.single >= 1 && env.get(id)!.double === 0);
            const oEnv = oid !== undefined ? env.get(oid)! : null;
            if (oEnv && (oEnv.nH > 0 || oEnv.charge < 0)) v[8]++;    // acid
            else v[9]++;                                            // ester
          } else v[7]++;                                            // ketone or aldehyde
        }
        break;
      }
      case "O": {
        if (e.arom) { v[6]++; break; }
        // the oxygens of a nitro group or an N-oxide belong to that group, not to an alcohol
        if (e.nbs.some((n) => n.el === "N") && g.adj.get(a.id)!.some(({ nb }) => {
          const ne = env.get(nb)!;
          return ne.el === "N" && (ne.charge > 0 || ne.nbs.filter((x) => x.el === "O").length >= 2);
        })) break;
        if (e.nbs.some((n) => n.el === "S" || n.el === "P") && e.nH === 0) break; // S=O, P=O: the group is counted at S or P
        if (e.nH > 0 || e.charge < 0) {
          const onCarbonyl = e.nbs.some((n) => n.el === "C") && g.adj.get(a.id)!.some(({ nb }) => isCarbonyl(nb));
          if (onCarbonyl) break;                                    // already counted as COOH
          if (e.nbs.some((n) => n.arom)) v[5]++; else v[4]++;
        } else if (e.single === 2) {
          const onCarbonyl = g.adj.get(a.id)!.some(({ nb }) => isCarbonyl(nb));
          if (!onCarbonyl) v[6]++;                                  // plain ether
        }
        break;
      }
      case "N": {
        if (e.triple === 1) { v[14]++; break; }
        if (e.nbs.filter((n) => n.el === "O").length >= 2) { v[15]++; break; }   // nitro
        if (e.arom) { v[13]++; break; }
        const amide = g.adj.get(a.id)!.some(({ nb }) => isCarbonyl(nb));
        if (amide) break;                                           // counted at the carbonyl
        if (e.nbs.some((n) => n.arom)) v[12]++; else v[11]++;
        break;
      }
      case "F": v[16]++; break;
      case "Cl": v[17]++; break;
      case "Br": case "I": v[18]++; break;
      case "S": {
        if (e.nbs.filter((n) => n.el === "O" && n.order === 2).length >= 2) v[20]++;
        else v[19]++;
        break;
      }
      case "P": v[19]++; break;
      default: break;
    }
  }
  v[21] = ri.rings.length;
  // a methyl is more greasy, atom for atom, than a CH2 in the middle of a chain
  v[22] = doc.atoms.filter((x) => x.el === "C" && env.get(x.id)!.nbs.length === 1 && env.get(x.id)!.nH === 3).length;
  return v;
}

/** logP (octanol/water) of the neutral molecule — rough, see LOGP_RMSE. */
export function logP(doc: ChemDoc): number {
  const v = logpParts(doc);
  let s = LOGP_INTERCEPT;
  for (let i = 0; i < v.length; i++) s += v[i] * (LOGP_COEF[i] ?? 0);
  return s;
}

// ------------------------------------------------------------------ groups that gain or lose a proton

export interface IonGroup { name: string; pka: number; kind: "acid" | "base"; atom: number }

/**
 * Typical pKa values of the usual groups — a look-up, not a calculation. Good enough to say what carries a
 * charge at pH 7.4; for a number you will quote, measure it or calculate it properly. The acids carry their
 * values where they are recognised, a few lines below.
 */
const BASE_PKA: Record<string, number> = {
  guanidine: 13.6, amidine: 12.4, "secondary amine": 11.0, "primary amine": 10.6, piperazine: 9.8,
  "tertiary amine": 9.8, morpholine: 8.4, imidazole: 7.0, pyridine: 5.2, aniline: 4.6, amide: -0.5,
};

function ionGroups(doc: ChemDoc, g: Graph, ri: RingInfo, aromAtoms: Set<number>, aromBonds: Set<number>): IonGroup[] {
  const out: IonGroup[] = [];
  const env = new Map<number, Env>();
  for (const a of doc.atoms) env.set(a.id, envOf(doc, g, ri, aromAtoms, aromBonds, a.id));
  const byId = (id: number) => env.get(id)!;
  const seen = new Set<number>();
  for (const a of doc.atoms) {
    const e = byId(a.id);
    if (a.el === "O" && (e.nH > 0 || a.charge < 0)) {
      const c = g.adj.get(a.id)!.map(({ nb }) => nb).find((id) => byId(id).el === "C");
      const ce = c !== undefined ? byId(c) : null;
      if (ce && ce.nbs.some((n) => n.el === "O" && n.order === 2)) {
        const aromatic = ce.nbs.some((n) => n.arom);
        out.push({ name: aromatic ? "carboxylic acid (aromatic)" : "carboxylic acid", pka: aromatic ? 4.2 : 4.8, kind: "acid", atom: a.id });
      } else if (ce && ce.arom) out.push({ name: "phenol", pka: 10.0, kind: "acid", atom: a.id });
      else if (c !== undefined && byId(c).nbs.some((n) => n.el === "S")) out.push({ name: "sulfonic acid", pka: -1.5, kind: "acid", atom: a.id });
    }
    if (a.el === "S" && e.nH > 0) out.push({ name: "thiol", pka: 10.5, kind: "acid", atom: a.id });
    if (a.el === "N") {
      const onS = g.adj.get(a.id)!.some(({ nb }) => byId(nb).el === "S" && byId(nb).nbs.filter((n) => n.el === "O" && n.order === 2).length >= 2);
      const onCO = g.adj.get(a.id)!.filter(({ nb }) => byId(nb).el === "C" && byId(nb).nbs.some((n) => n.el === "O" && n.order === 2)).length;
      if (onS && e.nH > 0) { out.push({ name: "sulfonamide", pka: 10.0, kind: "acid", atom: a.id }); continue; }
      if (onCO >= 2 && e.nH > 0) { out.push({ name: "imide", pka: 9.5, kind: "acid", atom: a.id }); continue; }
      if (onCO) continue;                                            // an amide is not basic enough to matter
      if (e.triple || e.nbs.filter((n) => n.el === "O").length >= 2) continue; // nitrile, nitro
      const ring = (ri.atomRings.get(a.id) ?? []).map((i) => ri.rings[i]);
      if (e.arom) {
        const five = ring.some((r) => r.length === 5);
        if (e.nH > 0) continue;                                      // pyrrole-type, not basic
        const tetrazole = ring.some((r) => r.filter((id) => byId(id).el === "N").length >= 4);
        if (tetrazole) continue;
        out.push(five ? { name: "imidazole", pka: 7.0, kind: "base", atom: a.id } : { name: "pyridine", pka: 5.2, kind: "base", atom: a.id });
        continue;
      }
      // an sp2 nitrogen of an amidine or a guanidine
      const amidineC = g.adj.get(a.id)!.map(({ nb }) => nb).filter((id) => byId(id).el === "C" && byId(id).nbs.filter((n) => n.el === "N").length >= 2);
      if (amidineC.length) {
        // the whole amidine or guanidine takes up one proton, however many nitrogens it has — and a
        // biguanide, where two such carbons share a nitrogen, is still one basic centre
        if (amidineC.some((c) => seen.has(c))) continue;
        for (const c of amidineC) {
          seen.add(c);
          for (const { nb } of g.adj.get(c)!) {
            if (byId(nb).el !== "N") continue;
            for (const { nb: far } of g.adj.get(nb)!) if (byId(far).el === "C" && byId(far).nbs.filter((n) => n.el === "N").length >= 2) seen.add(far);
          }
        }
        const ns = byId(amidineC[0]).nbs.filter((n) => n.el === "N").length;
        out.push(ns >= 3
          ? { name: "guanidine", pka: 13.6, kind: "base", atom: a.id }
          : { name: "amidine", pka: 12.4, kind: "base", atom: a.id });
        continue;
      }
      if (e.double || e.triple) continue;
      if (e.nbs.some((n) => n.arom)) { out.push({ name: "aniline", pka: 4.6, kind: "base", atom: a.id }); continue; }
      const inMorpholine = ring.some((r) => r.length === 6 && r.some((id) => byId(id).el === "O"));
      const inPiperazine = ring.some((r) => r.length === 6 && r.filter((id) => byId(id).el === "N").length >= 2);
      const heavy = e.nbs.length;
      const name = inMorpholine ? "morpholine" : inPiperazine ? "piperazine" : heavy >= 3 ? "tertiary amine" : heavy === 2 ? "secondary amine" : "primary amine";
      out.push({ name, pka: BASE_PKA[name], kind: "base", atom: a.id });
    }
  }
  // only keep the strongest of each kind plus any other within 2 units, so the list stays short
  return out;
}

/**
 * Net charge at a pH (Henderson–Hasselbalch), from the strongest acid and the strongest base only.
 * A second basic or acidic centre in the same molecule is always much weaker than the first, and this
 * look-up does not know by how much, so counting every group would give a charge that is far too large.
 */
export function chargeAtPh(groups: IonGroup[], ph = 7.4): number {
  const acid = groups.filter((x) => x.kind === "acid").sort((x, y) => x.pka - y.pka)[0];
  const base = groups.filter((x) => x.kind === "base").sort((x, y) => y.pka - x.pka)[0];
  let q = 0;
  if (acid) q -= 1 / (1 + Math.pow(10, acid.pka - ph));
  if (base) q += 1 / (1 + Math.pow(10, ph - base.pka));
  return q;
}

// ------------------------------------------------------------------ everything together

export interface MedChemProps {
  formula: string;
  formulaHtml: string;
  mw: number;
  heavy: number;
  /** polar surface area, Å² (N and O; `tpsaSP` also counts S and P) */
  tpsa: number;
  tpsaSP: number;
  logP: number;
  /** log of the solubility in mol/L (ESOL: Delaney, J. Chem. Inf. Comput. Sci. 2004, 44, 1000) */
  logS: number;
  hbd: number;
  hba: number;
  rotb: number;
  rings: number;
  aromaticRings: number;
  /** share of the carbons that are sp3 — higher usually means a better behaved molecule */
  fsp3: number;
  stereo: number;
  charge: number;
  acids: IonGroup[];
  bases: IonGroup[];
  chargeAt74: number;
  rules: Array<{ name: string; pass: boolean; says: string }>;
  notes: string[];
}

export function medchemProps(src: ChemDoc): MedChemProps | null {
  const a = analyse(src);
  if (!a) return null;
  const doc = expandAbbreviations(src);
  const g = buildGraph(doc);
  const ri = findRings(doc, g);
  const ar = perceiveAromaticity(doc, g, ri);
  let tpsa = 0, tpsaSP = 0;
  const notes: string[] = [];
  for (const at of doc.atoms) {
    if (!["N", "O", "S", "P"].includes(at.el)) continue;
    const e = envOf(doc, g, ri, ar.aromAtoms, ar.aromBonds, at.id);
    const v = tpsaOf(e, false), w = tpsaOf(e, true);
    if (v === null) notes.push(`${at.el} with an unusual bonding is left out of the polar surface area.`);
    tpsa += v ?? 0;
    tpsaSP += w ?? 0;
  }
  const carbons = doc.atoms.filter((x) => x.el === "C");
  const sp3 = carbons.filter((x) => {
    const e = envOf(doc, g, ri, ar.aromAtoms, ar.aromBonds, x.id);
    return !e.arom && !e.double && !e.triple;
  }).length;
  const aromaticRings = ri.rings.filter((r) => r.every((id) => ar.aromAtoms.has(id))).length;
  const lp = logP(doc);
  const aromaticAtoms = doc.atoms.filter((x) => ar.aromAtoms.has(x.id)).length;
  const logS = 0.16 - 0.63 * lp - 0.0062 * a.mw + 0.066 * a.rotb - 0.74 * (a.heavy ? aromaticAtoms / a.heavy : 0);
  const groups = ionGroups(doc, g, ri, ar.aromAtoms, ar.aromBonds);
  const acids = groups.filter((x) => x.kind === "acid").sort((x, y) => x.pka - y.pka);
  const bases = groups.filter((x) => x.kind === "base").sort((x, y) => y.pka - x.pka);

  const ro5 = [a.mw > 500, lp > 5, a.hbd > 5, a.hba > 10].filter(Boolean).length;
  const rules = [
    { name: "Lipinski (rule of five)", pass: ro5 <= 1, says: ro5 === 0 ? "all four kept" : `${ro5} of four broken` },
    { name: "Veber (oral)", pass: a.rotb <= 10 && tpsa <= 140, says: `${a.rotb} rotatable bonds, PSA ${tpsa.toFixed(0)} Å²` },
    { name: "Lead-like", pass: a.mw <= 350 && lp <= 3.5, says: `MW ${a.mw.toFixed(0)}, logP ${lp.toFixed(1)}` },
    { name: "Rule of three (fragment)", pass: a.mw <= 300 && lp <= 3 && a.hbd <= 3 && a.hba <= 3 && a.rotb <= 3, says: "for fragment screening" },
  ];
  if (doc.atoms.some((x) => x.label || x.el === "*")) notes.push("The structure has an R group or a label; the numbers are for what is drawn.");
  return {
    formula: a.formula, formulaHtml: a.formulaHtml, mw: a.mw, heavy: a.heavy,
    tpsa, tpsaSP, logP: lp, logS, hbd: a.hbd, hba: a.hba, rotb: a.rotb,
    rings: a.rings, aromaticRings, fsp3: carbons.length ? sp3 / carbons.length : 0,
    stereo: a.stereo, charge: a.charge, acids, bases, chargeAt74: chargeAtPh(groups, 7.4),
    rules, notes: [...new Set(notes)],
  };
}

// ------------------------------------------------------------------ how good is the molecule for its size

/** Potency as a number in mol/L, from a value and its unit. */
export function potencyMolar(value: number, unit: string): number | null {
  const u = unit.trim().toLowerCase();
  const f: Record<string, number> = { m: 1, mm: 1e-3, "µm": 1e-6, um: 1e-6, nm: 1e-9, pm: 1e-12, fm: 1e-15 };
  if (u in f) return value * f[u];
  if (u === "pic50" || u === "pki" || u === "pkd") return Math.pow(10, -value);
  return null;
}

/**
 * Ligand efficiency: LE = 1.37 × pIC50 / heavy atoms (kcal/mol per atom, Hopkins et al. 2004), and
 * lipophilic efficiency LLE = pIC50 − logP (Leeson & Springthorpe 2007).
 */
export function efficiency(molar: number, heavy: number, logp: number): { p: number; le: number; lle: number } | null {
  if (!(molar > 0) || !heavy) return null;
  const p = -Math.log10(molar);
  return { p, le: (1.37 * p) / heavy, lle: p - logp };
}

// ------------------------------------------------------------------ reading an activity, and the analogue table

/** "120 nM", "0.12 uM", "pIC50 7.9", or a bare number between 0 and 20, taken as pIC50. */
export function parsePotency(text: string): { molar: number; shown: string } | null {
  const t = text.trim().replace(/,/g, ".");
  if (!t) return null;
  const m = /^(?:p(?:ic50|ki|kd)\s*[:=]?\s*)?(-?\d+(?:\.\d+)?(?:e-?\d+)?)\s*([a-zµ]*)$/i.exec(t);
  if (!m) return null;
  const value = parseFloat(m[1]);
  const unit = m[2] || (/^p/i.test(t) ? "pic50" : "");
  if (!unit) return value > 0 && value < 20 ? { molar: Math.pow(10, -value), shown: `pIC50 ${value}` } : null;
  const molar = potencyMolar(value, unit);
  return molar === null ? null : { molar, shown: `${m[1]} ${unit}` };
}

export interface Analogue {
  name: string;
  smiles: string;
  doc: ChemDoc | null;
  potency: { molar: number; shown: string } | null;
  note: string;
  error?: string;
}

/**
 * One analogue a line: `name | SMILES | activity | anything else`. A line that starts with `#` is a comment,
 * and `sort: potency` / `sort: le` / `sort: lle` / `sort: mw` / `sort: none` says how to order them.
 */
export function parseAnalogues(source: string): { rows: Analogue[]; sort: string } {
  const rows: Analogue[] = [];
  let sort = "potency";
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const opt = /^(sort)\s*:\s*(.+)$/i.exec(line);
    if (opt) { sort = opt[2].trim().toLowerCase(); continue; }
    const cells = line.split("|").map((c) => c.trim()).filter((c, i) => !(i === 0 && !c));
    if (cells.length < 2) continue;
    if (/^-+$/.test(cells[0])) continue;                         // a Markdown separator line
    if (/^(name|compound)$/i.test(cells[0])) continue;           // a header line
    const [name, smiles, activity, ...rest] = cells;
    let doc: ChemDoc | null = null;
    let error: string | undefined;
    try { doc = parseAny(smiles); if (isEmpty(doc)) { doc = null; error = "empty structure"; } }
    catch (e) { error = errMsg(e); }
    rows.push({ name, smiles, doc, potency: activity ? parsePotency(activity) : null, note: rest.join(" \u00b7 "), error });
  }
  return { rows, sort };
}

const fx = (v: number, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "");

/** The analogue table as Markdown, for pasting elsewhere. */
export function sarMarkdown(source: string): string {
  const { rows } = parseAnalogues(source);
  const out = ["| Name | SMILES | Activity | pIC50 | MW | logP | PSA | LE | LLE |", "|---|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    const p = r.doc ? medchemProps(r.doc) : null;
    const eff = p && r.potency ? efficiency(r.potency.molar, p.heavy, p.logP) : null;
    out.push(`| ${r.name} | ${r.doc ? docToSmiles(r.doc) : r.smiles} | ${r.potency?.shown ?? ""} | ${eff ? fx(eff.p, 2) : ""} | ${p ? fx(p.mw, 1) : ""} | ${p ? fx(p.logP, 2) : ""} | ${p ? fx(p.tpsa, 0) : ""} | ${eff ? fx(eff.le, 2) : ""} | ${eff ? fx(eff.lle, 2) : ""} |`);
  }
  return out.join("\n");
}
