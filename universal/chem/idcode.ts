// Reads the structure codes ("idcodes") of DataWarrior .dwar files, with their drawing coordinates.
//
// The order of the packed fields follows IDCodeParserWithoutCoordinateInvention.java of OpenChemLib:
//   Copyright (c) 1997 - 2016 Actelion Pharmaceuticals Ltd., Gewerbestrasse 16, CH-4123 Allschwil, Switzerland.
//   All rights reserved. Redistribution and use in source and binary forms, with or without modification, are permitted
//   provided that the following conditions are met: 1. Redistributions of source code must retain the above copyright
//   notice, this list of conditions and the following disclaimer. 2. Redistributions in binary form must reproduce the
//   above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other
//   materials provided with the distribution. 3. Neither the name of the copyright holder nor the names of its
//   contributors may be used to endorse or promote products derived from this software without specific prior written
//   permission. THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
//   WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
//   PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
//   INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE
//   GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
//   LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT
//   OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
import { ELEMENTS } from "./elements";
import { ChemDoc, addAtom, addBond, buildGraph, emptyDoc } from "./model";
import { assignWedges, layoutDoc } from "./layout";
import { findRings } from "./rings";
import { kekulize } from "./smiles";

class Bits {
  private left = 6; private data: number;
  constructor(private s: string, private at = 0) { this.data = s.charCodeAt(at) & 63; }
  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (!this.left) {
        if (++this.at >= this.s.length) throw new Error("DataWarrior structure ends too early");
        this.data = this.s.charCodeAt(this.at) & 63; this.left = 6;
      }
      v += ((this.data >> --this.left) & 1) * 2 ** i; // lowest bit first
    }
    return v;
  }
}

/** An idcode, optionally with its coordinates ("idcoordinates2D"), as a drawing. Throws when it cannot be read. */
export function parseIdcode(code: string, coordinates = ""): ChemDoc {
  let id = code.trim(), xy = coordinates.trim();
  const sp = id.indexOf(" ", 2);
  if (sp > 0) { xy ||= id.slice(sp + 1).trim(); id = id.slice(0, sp); }
  const doc = emptyDoc();
  if (!id) return doc;
  const b = new Bits(id);
  let version = 8, abits = b.read(4);
  const bbits = b.read(4);
  if (abits > 8) { version = abits; abits = bbits; }
  if (!abits) return doc;
  const nA = b.read(abits), nB = b.read(bbits), nN = b.read(abits), nO = b.read(abits), nX = b.read(abits), nQ = b.read(abits);
  if (nB < nA - 1 && nB > 0 && nA > 4096) throw new Error("Not a DataWarrior structure");
  const el = new Array<string>(nA).fill("C"), charge = new Array<number>(nA).fill(0);
  const atomAt = () => { const i = b.read(abits); if (i >= nA) throw new Error("Not a DataWarrior structure"); return i; };
  for (let i = 0; i < nN; i++) el[atomAt()] = "N";
  for (let i = 0; i < nO; i++) el[atomAt()] = "O";
  // numbers above the elements are R groups, "any atom" and the like
  for (let i = 0; i < nX; i++) { const a = atomAt(); el[a] = ELEMENTS[b.read(8) - 1] ?? "*"; }
  for (let i = 0; i < nQ; i++) { const a = atomAt(); charge[a] = b.read(4) - 8; }
  const atoms = el.map((e, i) => addAtom(doc, e, 0, 0, { charge: charge[i] }));

  // a spanning tree first, then the ring closures
  let closures = 1 + nB - nA, base = 0;
  const dbits = b.read(4), ends: Array<[number, number]> = [], from = new Array<number>(nA).fill(0), linked = new Array<boolean>(nA).fill(false);
  for (let i = 1; i < nA; i++) {
    const dif = b.read(dbits);
    if (!dif) { closures++; continue; }
    base += dif - 1; from[i] = base; linked[i] = true; ends.push([base, i]);
  }
  for (let i = 0; i < closures; i++) ends.push([atomAt(), atomAt()]);
  const bonds = ends.map(([p, q]) => { const x = addBond(doc, atoms[p].id, atoms[q].id, 1); if (!x) throw new Error("Not a DataWarrior structure"); return x; });
  for (const x of bonds) { const o = b.read(2); x.order = o === 0 ? 4 : o; }

  // stereocentres: 1 / 2 is the turning sense of the neighbours in the order of their numbers
  const parity = new Map<number, number>();
  for (let n = b.read(abits); n > 0; n--) {
    const a = atomAt();
    let p = b.read(version === 8 ? 2 : 3);
    if (version === 8) { if (p === 3) p = 1; } else if (p > 3) { b.read(3); p = p % 2 ? 2 : 1; }
    parity.set(a, p);
  }
  if (version === 8) b.read(1);
  const ez = new Map<number, number>();
  for (let n = b.read(bbits); n > 0; n--) {
    const k = b.read(bbits);
    if (bonds[k]?.order === 2) ez.set(k, b.read(2));
    else if (b.read(3) > 3) b.read(3);
  }
  const query = b.read(1) === 1;

  const valence = new Map<number, number>(), swap: number[] = [];
  let offset = 0;
  // the features of real molecules; those of search queries (rings, neighbours, lists …) come last and end the reading
  read: while (b.read(1) === 1) {
    const type = offset + b.read(4);
    const each = (bits: number, fn: () => void) => { for (let n = b.read(bits); n > 0; n--) fn(); };
    switch (type) {
      case 0: case 3: case 6: case 11: case 22: case 27: case 34: each(abits, () => { atomAt(); }); break;
      case 1: each(abits, () => { const a = atomAt(); atoms[a].isotope = b.read(8); }); break;
      case 2: case 23: case 35: each(bbits, () => { b.read(bbits); }); break;
      case 15: case 31: offset += 16; break;
      case 17: each(abits, () => { const a = atomAt(); valence.set(a, b.read(4)); }); break;
      case 18: { const n = b.read(abits), l = b.read(4); for (let i = 0; i < n; i++) { atomAt(); for (let k = b.read(l); k > 0; k--) b.read(7); } break; }
      case 21: each(abits, () => { const a = atomAt(), r = b.read(2); if (r) atoms[a].radical = r === 2 ? 1 : 2; }); break;
      case 25: for (let i = 0; i < nA; i++) b.read(1); break;
      case 26: each(bbits, () => { swap.push(b.read(bbits)); }); break;
      case 28: each(bbits, () => { b.read(bbits); }); break;
      case 37: each(bbits, () => { b.read(bbits); b.read(1); }); break;
      case 38: { const n = b.read(abits), c = b.read(3); for (let i = 0; i < n; i++) { atomAt(); b.read(c); } break; }
      case 40: { const n = b.read(abits), l = b.read(6), m = b.read(16); for (let i = 0; i < n; i++) { atomAt(); for (let k = b.read(l); k > 0; k--) b.read(m); } break; }
      default: if (query) break read; throw new Error("This DataWarrior structure has a feature that is not supported");
    }
  }

  let g = buildGraph(doc);
  // the charged carbon of Cp⁻ or tropylium takes no double bond
  const ions = atoms.filter((a) => a.el === "C" && a.charge);
  for (const a of ions) a.hCount = 4;
  kekulize(doc, g, new Set());
  for (const a of ions) delete a.hCount;
  for (const k of swap) if (bonds[k]) bonds[k].order = bonds[k].order === 2 ? 3 : 2;
  g = buildGraph(doc);
  const lost = (i: number) => { const q = charge[i]; return el[i] === "C" ? Math.abs(q) : ["N", "O", "F"].includes(el[i]) ? -q : q; };
  for (const [a, v] of valence) atoms[a].hCount = Math.max(0, v - lost(a) - g.adj.get(atoms[a].id)!.reduce((s, x) => s + x.bond.order, 0));

  const index = new Map(atoms.map((a, i) => [a.id, i]));
  const near = (i: number, not = -1) => g.adj.get(atoms[i].id)!.map((x) => index.get(x.nb)!).filter((x) => x !== not).sort((p, q) => p - q);
  for (const [a, p] of parity) {
    if (p !== 1 && p !== 2) continue;
    const order = near(a).map((x) => atoms[x].id);
    if (order.length === 3) order.push(-1);
    if (order.length === 4) atoms[a].chiral = { tag: p === 1 ? "@@" : "@", order };
  }

  const placed = nA > 1 && place(doc, xy, from, linked, index);
  if (placed) assignWedges(doc, g, findRings(doc, g));
  else {
    for (const [k, p] of ez) {
      if (p !== 1 && p !== 2) continue;
      const [u, v] = ends[k], ra = near(u, v)[0], rb = near(v, u)[0];
      if (ra !== undefined && rb !== undefined) bonds[k].ez = { ra: atoms[u].id === bonds[k].a ? atoms[ra].id : atoms[rb].id, rb: atoms[u].id === bonds[k].a ? atoms[rb].id : atoms[ra].id, cis: p === 2 };
    }
    layoutDoc(doc);
  }
  return doc;
}

