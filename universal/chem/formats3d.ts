// Extra formats: CML (read/write), XYZ (read/write), Tripos Mol2 (read/write), PDB (read HETATM/ATOM + CONECT),
// multi-line SMILES / CSV lists (read → records).
// 3D formats are converted to clean 2D drawings: bonds are perceived from covalent radii (if missing),
// bond orders from valence/hydrogen deficit (when H are present) or bond lengths, then a fresh 2D layout.

import { ChemDoc, emptyDoc, addAtom, addBond, buildGraph, hydrogenCount } from "./model";
import { A3, B3, assignOrders, stereoFrom3D } from "./perceive3d";
import { fileModels, perceiveBonds } from "./coords3d";
import { kekulize } from "./smiles";
import { findRings } from "./rings";
import { parseXml, XNode, SdfRecord } from "./formats";
import { layoutDoc } from "./layout";
import { implicitHydrogens, isElement } from "./elements";

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** A Molfile with 3D coordinates as a drawing with wedges; null when it is flat, or holds things only the drawing reader keeps. */
export function drawingOf3DMolfile(text: string): ChemDoc | null {
  if (/^(M {2}(ISO|RAD|RGP)|A {2}|M {2}V30.*(MASS|RAD)=)/m.test(text)) return null;
  try {
    const m = fileModels(text, "mol")?.get(0);
    return m && m.atoms.length <= 300 && m.atoms.every((a) => isElement(a.el)) ? docFrom3D(m.atoms, m.bonds) : null;
  } catch { return null; }
}

/** Build a 2D ChemDoc from 3D atoms (+ optional bonds; an order of 1.5 is an aromatic bond). */
export function docFrom3D(atoms: A3[], bonds: B3[] | null, opts: { keepH?: boolean } = {}): ChemDoc {
  let bs: B3[] = bonds ?? [];
  if (!bonds) {
    bs = perceiveBonds(atoms.map((a) => ({ ...a, charge: a.charge ?? 0 })));
    assignOrders(atoms, bs);
  }
  const hasH = atoms.some((a) => a.el === "H");
  const doc = emptyDoc();
  const ids: number[] = [], drop = new Set<number>(), hs = new Map<number, number>(), at = new Map<number, A3>();
  const first = new Map<number, B3>();
  for (const b of bs) { if (!first.has(b.a)) first.set(b.a, b); if (!first.has(b.b)) first.set(b.b, b); }
  const onto: number[] = [];
  atoms.forEach((a, i) => {
    if (a.el === "H" && !opts.keepH) {
      const b = first.get(i), to = b ? (b.a === i ? b.b : b.a) : -1;
      if (to >= 0 && atoms[to].el !== "H") { drop.add(i); onto.push(to); ids.push(-1); return; }
    }
    const made = addAtom(doc, a.el, a.x, -a.y, { charge: a.charge ?? 0 });
    at.set(made.id, a);
    ids.push(made.id);
  });
  for (const i of onto) hs.set(ids[i], (hs.get(ids[i]) ?? 0) + 1);
  const arom = new Set<number>();
  for (const b of bs) if (!drop.has(b.a) && !drop.has(b.b)) {
    const made = addBond(doc, ids[b.a], ids[b.b], b.order === 1.5 ? 4 : Math.min(3, Math.max(1, b.order)));
    if (made && b.gives) made.disp = "dative";
    if (b.order === 1.5) { arom.add(ids[b.a]); arom.add(ids[b.b]); }
  }
  const g = buildGraph(doc);
  // the file has the hydrogens, so their number is known and not to be guessed from the valence (a Molfile may still
  // leave some out: then a carbon has too few bonds)
  const sum = new Map<number, number>();
  if (bonds && hasH) for (const b of bs) for (const i of [b.a, b.b]) sum.set(i, (sum.get(i) ?? 0) + b.order);
  const whole = hasH && !(bonds && atoms.some((a, i) => a.el === "C" && !a.charge && (sum.get(i) ?? 0) < 3.9));
  if (whole && !opts.keepH) for (const a of doc.atoms) a.hCount = hs.get(a.id) ?? 0;
  if (arom.size) kekulize(doc, g, arom);
  for (const a of doc.atoms) { const n = a.hCount; delete a.hCount; if (n !== undefined && n !== hydrogenCount(g, a)) a.hCount = n; }
  stereoFrom3D(doc, g, findRings(doc, g), at, whole ? hs : new Map(doc.atoms.map((a) => [a.id, hydrogenCount(g, a)])));
  layoutDoc(doc);
  return doc;
}

// ---------------------------------------------------------------- XYZ

export function isXyz(s: string) { const l = s.trim().split(/\r?\n/); return l.length >= 3 && /^\d+\s*$/.test(l[0]) && /^\s*[A-Z][a-z]?\s+-?\d/.test(l[2]); }

