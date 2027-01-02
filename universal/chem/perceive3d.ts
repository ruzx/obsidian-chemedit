// What coordinates alone do not say: bond orders, charges, donor bonds to metals, and the hand of stereocentres.
// Used wherever a file with 3D coordinates (XYZ, PDB, 3D Molfile …) becomes a drawing or a 3D picture.
//
// With hydrogens in the file the orders follow from the valences: what an atom lacks goes into double and triple bonds,
// and what is left over is a charge. Without hydrogens only short bonds are made double. An XYZ file holds neither
// charges nor radicals, so for an unusual ion or radical this is a guess.

import { ChemDoc, Graph } from "./model";
import { RingInfo } from "./rings";
import { ecRanks } from "./stereo";

const COV: Record<string, number> = { H: 0.31, B: 0.84, C: 0.76, N: 0.71, O: 0.66, F: 0.57, Si: 1.11, P: 1.07, S: 1.05, Cl: 1.02, Br: 1.2, I: 1.39, Se: 1.2, As: 1.19 };
const VAL: Record<string, number> = { H: 1, C: 4, N: 3, O: 2, S: 2, P: 3, As: 3, B: 3, Si: 4, F: 1, Cl: 1, Br: 1, I: 1, Se: 2 };
const OTHER = new Set(["He", "Ne", "Ar", "Kr", "Xe", "Te", "Ge", "*", "X"]);
const LIGHT_METAL = new Set(["Li", "Na", "K", "Rb", "Cs"]);
/** everything that is not a usual non-metal */
const isMetal = (el: string) => !(el in VAL) && !OTHER.has(el);

export interface A3 { el: string; x: number; y: number; z: number; charge?: number }
export interface B3 { a: number; b: number; order: number; gives?: boolean }