/** Atom positions, scaled to a bond length of 1. False when there are none, or only 3D ones. */
function place(doc: ChemDoc, xy: string, from: number[], linked: boolean[], index: Map<number, number>): boolean {
  if (xy.length < 2) return false;
  const n = doc.atoms.length, A = doc.atoms;
  try {
    if (xy[0] === "!" || xy[0] === "#") {
      const b = new Bits(xy, 1);
      if (b.read(1) === 1) return false;
      b.read(1);
      const bits = 2 * b.read(4), mid = (1 << bits) / 2 - 1;
      for (let i = 1; i < n; i++) {
        const f = linked[i] ? 1 : 8, o = A[from[i]];
        A[i].x = o.x + f * (b.read(bits) - mid); A[i].y = o.y + f * (b.read(bits) - mid);
      }
    } else {
      if (xy.length < 2 * n - 2 || xy.length === 3 * n - 3 || xy.length === 3 * n + 6) return false;
      for (let i = 1; i < n; i++) {
        const f = linked[i] ? 1 : 8, o = A[from[i]];
        A[i].x = o.x + f * (xy.charCodeAt(i * 2 - 2) - 83); A[i].y = o.y + f * (xy.charCodeAt(i * 2 - 1) - 83);
      }
    }
  } catch { for (const a of A) { a.x = 0; a.y = 0; } return false; }
  let sum = 0;
  for (const x of doc.bonds) { const p = A[index.get(x.a)!], q = A[index.get(x.b)!]; sum += Math.hypot(p.x - q.x, p.y - q.y); }
  if (!doc.bonds.length || !(sum > 0)) return false;
  const k = doc.bonds.length / sum;
  for (const a of A) { a.x *= k; a.y *= k; }
  return true;
}