export function parseXyz(text: string): ChemDoc {
  const lines = text.trim().split(/\r?\n/);
  const n = parseInt(lines[0]);
  const atoms: A3[] = [];
  for (let i = 2; i < 2 + n && i < lines.length; i++) {
    const p = lines[i].trim().split(/\s+/);
    if (p.length < 4) continue;
    atoms.push({ el: cap(p[0].replace(/\d+$/, "")), x: +p[1], y: +p[2], z: +p[3] });
  }
  return docFrom3D(atoms, null);
}

export function writeXyz(doc: ChemDoc, title = "ChemEdit"): string {
  const s = 1.5; // drawing px → Å (bond ≈ 1.5 Å)
  const g = buildGraph(doc);
  const lines: string[] = [];
  for (const a of doc.atoms) {
    lines.push(`${a.el === "*" ? "X" : a.el} ${(a.x * s).toFixed(4)} ${(-a.y * s).toFixed(4)} 0.0000`);
    const bsum = (g.adj.get(a.id) ?? []).reduce((t, x) => t + x.bond.order, 0);
    const h = a.hCount ?? implicitHydrogens(a.el, a.charge, bsum);
    let vx = 0, vy = 0;
    for (const { nb } of g.adj.get(a.id) ?? []) { const o = g.atomById.get(nb)!; const d = Math.hypot(o.x - a.x, o.y - a.y) || 1; vx += (o.x - a.x) / d; vy += (o.y - a.y) / d; }
    const base = vx || vy ? Math.atan2(-vy, -vx) : 0;
    for (let k = 0; k < h; k++) {
      const ang = base + (h === 1 ? 0 : ((k - (h - 1) / 2) * 1.6) / Math.max(1, h - 1));
      lines.push(`H ${((a.x + Math.cos(ang) * 0.7) * s).toFixed(4)} ${(-(a.y + Math.sin(ang) * 0.7) * s).toFixed(4)} ${(h > 1 ? (k % 2 ? 0.5 : -0.5) : 0).toFixed(4)}`);
    }
  }
  return `${lines.length}\n${title}\n${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------- PDB (small molecules / ligands)

export function isPdb(s: string) { return /^(HETATM|ATOM {2}|HEADER|COMPND)/m.test(s) && /^(HETATM|ATOM {2})/m.test(s); }

export function parsePdb(text: string, opts: { ligandsOnly?: boolean } = {}): ChemDoc {
  const atoms: A3[] = [];
  const serial = new Map<number, number>();
  const lines = text.split(/\r?\n/);
  const het = lines.some((l) => l.startsWith("HETATM") && !/HOH|WAT/.test(l.slice(17, 20)));
  for (const l of lines) {
    const rec = l.slice(0, 6);
    if (rec !== "HETATM" && rec !== "ATOM  ") continue;
    if ((opts.ligandsOnly ?? het) && rec === "ATOM  ") continue;
    if (/HOH|WAT/.test(l.slice(17, 20))) continue;
    let el = l.slice(76, 78).trim() || l.slice(12, 16).trim().replace(/[^A-Za-z]/g, "").slice(0, 2);
    el = cap(el);
    const chg = l.slice(78, 80).trim();
    serial.set(parseInt(l.slice(6, 11)), atoms.length);
    atoms.push({ el, x: +l.slice(30, 38), y: +l.slice(38, 46), z: +l.slice(46, 54), charge: chg ? (chg.endsWith("-") ? -1 : 1) * (parseInt(chg) || 1) : 0 });
  }
  if (!atoms.length) throw new Error("PDB: no atoms");
  if (atoms.length > 600) throw new Error("PDB: structure too large for 2D drawing (use a ligand / HETATM file)");
  const conect: B3[] = [];
  for (const l of lines) {
    if (!l.startsWith("CONECT")) continue;
    const a = serial.get(parseInt(l.slice(6, 11)));
    if (a === undefined) continue;
    for (let k = 11; k + 5 <= Math.max(l.length, 31); k += 5) {
      const b = serial.get(parseInt(l.slice(k, k + 5)));
      if (b === undefined || b === a) continue;
      const ex: B3 | undefined = conect.find((x: B3) => (x.a === a && x.b === b) || (x.a === b && x.b === a));
      if (ex) { if (ex.a === a) ex.order++; } // repeated CONECT = higher order (PDB convention)
      else conect.push({ a, b, order: 1 });
    }
  }
  if (conect.length) {
    for (const c of conect) c.order = Math.max(1, Math.min(3, c.order));
    if (conect.every((c) => c.order === 1)) assignOrders(atoms, conect);
    return docFrom3D(atoms, conect);
  }
  return docFrom3D(atoms, null);
}

// ---------------------------------------------------------------- Mol2

export function isMol2(s: string) { return /@<TRIPOS>MOLECULE/.test(s); }

export function parseMol2(text: string): ChemDoc {
  const sec = (name: string) => { const m = new RegExp(`@<TRIPOS>${name}\\s*\\n([\\s\\S]*?)(?=@<TRIPOS>|$)`).exec(text); return m ? m[1].trim().split(/\r?\n/).filter((l) => l.trim()) : []; };
  const atoms: A3[] = [];
  const idx = new Map<string, number>();
  for (const l of sec("ATOM")) {
    const p = l.trim().split(/\s+/);
    idx.set(p[0], atoms.length);
    const type = p[5] ?? p[1];
    atoms.push({ el: cap(type.split(".")[0]), x: +p[2], y: +p[3], z: +p[4] });
  }
  const bonds: B3[] = [];
  const arom: B3[] = [];
  for (const l of sec("BOND")) {
    const p = l.trim().split(/\s+/);
    const a = idx.get(p[1]), b = idx.get(p[2]);
    if (a === undefined || b === undefined) continue;
    const t = (p[3] ?? "1").toLowerCase();
    const bo: B3 = { a, b, order: t === "2" ? 2 : t === "3" ? 3 : 1 };
    bonds.push(bo);
    if (t === "ar") arom.push(bo);
  }
  if (arom.length) kekulizeBonds(atoms, bonds, arom);
  const allZero = atoms.every((a) => a.z === 0);
  const doc = docFrom3D(atoms, bonds);
  if (allZero) { /* 2D mol2: layoutDoc already applied — acceptable */ }
  return doc;
}

/** Greedy alternating double bonds on aromatic bonds (fallback for Mol2 "ar"). */
function kekulizeBonds(atoms: A3[], all: B3[], arom: B3[]) {
  const used = new Set<number>();
  const sumOther = (i: number) => all.filter((b) => (b.a === i || b.b === i)).reduce((t, b) => t + b.order, 0);
  const need = (i: number) => atoms[i].el === "C" ? sumOther(i) < 4 : atoms[i].el === "N" ? sumOther(i) < 3 && all.filter((b) => b.a === i || b.b === i).length < 3 : false;
  for (let pass = 0; pass < 3; pass++) for (const b of arom) {
    if (b.order !== 1 || used.has(b.a) || used.has(b.b)) continue;
    if (need(b.a) && need(b.b)) { b.order = 2; used.add(b.a); used.add(b.b); }
  }
}

export function writeMol2(doc: ChemDoc, name = "ChemEdit"): string {
  const s = 1.5;
  const g = buildGraph(doc);
  const num = new Map<number, number>();
  doc.atoms.forEach((a, i) => num.set(a.id, i + 1));
  const type = (id: number) => {
    const a = doc.atoms.find((x) => x.id === id)!;
    const bs = doc.bonds.filter((b) => b.a === id || b.b === id);
    const maxO = Math.max(1, ...bs.map((b) => b.order));
    if (a.el === "C") return maxO === 3 ? "C.1" : maxO === 2 ? "C.2" : "C.3";
    if (a.el === "N") return maxO === 3 ? "N.1" : maxO === 2 ? "N.2" : (g.adj.get(id)?.length ?? 0) === 4 ? "N.4" : "N.3";
    if (a.el === "O") return maxO === 2 ? "O.2" : "O.3";
    if (a.el === "S") return maxO === 2 ? "S.2" : "S.3";
    if (a.el === "P") return "P.3";
    return a.el === "*" ? "Du" : a.el;
  };
  const at = doc.atoms.map((a, i) => `${String(i + 1).padStart(7)} ${(a.el + (i + 1)).padEnd(6)} ${(a.x * s).toFixed(4).padStart(10)} ${(-a.y * s).toFixed(4).padStart(10)} ${"0.0000".padStart(10)} ${type(a.id).padEnd(6)} 1 UNL ${a.charge.toFixed(4)}`);
  const bd = doc.bonds.map((b, i) => `${String(i + 1).padStart(6)} ${String(num.get(b.a)).padStart(5)} ${String(num.get(b.b)).padStart(5)} ${b.order}`);
  return `@<TRIPOS>MOLECULE\n${name}\n${doc.atoms.length} ${doc.bonds.length} 1 0 0\nSMALL\nUSER_CHARGES\n\n@<TRIPOS>ATOM\n${at.join("\n")}\n@<TRIPOS>BOND\n${bd.join("\n")}\n`;
}

// ---------------------------------------------------------------- CML

export function isCml(s: string) { return /<(cml|molecule)[\s>]/.test(s) && /<atom[\s>]/.test(s); }

export function parseCml(text: string): ChemDoc {
  const root = parseXml(text);
  const all: XNode[] = [];
  const walk = (n: XNode) => { all.push(n); n.children.forEach(walk); };
  walk(root);
  const local = (t: string) => t.replace(/^.*:/, "");
  const doc = emptyDoc();
  const ids = new Map<string, number>();
  let has2d = false, has3d = false;
  const raw: A3[] = [];
  const atomNodes = all.filter((n) => local(n.tag) === "atom");
  for (const n of atomNodes) {
    const a = n.attr;
    const x = parseFloat(a.x2 ?? a.x3 ?? "0"), y = parseFloat(a.y2 ?? a.y3 ?? "0"), z = parseFloat(a.z3 ?? "0");
    if (a.x2 !== undefined) has2d = true; else if (a.x3 !== undefined) has3d = true;
    raw.push({ el: a.elementType ?? "C", x, y, z, charge: parseInt(a.formalCharge ?? "0") || 0 });
  }
  const bondNodes = all.filter((n) => local(n.tag) === "bond");
  const bonds: B3[] = [];
  const idList = atomNodes.map((n) => n.attr.id);
  for (const n of bondNodes) {
    const refs = (n.attr.atomRefs2 ?? "").trim().split(/\s+/);
    const a = idList.indexOf(refs[0]), b = idList.indexOf(refs[1]);
    if (a < 0 || b < 0) continue;
    const o = (n.attr.order ?? "1").toUpperCase();
    bonds.push({ a, b, order: o === "2" || o === "D" ? 2 : o === "3" || o === "T" ? 3 : o === "A" ? 1 : 1 });
  }
  if (has3d && !has2d) return docFrom3D(raw, bonds.length ? bonds : null);
  const k = 1 / 1.5; // Å-ish units → px
  raw.forEach((a, i) => ids.set(idList[i], addAtom(doc, a.el, a.x * k, -a.y * k, { charge: a.charge ?? 0 }).id));
  for (const b of bonds) addBond(doc, ids.get(idList[b.a])!, ids.get(idList[b.b])!, b.order);
  if (!has2d) layoutDoc(doc);
  return doc;
}

export function writeCml(doc: ChemDoc, title = ""): string {
  const s = 1.5;
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const at = doc.atoms.map((a) => `      <atom id="a${a.id}" elementType="${a.el === "*" ? "R" : a.el}" x2="${(a.x * s).toFixed(4)}" y2="${(-a.y * s).toFixed(4)}"${a.charge ? ` formalCharge="${a.charge}"` : ""}${a.isotope ? ` isotopeNumber="${a.isotope}"` : ""}/>`);
  const bd = doc.bonds.map((b) => `      <bond id="b${b.id}" atomRefs2="a${b.a} a${b.b}" order="${b.order}"${b.stereo === 1 ? '><bondStereo>W</bondStereo></bond' : b.stereo === 6 ? '><bondStereo>H</bondStereo></bond' : "/"}>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<cml xmlns="http://www.xml-cml.org/schema">\n  <molecule id="m1"${title ? ` title="${esc(title)}"` : ""}>\n    <atomArray>\n${at.join("\n")}\n    </atomArray>\n    <bondArray>\n${bd.join("\n")}\n    </bondArray>\n  </molecule>\n</cml>\n`;
}

// ---------------------------------------------------------------- lists (multi-line SMILES, CSV/TSV with a SMILES column)

export function parseSmilesList(text: string, smilesToDoc: (s: string) => ChemDoc): SdfRecord[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("#"));
  if (!lines.length) return [];
  const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(";") && !lines[0].includes(",") ? ";" : lines[0].includes(",") ? "," : null;
  const out: SdfRecord[] = [];
  if (sep) {
    const split = (l: string) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
    const head = split(lines[0]);
    let col = head.findIndex((h) => /^(smiles|canonical_smiles|smi|structure)$/i.test(h));
    const hasHeader = col >= 0;
    if (col < 0) col = 0;
    const nameCol = head.findIndex((h) => /^(name|id|compound|title)$/i.test(h));
    for (const l of lines.slice(hasHeader ? 1 : 0)) {
      const c = split(l);
      try {
        const fields: Record<string, string> = {};
        if (hasHeader) head.forEach((h, i) => { if (i !== col && c[i]) fields[h] = c[i]; });
        out.push({ doc: smilesToDoc(c[col]), name: (nameCol >= 0 ? c[nameCol] : "") || `#${out.length + 1}`, fields });
      } catch { /* skip bad row */ }
    }
  } else {
    for (const l of lines) {
      const [smi, ...rest] = l.trim().split(/\s+/);
      try { out.push({ doc: smilesToDoc(smi), name: rest.join(" ") || `#${out.length + 1}`, fields: {} }); } catch { /* skip */ }
    }
  }
  return out;
}