/** Sets `order` (and `gives`) of the bonds and, when the file has hydrogens, `charge` of the atoms. */
export function assignOrders(atoms: A3[], all: B3[]): void {
  const n = atoms.length, hasH = atoms.some((a) => a.el === "H");
  const metalBonds = all.filter((b) => isMetal(atoms[b.a].el) || isMetal(atoms[b.b].el));
  const bs = metalBonds.length ? all.filter((b) => !isMetal(atoms[b.a].el) && !isMetal(atoms[b.b].el)) : all;
  const len = (b: B3) => { const p = atoms[b.a], q = atoms[b.b]; return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z); };
  const rel = (b: B3) => len(b) / ((COV[atoms[b.a].el] ?? 1) + (COV[atoms[b.b].el] ?? 1));
  const other = (x: B3, i: number) => (x.a === i ? x.b : x.a);
  const nb: B3[][] = atoms.map(() => []);
  const sum = new Array<number>(n).fill(0), room = atoms.map((a) => VAL[a.el] ?? 0), charge = new Array<number>(n).fill(0);
  for (const b of bs) { nb[b.a].push(b); nb[b.b].push(b); sum[b.a] += b.order; sum[b.b] += b.order; }
  const onMetal = new Set(metalBonds.flatMap((b) => [b.a, b.b]));
  const lacks = (i: number) => room[i] - sum[i];
  const raise = (b: B3, by = 1) => { b.order += by; sum[b.a] += by; sum[b.b] += by; };
  const give = (i: number, q: number) => { charge[i] += q; };

  const el = (i: number) => atoms[i].el;
  /** cosine of the angle at an atom with two neighbours: -1 is straight */
  const bend = (i: number) => {
    const [p, q] = nb[i].map((b) => other(b, i)).map((j) => [atoms[j].x - atoms[i].x, atoms[j].y - atoms[i].y, atoms[j].z - atoms[i].z]);
    return (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / (Math.hypot(...p) * Math.hypot(...q) || 1);
  };
  {
    /** O or S with one neighbour and no hydrogen */
    const ends = (i: number) => nb[i].filter((b) => { const j = other(b, i); return (el(j) === "O" || el(j) === "S") && nb[j].length === 1 && b.order === 1 && (hasH || rel(b) < 0.905); }).sort((p, q) => rel(p) - rel(q));
    for (let i = 0; i < n; i++) {
      const t = el(i), k = nb[i].length;
      if (t === "S" || t === "Se") {                            // sulfoxide, sulfone, sulfonate
        if (k >= 3) for (const b of ends(i)) if (sum[i] < 6 && (k > 3 || sum[i] < 4 || k === ends(i).length)) { raise(b); room[i] = sum[i]; }
        if (k === 3 && sum[i] === 3) { room[i] = 3; give(i, 1); }
      } else if (t === "P" || t === "As") {                     // phosphate, phosphine oxide, phosphonium
        if (k === 4) { const e = ends(i); if (e.length) { raise(e[0]); room[i] = 5; } else { room[i] = 4; give(i, 1); } } else if (k > 4) room[i] = k;
      } else if (t === "N") {
        if (k === 4) { room[i] = 4; give(i, 1); }               // ammonium, amine oxide
        else if (k === 3 && ends(i).length) {                   // nitro, nitrone, pyridine oxide
          room[i] = 4; give(i, 1);
          if (ends(i).length > 1) raise(ends(i)[0]);
          if (!hasH) for (const b of ends(i)) give(other(b, i), -1);
        } else if (k === 2 && sum[i] === 2) {                   // azide, diazo, isocyanide, diazonium: the middle N is straight
          const end = nb[i].find((b) => nb[other(b, i)].length === 1 && (el(other(b, i)) === "N" || el(other(b, i)) === "C"));
          if (bend(i) < -0.9 && end) {
            const e = other(end, i), rest = nb[i].find((b) => b !== end)!, r = other(rest, i);
            room[i] = 4; give(i, 1);
            if (el(e) === "C") { raise(end, 2); room[e] = 3; give(e, -1); }
            else if (lacks(r) > 0 && rel(rest) < 0.92) { raise(end); raise(rest); room[e] = 2; give(e, -1); }
            else raise(end, 2);
          }
        }
      } else if ((t === "Cl" || t === "Br" || t === "I") && k > 1 && nb[i].every((b) => el(other(b, i)) === "O")) { // chlorate, perchlorate
        const e = ends(i), last = e.length === k ? e.pop()! : null;
        for (const b of e) raise(b);
        if (last && !hasH) give(other(last, i), -1);
        room[i] = sum[i];
      } else if (t === "O" && k === 3) { room[i] = 3; give(i, 1); }
      else if (t === "B" && k === 4) { room[i] = 4; if (!nb[i].some((b) => { const j = other(b, i); return (el(j) === "N" || el(j) === "O" || el(j) === "P") && nb[j].length === (VAL[el(j)] ?? 0) + 1; })) give(i, -1); }
      else if (t === "C" && k === 1 && onMetal.has(i) && el(other(nb[i][0], i)) === "O" && nb[other(nb[i][0], i)].length === 1) { // CO on a metal
        raise(nb[i][0], 2); room[i] = 3; give(i, -1); room[other(nb[i][0], i)] = 3; give(other(nb[i][0], i), 1);
      }
    }
  }
  if (hasH) {
    // a carbon between two others in a straight line: C≡X, or X=C=X
    const straight = [...Array(n).keys()].filter((i) => el(i) === "C" && nb[i].length === 2 && lacks(i) === 2 && !onMetal.has(i) && bend(i) < -0.85);
    for (const i of straight) {
      if (lacks(i) !== 2) continue;
      const [p, q] = nb[i].slice().sort((x, y) => lacks(other(y, i)) - lacks(other(x, i)) || rel(x) - rel(y)), P = other(p, i), Q = other(q, i);
      if (lacks(P) >= 2) raise(lacks(Q) >= 2 && rel(q) < rel(p) ? q : p, 2);
      else if (lacks(P) === 1 && lacks(Q) === 1) { raise(p); raise(q); }
    }
  }

  // the rest: pair up as many unsaturated atoms as possible (augmenting paths), the shortest bonds first
  const cand = bs.filter((b) => atoms[b.a].el in VAL && atoms[b.b].el in VAL && (hasH || rel(b) < (atoms[b.a].el === "C" && atoms[b.b].el === "C" ? 0.945 : 0.93))).sort((p, q) => rel(p) - rel(q));
  const inc = new Map<number, B3[]>();
  for (const x of cand) for (const i of [x.a, x.b]) { if (!inc.has(i)) inc.set(i, []); inc.get(i)!.push(x); }
  const mate = new Map<number, B3>();
  const augment = (i: number, seen: Set<number>): boolean => {
    for (const x of inc.get(i) ?? []) {
      const j = other(x, i);
      if (seen.has(j) || lacks(j) <= 0) continue;
      seen.add(j);
      const mj = mate.get(j);
      if (!mj) { mate.set(i, x); mate.set(j, x); return true; }
      const k = other(mj, j);
      mate.delete(k);
      if (augment(k, seen)) { mate.set(i, x); mate.set(j, x); return true; }
      mate.set(k, mj);
    }
    return false;
  };
  // a carbon on a metal (aryl, carbene) is only the partner of others; what it still lacks goes to the metal
  for (const late of [false, true]) for (const i of inc.keys()) if (lacks(i) > 0 && !mate.has(i) && (onMetal.has(i) && el(i) === "C") === late && (!late || lacks(i) === 1)) augment(i, new Set([i]));
  if (hasH) {
    // an atom without a partner: a pyridinium or iminium N, or a pyrylium O, can be the partner with one bond more
    const alone = () => [...inc.keys()].some((i) => atoms[i].el === "C" && lacks(i) > 0 && !mate.has(i) && !onMetal.has(i));
    for (const [e, k] of [["N", 3], ["O", 2], ["S", 2]] as const) for (let i = 0; i < n && alone(); i++) {
      if (atoms[i].el !== e || nb[i].length !== k || lacks(i) !== 0 || charge[i] || !(inc.get(i) ?? []).some((x) => atoms[other(x, i)].el === "C" && lacks(other(x, i)) > 0)) continue;
      room[i]++;
      if (augment(i, new Set([i]))) give(i, 1); else room[i]--;
    }
  }
  for (const x of new Set(mate.values())) raise(x);
  for (const x of cand) while (x.order < 3 && lacks(x.a) > 0 && lacks(x.b) > 0 && (hasH || rel(x) < 0.88)) raise(x);

  if (hasH) for (let i = 0; i < n; i++) {
    const t = atoms[i].el, single = nb[i].length === 0 && !onMetal.has(i);
    if (single) { if (LIGHT_METAL.has(t)) give(i, 1); else if (["F", "Cl", "Br", "I"].includes(t)) give(i, -1); }
    else if (!onMetal.has(i) && lacks(i) > 0 && ["O", "S", "Se", "N"].includes(t)) give(i, -lacks(i)); // carboxylate, thiolate, amide
  }
  atoms.forEach((a, i) => { if (charge[i] && !a.charge) a.charge = charge[i]; });
  donors();

  /** An atom that has all its bonds without the metal gives a pair to it (pyridine, phosphine, CO). */
  function donors() {
    for (const b of metalBonds) {
      const ma = isMetal(atoms[b.a].el), i = ma ? b.b : b.a;
      if (ma && isMetal(atoms[b.b].el)) continue;
      if (lacks(i) > 0 || atoms[i].el === "H" || (!hasH && atoms[i].el === "C") || ["F", "Cl", "Br", "I"].includes(atoms[i].el)) {
        sum[i]++;
        if (hasH && el(i) === "C" && lacks(i) === 1 && metalBonds.filter((x) => x.a === i || x.b === i).length === 1) { b.order = 2; sum[i]++; } // carbene
        continue;
      }
      if (ma) { b.b = b.a; b.a = i; }
      b.gives = true;
    }
  }
}

