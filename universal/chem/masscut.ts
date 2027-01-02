/**
 * Mass cuts: draw a line across a structure, and every bond the line crosses is broken. Each piece becomes a
 * formula, an exact mass and a set of ions, which are shown as a mass spectrum with their isotope patterns.
 *
 * This is bookkeeping, not a prediction of how a molecule really breaks in a spectrometer: the peaks are the
 * pieces you cut, at the same height. What it gives you is the right formula and the right m/z, with the
 * isotope pattern, so you can match what you measured.
 */

import { ChemDoc, Graph, buildGraph, components, hydrogenCount } from "./model";
import { expandAbbreviations } from "./abbrev";
import { avgMass, monoMass, ISOTOPES, ELECTRON_MASS } from "./elements";
import { hill } from "./props";

/** A cut, in the coordinates of the drawing (bond units, y down). */
export interface CutLine { x1: number; y1: number; x2: number; y2: number }

export interface CutPiece {
  /** atom ids of the drawing */
  atoms: number[];
  /** how many bonds of this piece the line cut */
  cuts: number;
  formula: string;
  formulaHtml: string;
  mw: number;
  /** monoisotopic mass of the neutral piece as it was drawn (no hydrogen added at the cut) */
  exactMass: number;
  charge: number;
  counts: Map<string, number>;
}

export interface CutResult {
  /** bond ids the line crossed */
  bonds: number[];
  pieces: CutPiece[];
  /** the whole molecule, for comparison */
  whole: CutPiece;
  /** e.g. a cut through a ring that did not separate anything */
  notes: string[];
}

// ---------------------------------------------------------------------------------- cutting

/** Do the segments a-b and c-d cross? Touching at an end does not count. */
function crosses(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number): boolean {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  const d1 = side(ax, ay, bx, by, cx, cy), d2 = side(ax, ay, bx, by, dx, dy);
  const d3 = side(cx, cy, dx, dy, ax, ay), d4 = side(cx, cy, dx, dy, bx, by);
  return d1 !== d2 && d3 !== d4 && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0;
}

/** The bonds a cut line crosses. */
export function cutBonds(doc: ChemDoc, cut: CutLine): number[] {
  const at = new Map(doc.atoms.map((a) => [a.id, a]));
  const out: number[] = [];
  for (const b of doc.bonds) {
    const A = at.get(b.a), B = at.get(b.b);
    if (!A || !B) continue;
    if (crosses(A.x, A.y, B.x, B.y, cut.x1, cut.y1, cut.x2, cut.y2)) out.push(b.id);
  }
  return out;
}

/** Formula, masses and charge of a set of atoms, with the hydrogens they have in the whole molecule. */
function pieceOf(doc: ChemDoc, g: Graph, ids: number[], cuts: number): CutPiece {
  const counts = new Map<string, number>();
  let mw = 0, ex = 0, charge = 0;
  for (const id of ids) {
    const a = g.atomById.get(id);
    if (!a || a.el === "*") continue;
    const h = hydrogenCount(g, a);
    counts.set(a.el, (counts.get(a.el) ?? 0) + 1);
    if (h) counts.set("H", (counts.get("H") ?? 0) + h);
    mw += avgMass(a.el, a.isotope) + h * avgMass("H");
    ex += monoMass(a.el, a.isotope) + h * monoMass("H");
    charge += a.charge;
  }
  const f = hill(counts, charge);
  return { atoms: ids, cuts, formula: f.txt, formulaHtml: f.html, mw, exactMass: ex, charge, counts };
}

/** Cut a drawing along a line and describe every piece. Abbreviations (OMe, Boc …) are expanded first. */
export function cutMolecule(src: ChemDoc, cut: CutLine): CutResult {
  const doc = expandAbbreviations(src);
  const g = buildGraph(doc);
  const whole = pieceOf(doc, g, doc.atoms.map((a) => a.id), 0);
  const bonds = cutBonds(doc, cut);
  const notes: string[] = [];
  if (!bonds.length) return { bonds, pieces: [], whole, notes: ["The line crosses no bond."] };
  const left: ChemDoc = { ...doc, bonds: doc.bonds.filter((b) => !bonds.includes(b.id)) };
  const cutG = buildGraph(left);
  const parts = components(left, cutG);
  const touched = new Map<number, number>(); // atom id -> how many of its bonds were cut
  for (const b of doc.bonds) {
    if (!bonds.includes(b.id)) continue;
    touched.set(b.a, (touched.get(b.a) ?? 0) + 1);
    touched.set(b.b, (touched.get(b.b) ?? 0) + 1);
  }
  const pieces = parts
    .map((ids) => pieceOf(doc, g, ids, ids.reduce((t, id) => t + (touched.get(id) ?? 0), 0)))
    .filter((p) => p.atoms.length)
    .sort((a, b) => b.exactMass - a.exactMass);
  if (pieces.length < 2) notes.push("The line cuts the molecule but the pieces stay joined (a ring needs two cuts).");
  return { bonds, pieces, whole, notes };
}

