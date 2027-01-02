// Real 3D coordinates from structure files: XYZ, Molfile/SDF, PDB, mmCIF, crystal CIF, Mol2 and CML.
//
// The drawing parsers (formats3d.ts, molfile.ts) turn such a file into a flat drawing and drop the depth. This module
// keeps what the file says: every atom stays where the file puts it. Only what a file leaves out is worked out here,
// namely the bonds (from distances), their orders (small molecules only) and, for a crystal, the symmetry copies that
// are needed to complete a molecule.

import { addAtom, addBond, buildGraph, emptyDoc } from "./model";
import { assignOrders } from "./perceive3d";
import { parseXml, XNode } from "./formats";
import { findRings, perceiveAromaticity } from "./rings";
import { Atom3, Bond3, Model3D, covalentRadius } from "./geom3d";

/** The most atoms a file may have for the turnable picture. */
export const MAX_FILE_ATOMS = 20000;
/** Above this many atoms bond orders and aromatic rings are not worked out (every bond is drawn single). */
const MAX_ORDER_ATOMS = 400;
/** The most frames or records that can be paged through. */
const MAX_FRAMES = 1000;

export interface FileModels {
  /** how many structures the file holds (SDF records, XYZ frames, NMR models) */
  count: number;
  get(i: number): Model3D;
}

interface RawBond { a: number; b: number; order: number; gives?: boolean }
interface RawAtom { el: string; x: number; y: number; z: number; charge: number }
interface Raw { atoms: RawAtom[]; bonds: RawBond[] | null; notes?: string[] }

const ELEMENTS = ("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe " +
  "Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr").split(" ");
const KNOWN = new Set(ELEMENTS);
const NONMETAL = new Set("H He B C N O F Ne Si P S Cl Ar As Se Br Kr Te I Xe".split(" "));

/** An element symbol from what files write: "c", "FE3+", "C12", "6", "D". */
function element(s: string): string {
  const t = s.trim();
  if (/^\d+$/.test(t)) return ELEMENTS[parseInt(t) - 1] ?? "*";
  const m = /^([A-Za-z])([A-Za-z]?)/.exec(t);
  if (!m) return "*";
  const two = m[1].toUpperCase() + m[2].toLowerCase();
  if (m[2] && KNOWN.has(two)) return two;
  const one = m[1].toUpperCase();
  return one === "D" || one === "T" ? "H" : KNOWN.has(one) ? one : "*";
}
const num = (s: string | undefined) => parseFloat(s ?? ""); // "1.234(5)" gives 1.234
const finite = (a: RawAtom) => Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z);

// ------------------------------------------------------------------------------------------------- which file is it

export type Kind3D = "xyz" | "mol" | "sdf" | "pdb" | "cif" | "mol2" | "cml";

/** The kind of 3D file, from the extension or, without one, from the text. Null for every other file. */
export function kind3D(text: string, ext = ""): Kind3D | null {
  const e = ext.toLowerCase();
  if (e === "xyz" || e === "mol2" || e === "cml" || e === "pdb" || e === "cif") return e;
  if (e === "ent") return "pdb";
  if (e === "mmcif" || e === "mcif") return "cif";
  if (e === "sdf" || e === "sd") return "sdf";
  if (e === "mol" || e === "mdl") return "mol";
  if (e) return null;
  const t = text.slice(0, 200000);
  if (/^\s*data_\S*/m.test(t) && /^\s*_(atom_site|cell|chem_comp_atom)[._]/m.test(t)) return "cif";
  if (/@<TRIPOS>ATOM/.test(t)) return "mol2";
  if (/<atom[\s>]/.test(t) && /\bx3=/.test(t)) return "cml";
  if (/^\s*\d+[ \t]*\r?\n[^\n]*\n\s*[A-Za-z0-9]+\s+-?[\d.]/.test(t)) return "xyz";
  if (/^(HETATM|ATOM {2})/m.test(t)) return "pdb";
  if (/V[23]000/.test(t)) return /^\$\$\$\$/m.test(t) ? "sdf" : "mol";
  return null;
}

/** The structures with real 3D coordinates in this text, or null when it has none (a flat drawing, SMILES …). */
export function fileModels(text: string, ext = ""): FileModels | null {
  const t = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const kind = kind3D(t, ext);
  if (!kind) return null;
  const made = new Map<number, Model3D>();
  const pages = (raws: Array<() => Raw>): FileModels | null => raws.length
    ? { count: raws.length, get(i) { let m = made.get(i); if (!m) { m = finish(raws[i]()); made.set(i, m); } return m; } }
    : null;
  if (kind === "xyz") return pages(xyzFrames(t));
  if (kind === "pdb") return pages(pdbModels(t));
  if (kind === "cif") return pages(cifModels(t));
  if (kind === "mol2") { const r = mol2Raw(t); return solid(r) ? pages([() => r]) : null; }
  if (kind === "cml") { const r = cmlRaw(t); return r && r.atoms.length ? pages([() => r]) : null; }
  const recs = (kind === "mol" ? [t.split(/^\$\$\$\$/m)[0]] : t.split(/^\$\$\$\$[^\n]*\n?/m)).filter((r) => /V[23]000/.test(r)).slice(0, MAX_FRAMES);
  // 2D records are drawings: a file counts as 3D when its first record has depth
  if (!recs.length || !solid(molRaw(recs[0]))) return null;
  return pages(recs.map((r) => () => molRaw(r)));
}