/**
 * Puts the hand of each stereocentre and the side of each double bond, read from the coordinates, into a drawing that
 * is laid out next. `at`: coordinates by atom id; `lostH`: where the hydrogen sat that the drawing leaves out.
 */
export function stereoFrom3D(doc: ChemDoc, g: Graph, ri: RingInfo, at: Map<number, A3>, hs: Map<number, number>): void {
  const ranks = ecRanks(doc, g);
  const v = (i: number, c: number) => { const p = at.get(i)!, q = at.get(c)!; return [p.x - q.x, p.y - q.y, p.z - q.z]; };
  const det = (u: number[], w: number[], t: number[]) => u[0] * (w[1] * t[2] - w[2] * t[1]) - u[1] * (w[0] * t[2] - w[2] * t[0]) + u[2] * (w[0] * t[1] - w[1] * t[0]);
  const maybe: Array<() => void> = [];
  for (const a of doc.atoms) {
    const nbs = g.adj.get(a.id)!, h = hs.get(a.id) ?? 0;
    const lone = nbs.length === 3 && h === 0 && ["S", "Se", "P", "As"].includes(a.el);
    if (h > 1 || (nbs.length + h !== 4 && !lone) || nbs.length < 3 || isMetal(a.el) || nbs.some((x) => x.bond.disp === "dative" && x.bond.b === a.id)) continue;
    const ids = nbs.map((x) => x.nb), [p, q, r] = ids.map((i) => { const d = v(i, a.id), L = Math.hypot(...d) || 1; return d.map((t) => t / L); });
    const V = det(p, q, r);
    if (Math.abs(V) < 0.2) continue; // flat
    // seen from the first neighbour the next ones run anticlockwise for "@"
    const set = () => { a.chiral = { tag: V < 0 ? "@@" : "@", order: h ? [ids[0], ids[1], ids[2], -1] : ids.slice() }; };
    const kinds = new Set(ids.map((i) => ranks.get(i)));
    if (kinds.size === ids.length) set();
    else if (kinds.size === ids.length - 1 && ri.atomRings.has(a.id)) { // cis/trans on a ring
      const pair = ids.filter((i) => ids.some((j) => j !== i && ranks.get(i) === ranks.get(j)));
      if (ri.rings.some((ring) => ring.includes(a.id) && pair.every((i) => ring.includes(i)))) maybe.push(set);
    }
  }
  if (maybe.length > 1 || (maybe.length && doc.atoms.some((a) => a.chiral))) for (const f of maybe) f();
  for (const b of doc.bonds) {
    if (b.order !== 2 || ri.ringBonds.has(b.id) && ri.rings.some((r) => r.length < 8 && r.includes(b.a) && r.includes(b.b))) continue;
    const ra = g.adj.get(b.a)!.find((x) => x.nb !== b.b && x.bond.order === 1)?.nb, rb = g.adj.get(b.b)!.find((x) => x.nb !== b.a && x.bond.order === 1)?.nb;
    if (ra === undefined || rb === undefined) continue;
    const ax = v(b.b, b.a), L2 = ax[0] ** 2 + ax[1] ** 2 + ax[2] ** 2 || 1;
    const side = (i: number, c: number) => { const d = v(i, c), t = (d[0] * ax[0] + d[1] * ax[1] + d[2] * ax[2]) / L2; return d.map((x, k) => x - t * ax[k]); };
    const s = side(ra, b.a), t = side(rb, b.b), cos = (s[0] * t[0] + s[1] * t[1] + s[2] * t[2]) / (Math.hypot(...s) * Math.hypot(...t) || 1);
    if (Math.abs(cos) > 0.5) b.ez = { ra, rb, cis: cos > 0 };
  }
}