// ---------------------------------------------------------------------------------- isotopes

export interface Peak { mz: number; rel: number }

/**
 * The isotope pattern of a formula: every line with its m/z and its height against the tallest (100).
 * Lines under `cutoff` of the tallest are dropped, and lines closer than 0.002 u are added together.
 */
export function isotopePattern(counts: Map<string, number>, charge = 1, cutoff = 0.001): Peak[] {
  let dist: Peak[] = [{ mz: 0, rel: 1 }];
  const add = (mass: number, share: number, into: Map<string, Peak>) => {
    const key = mass.toFixed(3);
    const had = into.get(key);
    if (had) had.rel += share;
    else into.set(key, { mz: mass, rel: share });
  };
  for (const [el, n] of counts) {
    const iso = ISOTOPES[el] ?? [[monoMass(el), 1] as [number, number]];
    for (let k = 0; k < n; k++) {
      const next = new Map<string, Peak>();
      for (const p of dist) for (const [m, share] of iso) {
        if (share <= 0) continue;
        add(p.mz + m, p.rel * share, next);
      }
      dist = [...next.values()].filter((p) => p.rel > cutoff * 0.02).sort((a, b) => a.mz - b.mz);
      if (dist.length > 400) dist = dist.sort((a, b) => b.rel - a.rel).slice(0, 400).sort((a, b) => a.mz - b.mz);
    }
  }
  const z = Math.abs(charge) || 1;
  const top = Math.max(...dist.map((p) => p.rel), 1e-30);
  return dist
    .map((p) => ({ mz: (p.mz - charge * ELECTRON_MASS) / z, rel: p.rel / top }))
    .filter((p) => p.rel >= cutoff)
    .sort((a, b) => a.mz - b.mz);
}

// ---------------------------------------------------------------------------------- ions

export type IonMode = "ei" | "esi+" | "esi-";

export interface IonLine {
  /** which piece of the cut, -1 for the whole molecule */
  piece: number;
  /** e.g. "C7H7+•", "[C7H8+H]+" — M stands for the piece as it was cut */
  label: string;
  /** formula of the ion itself, with subscripts */
  formulaHtml: string;
  /** formula of the ion itself, as text */
  formula: string;
  /** m/z of the lightest line of the pattern */
  mz: number;
  pattern: Peak[];
  charge: number;
  /** a hydrogen moved to or from this piece, as in a rearrangement */
  hShift: number;
}

const ADDUCTS: Record<IonMode, Array<{ name: string; dh: number; charge: number }>> = {
  ei: [
    { name: "M+•", dh: 0, charge: 1 },
    { name: "[M−H]+", dh: -1, charge: 1 },
    { name: "[M+H]+", dh: 1, charge: 1 },
  ],
  "esi+": [
    { name: "[M+H]+", dh: 0, charge: 1 },
    { name: "[M+Na]+", dh: 0, charge: 1 },
    { name: "[M+K]+", dh: 0, charge: 1 },
    { name: "[M+NH4]+", dh: 0, charge: 1 },
  ],
  "esi-": [
    { name: "[M−H]−", dh: 0, charge: -1 },
    { name: "[M+Cl]−", dh: 0, charge: -1 },
    { name: "[M+HCO2]−", dh: 0, charge: -1 },
  ],
};

/** Which ions the chosen mode offers. */
export function adductNames(mode: IonMode): string[] {
  return ADDUCTS[mode].map((a) => a.name);
}

export interface IonOptions {
  mode?: IonMode;
  /** only these ion names (the rest of the mode's list is left out) */
  only?: string[];
  cutoff?: number;
  /** also the whole molecule, which is usually the tallest peak you measure (default true) */
  whole?: boolean;
}

