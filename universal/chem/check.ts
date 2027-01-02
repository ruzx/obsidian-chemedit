// "Check drawing": looks for the mistakes that are easy to make and hard to see. Pure function, no DOM.
// Each problem names the atoms it is about, so the editor can select and show them.

import { ChemDoc, buildGraph, bondOrderSum, isOverValent, components, hydrogenCount, type Graph } from "./model";
import { maxValence } from "./elements";
import { expandAbbreviations, lookupAbbreviation } from "./abbrev";
import { reactionRoles } from "./smiles";
import { ecRanks } from "./stereo";
import { plainOf, richRuns } from "./richtext";

export interface Problem {
  /** error: chemically wrong as drawn; note: worth a look, may be intended */
  level: "error" | "note";
  message: string;
  atoms: number[];
}

const NAMES: Record<string, string> = { H: "Hydrogen", B: "Boron", C: "Carbon", N: "Nitrogen", O: "Oxygen", F: "Fluorine", Si: "Silicon", P: "Phosphorus", S: "Sulfur", Cl: "Chlorine", Se: "Selenium", Br: "Bromine", I: "Iodine" };
/** placeholders that are meant to stay undefined: R, R1, R', Ar, X, EWG, [M], Ln … */
const GENERIC = /^(?:R|Ar|Alk|Alkyl|Aryl|Het|X|Y|Z|Nu|Nuc|E|EWG|EDG|DG|PG|LG|FG|M|L|Q|Pol|n|\*)(?:[\d'′″a-z]{0,3}|_?\{?\d+\}?)$|^\[.*\]$/;

/** group labels with a placeholder in them: OR, CO2R, NHQ, DGp … */
const PLACEHOLDER = /(?:R|Q|X|Y|Z|L|M|DG|Ar)(?![a-z])|^DG/;
const METAL = new Set("Li Na K Rb Cs Be Mg Ca Sr Ba Sc Ti V Cr Mn Fe Co Ni Cu Zn Y Zr Nb Mo Tc Ru Rh Pd Ag Cd La Ce Pr Nd Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Al Ga In Tl Sn Pb Bi".split(" "));
export const isMetalEl = (a: { el: string; label?: string }) => isMetal(a);
const isMetal = (a: { el: string; label?: string }) => METAL.has(a.el) || METAL.has(/^\[?([A-Z][a-z]?)(?:[IV]+|\]|$)/.exec(a.label?.trim() ?? "")?.[1] ?? "");

const signed = (c: number) => (c > 0 ? "+" + c : c < 0 ? "−" + -c : "0");

export function checkDrawing(doc: ChemDoc): Problem[] {
  const out: Problem[] = [];
  if (!doc.atoms.length) return out;
  const g = buildGraph(doc);

  // 1. too many bonds
  for (const a of doc.atoms) {
    // a donor atom keeps its own valence: O→Pd is often drawn as a plain bond
    if (!isOverValent(g, a) || g.adj.get(a.id)!.some((x) => isMetal(g.atomById.get(x.nb)!))) continue;
    const n = bondOrderSum(g, a.id) + (a.hCount ?? 0), max = maxValence(a.el, a.charge) ?? 0;
    const tip = a.el === "N" && !a.charge && n === 4 ? " A positive charge may be missing." : a.el === "O" && !a.charge && n === 3 ? " A positive charge may be missing." : a.el === "B" && !a.charge && n === 4 ? " A negative charge may be missing." : "";
    out.push({ level: "error", message: `${NAMES[a.el] ?? a.el}${a.charge ? ` (${signed(a.charge)})` : ""} has ${n} bonds, the most is ${Math.max(0, max)}.${tip}`, atoms: [a.id] });
  }

  // 2. atoms on top of each other that are not joined (looks bonded, is not)
  const cell = 0.15, grid = new Map<string, number[]>();
  for (const a of doc.atoms) {
    const cx = Math.floor(a.x / cell), cy = Math.floor(a.y / cell);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const id of grid.get(`${cx + i},${cy + j}`) ?? []) {
      const b = g.atomById.get(id)!;
      if (Math.hypot(a.x - b.x, a.y - b.y) < cell && !g.adj.get(a.id)!.some((x) => x.nb === id)) out.push({ level: "error", message: "Two atoms lie on top of each other but are not joined.", atoms: [id, a.id] });
    }
    const k = `${cx},${cy}`; const l = grid.get(k); if (l) l.push(a.id); else grid.set(k, [a.id]);
  }

  // 3. labels that mean nothing to ChemEdit: missing from formula, mass and SMILES
  const unknown = new Map<string, number[]>();
  for (const a of doc.atoms) {
    const l = a.label?.trim();
    if (!l || a.expand || a.el !== "*" || GENERIC.test(l) || PLACEHOLDER.test(l) || lookupAbbreviation(l)) continue;
    const u = unknown.get(l); if (u) u.push(a.id); else unknown.set(l, [a.id]);
  }
  if (unknown.size) {
    const names = [...unknown.keys()].map((l) => `“${l}”`);
    out.push({ level: "note", message: `Formula and mass leave out ${names.slice(0, 6).join(", ")}${names.length > 6 ? ` and ${names.length - 6} more` : ""}: not ${names.length === 1 ? "a group" : "groups"} ChemEdit knows.`, atoms: [...unknown.values()].flat() });
  }

  // 4. some stereocentres drawn, others forgotten
  const comps = components(doc, g);
  const centres = stereocentres(doc, g);
  for (const c of comps) {
    const mine = c.map((id) => centres.get(id)).filter((x): x is { id: number; set: boolean } => !!x);
    const open = mine.filter((x) => !x.set);
    if (open.length && open.length < mine.length) out.push({ level: "note", message: `${open.length} of ${mine.length} stereocentres in this structure ${open.length === 1 ? "has" : "have"} no wedge or hash.`, atoms: open.map((x) => x.id) });
  }

  // 5. charge balance of a one-step reaction
  const steps = doc.arrows.filter((a) => a.kind !== "resonance" && a.kind !== "retro" && !a.bend);
  if (steps.length === 1 && doc.arrows.length === 1) {
    const roles = reactionRoles(doc, comps);
    if (roles) {
      const sum = (r: string) => comps.reduce((s, c, i) => s + (roles[i] === r ? c.reduce((t, id) => t + g.atomById.get(id)!.charge, 0) : 0), 0);
      const l = sum("r"), r = sum("p");
      if (roles.includes("r") && roles.includes("p") && l !== r) out.push({ level: "note", message: `The charge is ${signed(l)} before the arrow and ${signed(r)} after it.`, atoms: comps.filter((_, i) => roles[i] !== "a").flat().filter((id) => g.atomById.get(id)!.charge) });
    }
  }

  out.push(...checkNumbers(doc, comps));
  return out.sort((a, b) => Number(a.level === "note") - Number(b.level === "note"));
}

function stereocentres(doc: ChemDoc, g: Graph) {
  const ranks = ecRanks(doc, g, 8);
  const out = new Map<number, { id: number; set: boolean }>();
  for (const a of doc.atoms) {
    const nbs = g.adj.get(a.id)!;
    if (a.el !== "C" || a.label || nbs.some((x) => x.bond.order !== 1)) continue;
    const h = hydrogenCount(g, a);
    if (nbs.length + h !== 4 || h > 1) continue;
    const key = (id: number) => { const n = g.atomById.get(id)!; return `${ranks.get(id)}|${n.label ?? ""}`; };
    if (new Set(nbs.map((x) => key(x.nb))).size !== nbs.length) continue;
    out.set(a.id, { id: a.id, set: nbs.some((x) => x.bond.stereo !== 0 && (x.bond.a === a.id || x.bond.stereo === 4)) });
  }
  return out;
}

/** Same constitution → same key (labels expanded; drawn hydrogens and stereo do not count). */
function structureKeys(doc: ChemDoc): (atoms: number[]) => { key: string; heavy: number; generic: boolean } {
  return (atoms) => {
    const keep = new Set(atoms);
    const part = expandAbbreviations({ ...doc, atoms: doc.atoms.filter((a) => keep.has(a.id)), bonds: doc.bonds.filter((b) => keep.has(b.a) && keep.has(b.b)), arrows: [], pluses: [], texts: [], cdxmlSource: undefined });
    const g = buildGraph(part);
    // sum of bond orders instead of the orders themselves: both Kekulé forms of a ring get the same key
    let col = new Map(part.atoms.map((a) => [a.id, `${a.label ?? a.el}|${a.charge}|${bondOrderSum(g, a.id)}`]));
    const heavy = part.atoms.filter((a) => a.el !== "H");
    for (let k = 0; k < Math.min(10, heavy.length); k++) {
      const next = new Map<number, string>();
      for (const a of heavy) next.set(a.id, hash(col.get(a.id)! + "(" + g.adj.get(a.id)!.filter((x) => g.atomById.get(x.nb)!.el !== "H").map((x) => col.get(x.nb)!).sort().join() + ")"));
      col = next;
    }
    return { key: heavy.length + ":" + hash(heavy.map((a) => col.get(a.id)!).sort().join()), heavy: heavy.length, generic: part.atoms.some((a) => a.el === "*") };
  };
}
function hash(s: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) { a = Math.imul(a ^ s.charCodeAt(i), 0x01000193); b = Math.imul(b ^ s.charCodeAt(i), 0x5bd1e995) ^ (b >>> 13); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** 6. Compound numbers: one number for two structures, or two numbers for one structure. */
function checkNumbers(doc: ChemDoc, comps: number[][]): Problem[] {
  const nums = doc.texts.map((t) => ({ t, n: /^\(?(\d{1,3}[a-z]?)\)?(?=$|[\s,:;(])/.exec(plainOf(richRuns(t.text, false)).trim())?.[1] })).filter((x): x is { t: typeof x.t; n: string } => !!x.n);
  if (nums.length < 2) return [];
  const at = new Map(doc.atoms.map((a) => [a.id, a]));
  const boxes = comps.filter((c) => c.length >= 4).map((c) => { const xs = c.map((id) => at.get(id)!.x), ys = c.map((id) => at.get(id)!.y); return { c, x0: Math.min(...xs), x1: Math.max(...xs), y1: Math.max(...ys) }; });
  // the number belongs to the nearest structure right above it; each structure and each number is used once
  const pairs = nums.flatMap((q, i) => boxes.map((b, k) => ({ i, k, gap: q.t.y - b.y1, off: Math.abs(q.t.x - (b.x0 + b.x1) / 2), inside: q.t.x > b.x0 - 0.8 && q.t.x < b.x1 + 0.8 })))
    .filter((p) => p.inside && p.gap > 0 && p.gap < 2.4).sort((p, q) => p.gap + p.off / 2 - q.gap - q.off / 2);
  const usedN = new Set<number>(), usedB = new Set<number>(), keyOf = structureKeys(doc);
  const found: Array<{ n: string; c: number[]; key: string; heavy: number; generic: boolean }> = [];
  for (const p of pairs) {
    if (usedN.has(p.i) || usedB.has(p.k)) continue;
    usedN.add(p.i); usedB.add(p.k);
    found.push({ n: nums[p.i].n, c: boxes[p.k].c, ...keyOf(boxes[p.k].c) });
  }
  const out: Problem[] = [];
  const group = (f: (x: (typeof found)[number]) => string) => { const m = new Map<string, typeof found>(); for (const x of found) { const l = m.get(f(x)); if (l) l.push(x); else m.set(f(x), [x]); } return m; };
  for (const [n, l] of group((x) => x.n)) if (new Set(l.map((x) => x.key)).size > 1) out.push({ level: "note", message: `Compound number ${n} stands under different structures.`, atoms: l.flatMap((x) => x.c) });
  for (const l of group((x) => x.key).values()) {
    const ns = [...new Set(l.map((x) => x.n))];
    if (ns.length > 1 && !l[0].generic && l[0].heavy >= 6) out.push({ level: "note", message: `The same structure (stereochemistry aside) is numbered ${ns.join(" and ")}.`, atoms: l.flatMap((x) => x.c) });
  }
  return out;
}