const solid = (r: Raw) => { let lo = Infinity, hi = -Infinity; for (const a of r.atoms) { if (a.z < lo) lo = a.z; if (a.z > hi) hi = a.z; } return hi - lo > 0.05; };

// ------------------------------------------------------------------------------------------------- bonds

/** Two atoms at this distance are bonded (the usual rule: sum of the covalent radii + 0.45 Å, less for hydrogen). */
function bonded(a: string, b: string, d2: number): boolean {
  if (a === "H" && b === "H") return false;
  const lim = covalentRadius(a) + covalentRadius(b) + (a === "H" || b === "H" ? 0.3 : 0.45);
  return d2 < lim * lim && d2 > 0.16;
}

/** Bonds from distances. Atoms are sorted into boxes first, so a protein takes no longer than it must. */
export function perceiveBonds(atoms: RawAtom[]): RawBond[] {
  let widest = 0;
  for (const a of atoms) widest = Math.max(widest, covalentRadius(a.el));
  const size = 2 * widest + 0.45;
  const box = new Map<string, number[]>();
  const at = (v: number) => Math.floor(v / size);
  const out: RawBond[] = [];
  const nearest = new Map<number, { d: number; bond: RawBond }>();
  atoms.forEach((a, i) => {
    const X = at(a.x), Y = at(a.y), Z = at(a.z);
    for (let x = X - 1; x <= X + 1; x++) for (let y = Y - 1; y <= Y + 1; y++) for (let z = Z - 1; z <= Z + 1; z++) {
      for (const j of box.get(`${x},${y},${z}`) ?? []) {
        const b = atoms[j], d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
        if (!bonded(a.el, b.el, d2)) continue;
        const bond = { a: j, b: i, order: 1 };
        const h = a.el === "H" ? i : b.el === "H" ? j : -1;
        if (h < 0) { out.push(bond); continue; }
        // a hydrogen on carbon, nitrogen … keeps only its nearest partner; between metals or borons it may bridge
        const other = h === i ? b.el : a.el;
        if (other === "B" || !NONMETAL.has(other)) { out.push(bond); continue; }
        const old = nearest.get(h);
        if (!old || d2 < old.d) nearest.set(h, { d: d2, bond });
      }
    }
    const k = `${X},${Y},${Z}`, list = box.get(k);
    if (list && list.length > 400) throw new Error("The atoms in this file lie on top of each other, so there is no structure to show.");
    if (list) list.push(i); else box.set(k, [i]);
  });
  for (const { bond } of nearest.values()) out.push(bond);
  return dropCrowded(atoms, out);
}

/** The most neighbours (metals apart) an atom has; more means that two atoms only sit close to each other (1,2-dibromides, cages). */
const MOST: Record<string, number> = { C: 4, N: 4, O: 2, F: 1, Cl: 1, Br: 1, I: 1 };
function dropCrowded(atoms: RawAtom[], bonds: RawBond[]): RawBond[] {
  const long = (b: RawBond) => { const p = atoms[b.a], q = atoms[b.b]; return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) / (covalentRadius(p.el) + covalentRadius(q.el)); };
  const by = new Map<number, RawBond[]>();
  for (const b of bonds) if (NONMETAL.has(atoms[b.a].el) && NONMETAL.has(atoms[b.b].el)) for (const i of [b.a, b.b]) { const l = by.get(i); if (l) l.push(b); else by.set(i, [b]); }
  const gone = new Set<RawBond>();
  for (const [i, list] of by) {
    const most = MOST[atoms[i].el];
    if (most === undefined || list.length <= most) continue;
    const left = list.filter((b) => !gone.has(b)).sort((p, q) => long(q) - long(p));
    while (left.length > most && long(left[0]) > 1.15) gone.add(left.shift()!);
  }
  // two halogens on neighbouring atoms (not in I3-, or in an aryl-ICl2)
  const hal = new Set(["F", "Cl", "Br"]);
  for (const b of bonds) if (hal.has(atoms[b.a].el) && hal.has(atoms[b.b].el) && (by.get(b.a)!.length > 1 || by.get(b.b)!.length > 1)) gone.add(b);
  return gone.size ? bonds.filter((b) => !gone.has(b)) : bonds;
}