/** Every ion of every piece, ready to draw or to put in a table. */
export function ionsFor(r: CutResult, o: IonOptions = {}): IonLine[] {
  const mode = o.mode ?? "ei";
  const wanted = ADDUCTS[mode].filter((a) => !o.only || o.only.includes(a.name));
  const out: IonLine[] = [];
  const pieces = r.pieces.length ? (o.whole === false ? r.pieces : [...r.pieces, r.whole]) : [r.whole];
  pieces.forEach((p, i) => {
    for (const a of wanted) {
      const counts = new Map(p.counts);
      if (a.dh) {
        const h = (counts.get("H") ?? 0) + a.dh;
        if (h < 0) continue;
        if (h) counts.set("H", h); else counts.delete("H");
      }
      if (mode === "esi+" && a.name === "[M+NH4]+") { counts.set("N", (counts.get("N") ?? 0) + 1); counts.set("H", (counts.get("H") ?? 0) + 4); }
      else if (mode === "esi+" && a.name === "[M+H]+") counts.set("H", (counts.get("H") ?? 0) + 1);
      else if (mode === "esi+" && a.name === "[M+Na]+") counts.set("Na", (counts.get("Na") ?? 0) + 1);
      else if (mode === "esi+" && a.name === "[M+K]+") counts.set("K", (counts.get("K") ?? 0) + 1);
      else if (mode === "esi-" && a.name === "[M−H]−") { const h = (counts.get("H") ?? 0) - 1; if (h < 0) continue; if (h) counts.set("H", h); else counts.delete("H"); }
      else if (mode === "esi-" && a.name === "[M+Cl]−") counts.set("Cl", (counts.get("Cl") ?? 0) + 1);
      else if (mode === "esi-" && a.name === "[M+HCO2]−") { counts.set("C", (counts.get("C") ?? 0) + 1); counts.set("H", (counts.get("H") ?? 0) + 1); counts.set("O", (counts.get("O") ?? 0) + 2); }
      const charge = a.charge + p.charge;
      const pattern = isotopePattern(counts, charge || 1, o.cutoff ?? 0.004);
      if (!pattern.length) continue;
      const f = hill(counts, 0);
      out.push({
        piece: r.pieces.length && i < r.pieces.length ? i : -1,
        label: a.name === "M+•" ? `${p.formula}+•` : a.name.replace("M", p.formula),
        formula: f.txt,
        formulaHtml: f.html,
        mz: pattern[0].mz,
        pattern,
        charge: charge || 1,
        hShift: a.dh,
      });
    }
  });
  return out.sort((a, b) => a.mz - b.mz);
}

/** Match measured m/z values against the lines, in ppm. */
export function matchPeaks(measured: number[], lines: IonLine[], ppm = 10): Array<{ mz: number; line: IonLine | null; error: number }> {
  return measured.map((mz) => {
    let best: IonLine | null = null, err = Infinity;
    for (const l of lines) for (const p of l.pattern) {
      const e = ((mz - p.mz) / p.mz) * 1e6;
      if (Math.abs(e) < Math.abs(err)) { err = e; best = l; }
    }
    return Math.abs(err) <= ppm ? { mz, line: best, error: err } : { mz, line: null, error: err };
  });
}

// ---------------------------------------------------------------------------------- picture

export interface SpectrumOptions {
  width?: number;
  height?: number;
  /** measured peaks drawn below the line, as m/z and height (0-100) */
  measured?: Array<{ mz: number; rel?: number }>;
  ppm?: number;
  labels?: boolean;
  dark?: boolean;
}

