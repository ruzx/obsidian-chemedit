// Turn to match: a structure is turned (and turned over, when that is needed) until the part it has in common with another one lies the same way.
// Bond lengths and angles stay as drawn. When a structure is turned over, wedged and hashed bonds change places, so it stays the same molecule.
import { type Atom, type Bond, buildGraph, type ChemDoc, components } from "./model";

interface Side { atoms: Atom[]; nb: Map<number, Array<{ to: Atom; bond: Bond }>>; bonds: Bond[] }
function side(doc: ChemDoc, ids: number[]): Side {
  const g = buildGraph(doc), atoms = ids.map((i) => g.atomById.get(i)!).filter((a) => a.el !== "H" || a.isotope), on = new Set(atoms.map((a) => a.id));
  const nb = new Map(atoms.map((a) => [a.id, g.adj.get(a.id)!.filter((x) => on.has(x.nb) && x.bond.disp !== "hbond").map((x) => ({ to: g.atomById.get(x.nb)!, bond: x.bond }))]));
  return { atoms, nb, bonds: doc.bonds.filter((b) => on.has(b.a) && on.has(b.b) && b.disp !== "hbond") };
}
const kind = (a: Atom) => (a.el === "*" ? a.label ?? "*" : a.el);
const turnBy = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

interface Fit { pairs: Array<[Atom, Atom]>; angle: number; mirror: boolean; rms: number; score: number }
/** The turn that lays the second atoms on the first. */
function fit(pairs: Array<[Atom, Atom]>, mirror: boolean): { angle: number; rms: number } {
  const n = pairs.length, s = mirror ? -1 : 1;
  let ax = 0, ay = 0, bx = 0, by = 0;
  for (const [a, b] of pairs) { ax += a.x / n; ay += a.y / n; bx += s * b.x / n; by += b.y / n; }
  let c = 0, d = 0, all = 0;
  for (const [a, b] of pairs) { const px = a.x - ax, py = a.y - ay, qx = s * b.x - bx, qy = b.y - by; c += px * qx + py * qy; d += py * qx - px * qy; all += px * px + py * py + qx * qx + qy * qy; }
  return { angle: Math.atan2(d, c), rms: Math.sqrt(Math.max(0, all - 2 * Math.hypot(c, d)) / n) };
}

/** The part two drawings have in common, grown from every pair of equal bonds: neighbours are paired by element and direction. */
function common(A: Side, B: Side): Fit | null {
  let best: Fit | null = null;
  for (const p of A.bonds) for (const q of B.bonds) for (const flip of [false, true]) {
    const a1 = A.atoms.find((t) => t.id === p.a)!, a2 = A.atoms.find((t) => t.id === p.b)!, b1 = B.atoms.find((t) => t.id === (flip ? q.b : q.a))!, b2 = B.atoms.find((t) => t.id === (flip ? q.a : q.b))!;
    if (kind(a1) !== kind(b1) || kind(a2) !== kind(b2)) continue;
    for (const mirror of [false, true]) {
      const s = mirror ? -1 : 1, dir = (u: Atom, v: Atom, m: number) => Math.atan2(v.y - u.y, m * (v.x - u.x)), turn = dir(a1, a2, 1) - dir(b1, b2, s);
      const pairs: Array<[Atom, Atom]> = [[a1, b1], [a2, b2]], usedA = new Set([a1.id, a2.id]), usedB = new Set([b1.id, b2.id]);
      let orders = p.order === q.order ? 1 : 0;
      for (let k = 0; k < pairs.length; k++) {
        const [u, v] = pairs[k], free = A.nb.get(u.id)!.filter((x) => !usedA.has(x.to.id)), cand = B.nb.get(v.id)!.filter((x) => !usedB.has(x.to.id));
        const all = free.flatMap((x) => cand.filter((y) => kind(x.to) === kind(y.to)).map((y) => ({ x, y, off: Math.abs(turnBy(dir(u, x.to, 1) - dir(v, y.to, s) - turn)) }))).filter((t) => t.off < 1.2).sort((m, n) => m.off - n.off);
        for (const t of all) { if (usedA.has(t.x.to.id) || usedB.has(t.y.to.id)) continue; usedA.add(t.x.to.id); usedB.add(t.y.to.id); pairs.push([t.x.to, t.y.to]); if (t.x.bond.order === t.y.bond.order) orders++; }
      }
      const f = fit(pairs, mirror), metal = pairs.filter(([a]) => a.el !== "C").length;
      // large common part first, then heteroatoms and equal bonds on top of each other, then the closer fit; turning over costs a little
      const score = pairs.length + 0.3 * metal + 0.05 * orders - 2 * f.rms - (mirror ? 0.4 : 0);
      if (!best || score > best.score + 1e-9) best = { pairs, angle: f.angle, mirror, rms: f.rms, score };
    }
  }
  return best;
}

export interface MatchResult { turned: number; alike: number; note: string }
/** Changes `doc`. `sel`: what is selected; the first structure (the one furthest left) stays, the others are turned to it. */
export function turnToMatch(doc: ChemDoc, sel: Set<number>): MatchResult {
  const mols = components(doc).filter((c) => c.length > 1 && c.some((i) => sel.has(i)));
  if (mols.length < 2) return { turned: 0, alike: 0, note: "Select two or more structures. The one on the left is the pattern." };
  const at = new Map(doc.atoms.map((a) => [a.id, a])), left = (c: number[]) => Math.min(...c.map((i) => at.get(i)!.x));
  mols.sort((a, b) => left(a) - left(b));
  // the pattern can be a part of a structure: the atoms that are selected in it
  const part = mols[0].filter((i) => sel.has(i)), model = side(doc, part.length >= 3 ? part : mols[0]);
  let turned = 0, alike = 0, few = 0;
  for (const ids of mols.slice(1)) {
    const f = common(model, side(doc, ids));
    if (!f || f.pairs.length < 3) { few++; continue; }
    const on = new Set(ids), atoms = ids.map((i) => at.get(i)!), n = atoms.length;
    if (!f.mirror && Math.abs(f.angle) < 0.005) { alike++; continue; }
    // turned about the middle of its box, which stays where it is
    const mid = () => { const xs = atoms.map((a) => a.x), ys = atoms.map((a) => a.y); return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; };
    const [cx, cy] = mid(), c = Math.cos(f.angle), s = Math.sin(f.angle), m = f.mirror ? -1 : 1;
    const turn = (x: number, y: number): [number, number] => { const px = m * (x - cx), py = y - cy; return [cx + c * px - s * py, cy + s * px + c * py]; };
    for (const a of atoms) {
      [a.x, a.y] = turn(a.x, a.y);
      // the places of labels and charges were made for the old direction
      delete a.cdLabel; delete a.chargeMark; delete a.radicalMark;
      if (a.label && !a.labelFixed) delete a.labelSide; else if (!a.label) delete a.labelSide;
    }
    if (f.mirror) for (const b of doc.bonds) if (on.has(b.a)) { if (b.stereo === 1) b.stereo = 6; else if (b.stereo === 6) b.stereo = 1; if (b.dbl === 1) b.dbl = -1; else if (b.dbl === -1) b.dbl = 1; }
    const [nx, ny] = mid();
    for (const a of atoms) { a.x += cx - nx; a.y += cy - ny; }
    if (n) turned++;
  }
  return { turned, alike, note: turned ? "" : few ? "No common part of three or more atoms was found" : "They lie the same way already" };
}