/** From raw file data to the model the viewer draws. */
function finish(r: Raw): Model3D {
  const atoms = r.atoms;
  if (!atoms.length) throw new Error("This file has no atom coordinates.");
  if (atoms.length > MAX_FILE_ATOMS) throw new Error(`Too large for the 3D view: ${atoms.length} atoms, the most is ${MAX_FILE_ATOMS}.`);
  if (!atoms.every(finite)) throw new Error("Some atom coordinates in this file could not be read.");
  const bonds: Bond3[] = (r.bonds ?? perceiveBonds(atoms)).map((b) => ({ a: b.a, b: b.b, order: b.order, ...(b.order === 1.5 ? { arom: true } : {}), ...(b.gives ? { gives: true } : {}) }));
  if (atoms.length <= MAX_ORDER_ATOMS) {
    // metals take no part in counting valences: a pyridine nitrogen on palladium is still in an aromatic ring
    if (!r.bonds) assignOrders(atoms, bonds);
    aromatic(atoms, bonds);
  }
  // around the middle of the structure, as large as it is
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const a of atoms) { x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); z0 = Math.min(z0, a.z); z1 = Math.max(z1, a.z); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  let radius = 0;
  for (const a of atoms) radius = Math.max(radius, Math.hypot(a.x - cx, a.y - cy, a.z - cz));
  const onCarbon = new Set<number>();
  for (const b of bonds) { if (atoms[b.a].el === "C") onCarbon.add(b.b); if (atoms[b.b].el === "C") onCarbon.add(b.a); }
  const list: Atom3[] = atoms.map((a, i) => ({
    el: a.el, x: a.x, y: a.y, z: a.z, charge: a.charge, from: null,
    // the hydrogen switch hides C–H only, so an OH, an NH or a hydride stays visible
    ...(a.el === "H" && onCarbon.has(i) ? { added: true } : {}),
  }));
  return { atoms: list, bonds, quality: "ok", issues: [], radius: radius || 1, given: true, notes: r.notes ?? [] };
}

/** Mark aromatic rings, so benzene looks the same whether a file writes 1/2/1/2, "aromatic" or nothing. */
function aromatic(atoms: RawAtom[], bonds: Bond3[]) {
  if (!bonds.some((b) => b.order === 2)) return;
  const doc = emptyDoc();
  const ids = atoms.map((a) => addAtom(doc, a.el, 0, 0, { charge: a.charge }).id);
  const of = new Map<number, Bond3>();
  for (const b of bonds) {
    if (!NONMETAL.has(atoms[b.a].el) || !NONMETAL.has(atoms[b.b].el)) continue;
    const made = addBond(doc, ids[b.a], ids[b.b], b.order === 1.5 ? 4 : b.order);
    if (made) of.set(made.id, b);
  }
  const g = buildGraph(doc);
  for (const id of perceiveAromaticity(doc, g, findRings(doc, g)).aromBonds) { const b = of.get(id); if (b) { b.order = 1.5; b.arom = true; } }
}

// ------------------------------------------------------------------------------------------------- XYZ