const n2 = (v: number) => (Math.abs(v) < 1e-4 ? "0" : String(Math.round(v * 100) / 100));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A stick spectrum of the ions, measured peaks mirrored below when given. */
export function massSpectrumSvg(lines: IonLine[], o: SpectrumOptions = {}): string {
  const W = o.width ?? 560, H = o.height ?? 260;
  const ink = o.dark ? "#d4d4d4" : "#202020", faint = o.dark ? "#4a4a4a" : "#c8c8c8";
  const all = lines.flatMap((l) => l.pattern.map((p) => p.mz)).concat((o.measured ?? []).map((m) => m.mz));
  if (!all.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="40"></svg>`;
  const lo = Math.max(0, Math.min(...all) - 12), hi = Math.max(...all) + 12;
  const padL = 34, padR = 10, padT = 66;
  const mirror = !!(o.measured && o.measured.length);
  const base = mirror ? H * 0.56 : H - 26;
  const top = padT;
  const x = (mz: number) => padL + ((mz - lo) / (hi - lo || 1)) * (W - padL - padR);
  const y = (rel: number) => base - rel * (base - top);
  const parts: string[] = [];
  // axis
  parts.push(`<line x1="${padL}" y1="${n2(base)}" x2="${W - padR}" y2="${n2(base)}" stroke="${ink}" stroke-width="1"/>`);
  const step = niceStep(hi - lo);
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) {
    parts.push(`<line x1="${n2(x(t))}" y1="${n2(base)}" x2="${n2(x(t))}" y2="${n2(base + 4)}" stroke="${ink}" stroke-width="1"/>`);
    parts.push(`<text x="${n2(x(t))}" y="${n2(base + 15)}" font-size="9" text-anchor="middle" fill="${ink}">${t}</text>`);
  }
  parts.push(`<text x="${n2(W - padR)}" y="${n2(H - 2)}" font-size="9" text-anchor="end" fill="${faint}">m/z</text>`);
  // the lines of the cut
  for (const l of lines) {
    for (const p of l.pattern) {
      const w = p.rel > 0.99 ? 1.6 : 1.1;
      parts.push(`<line x1="${n2(x(p.mz))}" y1="${n2(base)}" x2="${n2(x(p.mz))}" y2="${n2(y(p.rel))}" stroke="${ink}" stroke-width="${w}"/>`);
    }
  }
  // labels, in rows so that close ions do not write over each other
  if (o.labels !== false) {
    const rows: number[] = [];
    const placed = [...lines].sort((a, b) => a.mz - b.mz);
    for (const l of placed) {
      const cx = x(l.pattern[0].mz);
      const half = Math.max(l.label.length * 2.9, 16);
      let row = 0;
      while (row < 3 && rows[row] !== undefined && cx - half < rows[row]) row++;
      if (row >= 3 || (rows[row] !== undefined && cx - half < rows[row])) continue; // too crowded: leave this one out
      rows[row] = cx + half;
      const ty = y(1) - 17 - row * 19;
      parts.push(`<text x="${n2(cx)}" y="${n2(ty)}" font-size="9.5" text-anchor="middle" fill="${ink}">${esc(l.label)}</text>`);
      parts.push(`<text x="${n2(cx)}" y="${n2(ty + 9)}" font-size="8.5" text-anchor="middle" fill="${faint}">${l.mz.toFixed(4)}</text>`);
      if (row) parts.push(`<line x1="${n2(cx)}" y1="${n2(ty + 12)}" x2="${n2(cx)}" y2="${n2(y(1))}" stroke="${faint}" stroke-width="0.5"/>`);
    }
  }
  // what was measured, mirrored below
  if (mirror) {
    const bottom = H - 26;
    const my = (rel: number) => base + rel * (bottom - base);
    const topMeas = Math.max(...o.measured!.map((m) => m.rel ?? 100), 1);
    for (const m of o.measured!) {
      const hit = matchPeaks([m.mz], lines, o.ppm ?? 10)[0];
      const col = hit.line ? "#2e7d32" : "#c62828";
      parts.push(`<line x1="${n2(x(m.mz))}" y1="${n2(base)}" x2="${n2(x(m.mz))}" y2="${n2(my((m.rel ?? 100) / topMeas))}" stroke="${col}" stroke-width="1.3"/>`);
    }
    parts.push(`<text x="${padL}" y="${n2(base - 4)}" font-size="9" fill="${faint}">cut</text>`);
    parts.push(`<text x="${padL}" y="${n2(base + 12)}" font-size="9" fill="${faint}">measured</text>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif">${parts.join("")}</svg>`;
}

function niceStep(span: number): number {
  const raw = span / 6;
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * mag) return m * mag;
  return 10 * mag;
}

/** The cut as a Markdown table, for putting in a note. */
export function cutTable(r: CutResult, lines: IonLine[]): string {
  const rows = [`| Piece | Formula | Exact mass | Ion | m/z |`, `|---|---|---|---|---|`];
  for (const l of lines) {
    const p = l.piece >= 0 ? r.pieces[l.piece] : r.whole;
    rows.push(`| ${l.piece >= 0 ? l.piece + 1 : "whole"} | ${p.formula} | ${p.exactMass.toFixed(4)} | ${l.label} | ${l.mz.toFixed(4)} |`);
  }
  return rows.join("\n");
}