function xyzFrames(text: string): Array<() => Raw> {
  const lines = text.split("\n");
  const out: Array<() => Raw> = [];
  let k = 0;
  while (k < lines.length && out.length < MAX_FRAMES) {
    if (!lines[k].trim()) { k++; continue; }
    const n = /^\s*(\d+)\s*$/.exec(lines[k]);
    if (!n) break;
    const from = k + 2, to = from + parseInt(n[1]);
    if (to > lines.length) { if (!out.length) throw new Error(`XYZ: the file says ${n[1]} atoms, but has only ${Math.max(0, lines.length - from)} lines for them.`); break; }
    out.push(() => ({
      bonds: null,
      atoms: lines.slice(from, to).map((l) => { const p = l.trim().split(/[\s,]+/); return { el: element(p[0]), x: num(p[1]), y: num(p[2]), z: num(p[3]), charge: 0 }; }),
    }));
    k = to;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------- Molfile

function molRaw(text: string): Raw {
  const lines = text.split("\n");
  const ci = lines.findIndex((l) => /V[23]000/.test(l));
  const atoms: RawAtom[] = [], bonds: RawBond[] = [];
  const order = (o: number) => (o === 4 ? 1.5 : o >= 1 && o <= 3 ? o : 1);
  if (/V3000/.test(lines[ci])) {
    const index = new Map<string, number>();
    let mode = "";
    for (let k = ci + 1; k < lines.length; k++) {
      let l = lines[k].trimEnd();
      if (!l.startsWith("M  V30")) continue;
      while (l.endsWith("-") && k + 1 < lines.length) l = l.slice(0, -1) + lines[++k].trimEnd().replace(/^M {2}V30 /, "");
      const body = l.slice(7).trim();
      if (body.startsWith("BEGIN ")) { mode = body.slice(6).split(/\s/)[0]; continue; }
      if (body.startsWith("END ")) { mode = ""; continue; }
      const p = body.split(/\s+/);
      if (mode === "ATOM") {
        index.set(p[0], atoms.length);
        const c = p.slice(6).find((x) => x.startsWith("CHG="));
        atoms.push({ el: element(p[1]), x: num(p[2]), y: num(p[3]), z: num(p[4]), charge: c ? parseInt(c.slice(4)) || 0 : 0 });
      } else if (mode === "BOND") {
        const a = index.get(p[2]), b = index.get(p[3]);
        if (a !== undefined && b !== undefined) bonds.push({ a, b, order: order(parseInt(p[1])), gives: p[1] === "9" });
      }
    }
    return { atoms, bonds };
  }
  const nA = parseInt(lines[ci].slice(0, 3)) || 0, nB = parseInt(lines[ci].slice(3, 6)) || 0;
  const code: Record<number, number> = { 1: 3, 2: 2, 3: 1, 5: -1, 6: -2, 7: -3 };
  for (let k = 0; k < nA; k++) {
    const l = lines[ci + 1 + k] ?? "";
    atoms.push({ el: element(l.slice(31, 34)), x: num(l.slice(0, 10)), y: num(l.slice(10, 20)), z: num(l.slice(20, 30)), charge: code[parseInt(l.slice(36, 39))] ?? 0 });
  }
  for (let k = 0; k < nB; k++) {
    const l = lines[ci + 1 + nA + k] ?? "";
    const a = parseInt(l.slice(0, 3)) - 1, b = parseInt(l.slice(3, 6)) - 1;
    if (atoms[a] && atoms[b]) bonds.push({ a, b, order: order(parseInt(l.slice(6, 9))), gives: parseInt(l.slice(6, 9)) === 9 });
  }
  let seen = false;
  for (let k = ci + 1 + nA + nB; k < lines.length && !lines[k].startsWith("M  END"); k++) {
    const l = lines[k];
    if (!l.startsWith("M  CHG")) continue;
    if (!seen) { seen = true; for (const a of atoms) a.charge = 0; }
    const p = l.slice(9).trim().split(/\s+/).map(Number);
    for (let j = 0; j + 1 < p.length; j += 2) if (atoms[p[j] - 1]) atoms[p[j] - 1].charge = p[j + 1];
  }
  return { atoms, bonds };
}

// ------------------------------------------------------------------------------------------------- PDB

const WATER = /^(HOH|WAT|DOD|H2O|TIP3?|SOL)$/;

function pdbModels(text: string): Array<() => Raw> {
  const lines = text.split("\n");
  const frames: string[][] = [];
  const conect: string[] = [];
  let now: string[] = [], inModel = false;
  for (const l of lines) {
    const rec = l.slice(0, 6);
    if (rec === "ATOM  " || rec === "HETATM") now.push(l);
    else if (rec === "CONECT") conect.push(l);
    else if (rec.startsWith("MODEL")) { if (now.length && !inModel) frames.push(now); now = []; inModel = true; }
    else if (rec === "ENDMDL") { if (now.length) frames.push(now); now = []; inModel = false; }
  }
  if (now.length) frames.push(now);
  return frames.slice(0, MAX_FRAMES).map((list) => () => pdbRaw(list, conect));
}

function pdbElement(l: string): string {
  const given = l.slice(76, 78).trim();
  if (/^[A-Za-z]{1,2}$/.test(given)) { const e = element(given); if (e !== "*") return e; }
  // without the element column: " CA " is a carbon, "CA  " calcium, "HD11" and "1HB " hydrogens
  const name = l.slice(12, 16);
  if (/^[\s\d]/.test(name) || (l.startsWith("ATOM") && /^H/.test(name))) return element(name.replace(/[^A-Za-z]/g, "").charAt(0));
  return element(name);
}

function pdbRaw(list: string[], conect: string[]): Raw {
  const dry = list.filter((l) => !WATER.test(l.slice(17, 20).trim()));
  const use = dry.length ? dry : list;
  const notes: string[] = [];
  if (dry.length && dry.length < list.length) notes.push("Water is left out.");
  const atoms: RawAtom[] = [];
  const serial = new Map<string, number>();
  const alt = new Map<string, string>();
  let other = false;
  for (const l of use) {
    const a = l.charAt(16).trim();
    if (a) {
      // one of several positions: the first one named in each residue
      const res = l.slice(17, 27);
      if (!alt.has(res)) alt.set(res, a);
      if (alt.get(res) !== a) { other = true; continue; }
    }
    const c = l.slice(78, 80).trim();
    serial.set(l.slice(6, 11).trim(), atoms.length);
    atoms.push({ el: pdbElement(l), x: num(l.slice(30, 38)), y: num(l.slice(38, 46)), z: num(l.slice(46, 54)), charge: /^\d?[+-]$|^[+-]\d$/.test(c) ? (c.includes("-") ? -1 : 1) * (parseInt(c.replace(/[+-]/, "")) || 1) : 0 });
  }
  if (other) notes.push("Of atoms with several positions, the first is shown.");
  // CONECT lines name the bonds of ligands; a repeated pair is a double or triple bond
  const named = new Map<string, number>();
  for (const l of conect) {
    const a = serial.get(l.slice(6, 11).trim());
    if (a === undefined) continue;
    for (let k = 11; k < 31; k += 5) {
      const b = serial.get(l.slice(k, k + 5).trim());
      if (b !== undefined && b !== a) named.set(`${a},${b}`, (named.get(`${a},${b}`) ?? 0) + 1);
    }
  }
  if (!named.size) return { atoms, bonds: null, notes };
  const bonds = new Map<string, RawBond>();
  const put = (a: number, b: number, order: number) => {
    const k = a < b ? `${a},${b}` : `${b},${a}`, old = bonds.get(k);
    if (!old) bonds.set(k, { a, b, order }); else old.order = Math.max(old.order, order);
  };
  for (const [k, n] of named) { const [a, b] = k.split(",").map(Number); put(a, b, Math.min(3, n)); }
  const orders = [...bonds.values()].some((b) => b.order > 1);
  // a file that names only some bonds (a protein with a ligand) or no orders gets the rest from the distances
  const touched = new Set([...bonds.values()].flatMap((b) => [b.a, b.b]));
  if (touched.size < atoms.length) for (const b of perceiveBonds(atoms)) put(b.a, b.b, 1);
  const all = [...bonds.values()];
  if (!orders && atoms.length <= MAX_ORDER_ATOMS) assignOrders(atoms, all);
  return { atoms, bonds: all, notes };
}

// ------------------------------------------------------------------------------------------------- CIF

interface Cif { items: Map<string, string>; loops: Array<{ names: string[]; rows: string[][] }> }

/** The data blocks of a CIF. Names are made lower case, and "." of mmCIF names is kept. */
function parseCif(text: string): Cif[] {
  const tok: Array<{ v: string; q: boolean }> = [];
  const lines = text.split("\n");
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    if (l.charAt(0) === ";") {
      const body = [l.slice(1)];
      while (++k < lines.length && lines[k].charAt(0) !== ";") body.push(lines[k]);
      tok.push({ v: body.join("\n"), q: true });
      continue;
    }
    // a quote only ends a value when a space or the end of the line follows it
    const re = /\s*(?:#.*$|'((?:[^']|'(?=\S))*)'(?=\s|$)|"((?:[^"]|"(?=\S))*)"(?=\s|$)|(\S+))/y;
    let m: RegExpExecArray | null;
    while ((m = re.exec(l))) {
      if (m[1] !== undefined || m[2] !== undefined) tok.push({ v: m[1] ?? m[2], q: true });
      else if (m[3] !== undefined) tok.push({ v: m[3], q: false });
      else break;
    }
  }
  const out: Cif[] = [];
  let now: Cif | null = null;
  const isName = (t: { v: string; q: boolean } | undefined) => !!t && !t.q && t.v.charAt(0) === "_";
  const isWord = (t: { v: string; q: boolean } | undefined) => !t || (!t.q && (/^(data_|save_|loop_$|global_$|stop_$)/i.test(t.v) || t.v.charAt(0) === "_"));
  for (let k = 0; k < tok.length;) {
    const t = tok[k];
    if (!t.q && /^data_/i.test(t.v)) { now = { items: new Map(), loops: [] }; out.push(now); k++; continue; }
    if (!now) { now = { items: new Map(), loops: [] }; out.push(now); }
    if (!t.q && /^loop_$/i.test(t.v)) {
      const names: string[] = [];
      for (k++; isName(tok[k]); k++) names.push(tok[k].v.toLowerCase());
      const rows: string[][] = [];
      while (names.length && !isWord(tok[k])) { const row: string[] = []; for (let c = 0; c < names.length && k < tok.length; c++) row.push(tok[k++].v); rows.push(row); }
      now.loops.push({ names, rows });
      continue;
    }
    if (isName(t)) { if (!isWord(tok[k + 1])) { now.items.set(t.v.toLowerCase(), tok[k + 1].v); k += 2; } else k++; continue; }
    k++;
  }
  return out;
}

function cifModels(text: string): Array<() => Raw> {
  const out: Array<() => Raw> = [];
  for (const c of parseCif(text)) {
    const lig = ligand(c);
    if (lig) { out.push(() => lig); continue; }
    const sites = c.loops.find((l) => l.names.some((n) => n === "_atom_site.cartn_x" || n === "_atom_site_fract_x" || n === "_atom_site.fract_x" || n === "_atom_site_cartn_x"));
    if (!sites) continue;
    const names = sites.names.map((n) => n.replace("_atom_site.", "_atom_site_"));
    const col = (n: string) => names.indexOf("_atom_site_" + n);
    if (col("cartn_x") >= 0) out.push(...mmcif(sites.rows, col));
    else out.push(() => crystal(c, sites.rows, col));
  }
  return out.slice(0, MAX_FRAMES);
}

/** One compound of the PDB ligand dictionary: its ideal coordinates (or those of the model) and its own bonds. */
function ligand(c: Cif): Raw | null {
  const at = c.loops.find((l) => l.names.includes("_chem_comp_atom.atom_id"));
  if (!at) return null;
  const col = (n: string) => at.names.indexOf("_chem_comp_atom." + n), id = col("atom_id"), sym = col("type_symbol"), chg = col("charge");
  for (const set of [["pdbx_model_cartn_x_ideal", "pdbx_model_cartn_y_ideal", "pdbx_model_cartn_z_ideal"], ["model_cartn_x", "model_cartn_y", "model_cartn_z"]].map((s) => s.map(col))) {
    if (set.some((k) => k < 0)) continue;
    const atoms: RawAtom[] = at.rows.map((r) => ({ el: element(r[sym] ?? ""), x: num(r[set[0]]), y: num(r[set[1]]), z: num(r[set[2]]), charge: chg >= 0 ? parseInt(r[chg]) || 0 : 0 }));
    if (!atoms.length || !atoms.every(finite)) continue;
    const index = new Map(at.rows.map((r, i) => [r[id], i]));
    const bo = c.loops.find((l) => l.names.includes("_chem_comp_bond.atom_id_1"));
    const bonds: RawBond[] = [];
    if (bo) {
      const [p, q, o] = ["atom_id_1", "atom_id_2", "value_order"].map((n) => bo.names.indexOf("_chem_comp_bond." + n));
      for (const r of bo.rows) { const a = index.get(r[p]), b = index.get(r[q]), v = (r[o] ?? "").toLowerCase(); if (a !== undefined && b !== undefined) bonds.push({ a, b, order: v.startsWith("doub") ? 2 : v.startsWith("trip") ? 3 : v.startsWith("arom") ? 1.5 : 1 }); }
    }
    return { atoms, bonds: bonds.length ? bonds : null };
  }
  return null;
}

function mmcif(rows: string[][], col: (n: string) => number): Array<() => Raw> {
  const [x, y, z, sym, label, alt, comp, seq, asym, model, chg] = ["cartn_x", "cartn_y", "cartn_z", "type_symbol", "label_atom_id", "label_alt_id", "label_comp_id", "auth_seq_id", "label_asym_id", "pdbx_pdb_model_num", "pdbx_formal_charge"].map(col);
  const groups = new Map<string, string[][]>();
  for (const r of rows) { const k = model >= 0 ? r[model] : "1", g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]); }
  return [...groups.values()].map((list) => () => {
    const dry = comp >= 0 ? list.filter((r) => !WATER.test(r[comp])) : list;
    const use = dry.length ? dry : list;
    const notes: string[] = dry.length && dry.length < list.length ? ["Water is left out."] : [];
    const first = new Map<string, string>();
    let other = false;
    const atoms: RawAtom[] = [];
    for (const r of use) {
      const a = alt >= 0 ? r[alt] : ".";
      if (a && a !== "." && a !== "?") {
        const res = `${asym >= 0 ? r[asym] : ""}/${seq >= 0 ? r[seq] : ""}/${comp >= 0 ? r[comp] : ""}`;
        if (!first.has(res)) first.set(res, a);
        if (first.get(res) !== a) { other = true; continue; }
      }
      atoms.push({ el: element(r[sym >= 0 ? sym : label] ?? ""), x: num(r[x]), y: num(r[y]), z: num(r[z]), charge: chg >= 0 ? parseInt(r[chg]) || 0 : 0 });
    }
    if (other) notes.push("Of atoms with several positions, the first is shown.");
    return { atoms, bonds: null, notes };
  });
}

interface SymOp { r: number[]; t: number[] }

/** "-x+1/2, y, z-0.25" as a matrix and a shift. */
export function parseSymOp(s: string): SymOp | null {
  const parts = s.toLowerCase().replace(/\s+/g, "").split(",");
  if (parts.length !== 3) return null;
  const r: number[] = [], t: number[] = [];
  for (const p of parts) {
    const row = [0, 0, 0];
    let shift = 0, used = 0;
    for (const m of p.matchAll(/([+-]?)(?:(\d*\.?\d+)(?:\/(\d+))?\*?)?([xyz])?/g)) {
      if (!m[0]) continue;
      used += m[0].length;
      const v = (m[1] === "-" ? -1 : 1) * (m[2] ? parseFloat(m[2]) / (m[3] ? parseInt(m[3]) : 1) : 1);
      if (m[4]) row["xyz".indexOf(m[4])] += v;
      else if (m[2]) shift += v;
      else return null;
    }
    if (used !== p.length || !p) return null;
    r.push(...row); t.push(shift);
  }
  return { r, t };
}

/** A small-molecule crystal: the atoms of the file, completed with their symmetry copies to whole molecules. */
function crystal(c: Cif, rows: string[][], col: (n: string) => number): Raw {
  const notes: string[] = [];
  const cell = ["length_a", "length_b", "length_c", "angle_alpha", "angle_beta", "angle_gamma"].map((n) => num(c.items.get("_cell_" + n) ?? c.items.get("_cell." + n)));
  if (!cell.every((v) => Number.isFinite(v) && v > 0)) throw new Error("CIF: the unit cell is missing, so the atoms cannot be placed.");
  const d = Math.PI / 180, [A, B, C] = cell, ca = Math.cos(cell[3] * d), cb = Math.cos(cell[4] * d), cg = Math.cos(cell[5] * d), sg = Math.sin(cell[5] * d);
  const v = Math.sqrt(Math.max(0, 1 - ca * ca - cb * cb - cg * cg + 2 * ca * cb * cg));
  if (!(v > 1e-4) || !(sg > 1e-4)) throw new Error("CIF: the unit cell is not possible.");
  const m = [A, B * cg, C * cb, B * sg, (C * (ca - cb * cg)) / sg, (C * v) / sg];
  const cart = (f: number[]): [number, number, number] => [m[0] * f[0] + m[1] * f[1] + m[2] * f[2], m[3] * f[1] + m[4] * f[2], m[5] * f[2]];

  const [fx, fy, fz, sym, label, part, calc] = ["fract_x", "fract_y", "fract_z", "type_symbol", "label", "disorder_group", "calc_flag"].map(col);
  const main = new Map<string, number>();
  const assembly = col("disorder_assembly");
  const partOf = (r: string[]) => (part >= 0 ? parseInt(r[part]) || 0 : 0);
  const asmOf = (r: string[]) => (assembly >= 0 ? r[assembly] : ".");
  for (const r of rows) { const p = Math.abs(partOf(r)), k = asmOf(r); if (p) main.set(k, Math.min(main.get(k) ?? Infinity, p)); }
  const unit: Array<{ el: string; f: number[]; loose: boolean }> = [];
  let dropped = false, unplaced = false;
  for (const r of rows) {
    const p = partOf(r);
    if (p && Math.abs(p) !== main.get(asmOf(r))) { dropped = true; continue; }
    if (calc >= 0 && r[calc] === "dum") continue;
    const f = [num(r[fx]), num(r[fy]), num(r[fz])];
    if (!f.every(Number.isFinite)) { unplaced = true; continue; }
    unit.push({ el: element((sym >= 0 && /[A-Za-z]/.test(r[sym]) ? r[sym] : r[label]) ?? ""), f, loose: p < 0 });
  }
  if (dropped) notes.push("The crystal is disordered: the first part is shown.");
  if (unplaced) notes.push("Atoms without coordinates are left out.");
  if (unit.length > MAX_FILE_ATOMS) throw new Error(`Too large for the 3D view: ${unit.length} atoms, the most is ${MAX_FILE_ATOMS}.`);

  const opText: string[] = [];
  const opName = /^_(space_group_symop[._]operation_xyz|symmetry_equiv[._]pos_as_xyz)$/;
  for (const l of c.loops) { const k = l.names.findIndex((n) => opName.test(n)); if (k >= 0) { for (const r of l.rows) opText.push(r[k]); break; } }
  const ops = opText.map(parseSymOp).filter((o): o is SymOp => !!o);
  if (!ops.length || ops.length !== opText.length) {
    notes.push("The file lists no symmetry, so a molecule may be incomplete.");
    return { atoms: unit.map((u) => { const [x, y, z] = cart(u.f); return { el: u.el, x, y, z, charge: 0 }; }), bonds: null, notes };
  }
  // every position of every atom in one cell (an atom on a symmetry element has fewer)
  const wrap = (x: number) => x - Math.floor(x);
  const same = (p: number[], q: number[]) => { const e = p.map((x, i) => { const s = x - q[i]; return s - Math.round(s); }); const [x, y, z] = cart(e); return x * x + y * y + z * z < 0.01; };
  const LIMIT = 4000;
  const sites: Array<{ u: number; f: number[] }> = [];
  let complete = true;
  for (let u = 0; u < unit.length; u++) {
    const mine: number[][] = [];
    for (const o of ops) {
      const f = unit[u].f, g = [0, 1, 2].map((i) => wrap(o.r[3 * i] * f[0] + o.r[3 * i + 1] * f[1] + o.r[3 * i + 2] * f[2] + o.t[i]));
      if (!mine.some((q) => same(q, g))) mine.push(g);
    }
    for (const f of mine) sites.push({ u, f });
    if (sites.length > 40000) { complete = false; break; }
  }
  if (!complete) {
    notes.push("Large crystal: only the atoms listed in the file are shown.");
    return { atoms: unit.map((u) => { const [x, y, z] = cart(u.f); return { el: u.el, x, y, z, charge: 0 }; }), bonds: null, notes };
  }
  // grow one molecule after the other from the atoms of the file: a neighbour may be in the next cell
  const reach = 2 * Math.max(...unit.map((u) => covalentRadius(u.el)), 0.3) + 0.45;
  // how many cells away a bonded neighbour can be (1 is enough unless the cell is tiny)
  const width = [(A * v) / Math.sin(cell[3] * d), (B * v) / Math.sin(cell[4] * d), (C * v) / sg];
  const span = width.map((w) => Math.ceil(reach / w));
  // in a large cell only the boxes around an atom are searched
  const parts = width.map((w) => { const k = Math.floor(w / reach); return k >= 4 ? Math.min(k, 40) : 1; });
  const binOf = (f: number[]) => f.map((x, i) => Math.min(parts[i] - 1, Math.floor(wrap(x) * parts[i])));
  const bins = new Map<number, number[]>();
  const binKey = (b: number[]) => (b[0] * 64 + b[1]) * 64 + b[2];
  sites.forEach((q, i) => { const k = binKey(binOf(q.f)), l = bins.get(k); if (l) l.push(i); else bins.set(k, [i]); });
  const around = (f: number[]): number[] => {
    const b = binOf(f), out: number[] = [], r = parts.map((n) => (n === 1 ? [0] : [-1, 0, 1]));
    for (const x of r[0]) for (const y of r[1]) for (const z of r[2]) out.push(...(bins.get(binKey([x, y, z].map((v, i) => (b[i] + v + parts[i]) % parts[i]))) ?? []));
    return out.sort((x, y) => x - y);
  };
  const done = new Uint8Array(unit.length);
  const atoms: RawAtom[] = [];
  let endless = false, many = false;
  for (let s = 0; s < unit.length && !many; s++) {
    if (done[s]) continue;
    const piece: Array<{ site: number; u: number; f: number[] }> = [];
    const taken = new Map<number, number[]>();
    const start = sites.findIndex((q) => q.u === s && same(q.f, unit[s].f));
    const add = (site: number, u: number, f: number[]) => {
      taken.set(site, f); piece.push({ site, u, f }); done[u] = 1;
      const [x, y, z] = cart(f);
      atoms.push({ el: unit[u].el, x, y, z, charge: 0 });
    };
    add(start, s, unit[s].f);
    for (let k = 0; k < piece.length && !many; k++) {
      const me = piece[k], el = unit[me.u].el;
      for (const q of around(me.f)) {
        const o = unit[sites[q].u];
        if (el === "H" && o.el === "H") continue;
        if (o.loose && unit[me.u].loose && sites[q].u === me.u) continue; // its own disordered mirror image
        const base = sites[q].f.map((x, i) => x - Math.round(x - me.f[i]));
        for (let a = -span[0]; a <= span[0]; a++) for (let b = -span[1]; b <= span[1]; b++) for (let c2 = -span[2]; c2 <= span[2]; c2++) {
          const f = [base[0] + a, base[1] + b, base[2] + c2];
          const [x, y, z] = cart([f[0] - me.f[0], f[1] - me.f[1], f[2] - me.f[2]]);
          if (!bonded(el, o.el, x * x + y * y + z * z)) continue;
          const old = taken.get(q);
          if (old) { if (Math.abs(old[0] - f[0]) + Math.abs(old[1] - f[1]) + Math.abs(old[2] - f[2]) > 0.01) endless = true; continue; }
          if (atoms.length >= LIMIT && atoms.length >= unit.length) { many = true; continue; }
          add(q, sites[q].u, f);
        }
      }
    }
  }
  if (endless) notes.push("This structure repeats through the whole crystal. One piece of it is shown.");
  if (many) notes.push("Large crystal: only part of it is shown.");
  return { atoms, bonds: null, notes };
}

// ------------------------------------------------------------------------------------------------- Mol2 and CML

function mol2Raw(text: string): Raw {
  const sec = (name: string) => { const m = new RegExp(`@<TRIPOS>${name}[^\\n]*\\n([\\s\\S]*?)(?=@<TRIPOS>|$)`).exec(text); return m ? m[1].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : []; };
  const atoms: RawAtom[] = [], bonds: RawBond[] = [];
  const index = new Map<string, number>();
  for (const l of sec("ATOM")) {
    const p = l.split(/\s+/);
    index.set(p[0], atoms.length);
    atoms.push({ el: element((p[5] ?? p[1]).split(".")[0]), x: num(p[2]), y: num(p[3]), z: num(p[4]), charge: 0 });
  }
  for (const l of sec("BOND")) {
    const p = l.split(/\s+/), a = index.get(p[1]), b = index.get(p[2]);
    if (a === undefined || b === undefined) continue;
    bonds.push({ a, b, order: p[3] === "ar" ? 1.5 : p[3] === "2" ? 2 : p[3] === "3" ? 3 : 1 });
  }
  return { atoms, bonds: bonds.length ? bonds : null };
}

function cmlRaw(text: string): Raw | null {
  const all: XNode[] = [];
  const walk = (n: XNode) => { all.push(n); n.children.forEach(walk); };
  walk(parseXml(text));
  const named = (t: string) => all.filter((n) => n.tag.replace(/^.*:/, "") === t);
  const atoms: RawAtom[] = [], bonds: RawBond[] = [];
  const index = new Map<string, number>();
  for (const n of named("atom")) {
    const a = n.attr;
    if (a.x3 === undefined) return null; // a flat drawing
    index.set(a.id, atoms.length);
    atoms.push({ el: element(a.elementType ?? "*"), x: num(a.x3), y: num(a.y3), z: num(a.z3), charge: parseInt(a.formalCharge ?? "0") || 0 });
  }
  for (const n of named("bond")) {
    const [p, q] = (n.attr.atomRefs2 ?? "").trim().split(/\s+/), a = index.get(p), b = index.get(q);
    if (a === undefined || b === undefined) continue;
    const o = (n.attr.order ?? "1").toUpperCase();
    bonds.push({ a, b, order: o === "2" || o === "D" ? 2 : o === "3" || o === "T" ? 3 : o === "A" ? 1.5 : 1 });
  }
  return { atoms, bonds: bonds.length ? bonds : null };
}
