// SVG renderer in ChemDraw "ACS Document 1996" proportions.

import { elementColor } from "../chem/elements";
import { Atom, Bond, BondDisplay, ChemDoc, Graph, Shape, buildGraph, hydrogenCount, isOverValent, oxidOf } from "../chem/model";
import { richRuns, Run } from "../chem/richtext";
import { findRings, RingInfo } from "../chem/rings";
import { reversedLabel } from "../chem/abbrev";
import { renderKept } from "./kept";
import { journalStyle } from "../chem/journals";

export interface RenderOptions {
  bondLength?: number; // px per standard bond
  colorAtoms?: boolean;
  color?: string; // main ink
  fontFamily?: string;
  padding?: number;
  showCarbons?: boolean;
  showValenceErrors?: boolean;
  background?: string | null;
  /** scale factor for the outer width/height attributes */
  scale?: number;
  maxWidth?: number;
  maxHeight?: number;
  metadata?: string; // raw (already escaped) XML placed in <metadata>
  className?: string;
}

const DEF: Required<Omit<RenderOptions, "metadata" | "maxWidth" | "maxHeight" | "className">> = {
  bondLength: 24,
  colorAtoms: true,
  color: "currentColor",
  fontFamily: "Arial, Helvetica, sans-serif",
  padding: 8,
  showCarbons: false,
  showValenceErrors: false,
  background: null,
  scale: 1,
};

// Proportions for drawings without their own ChemDraw style come from chem/journals.ts (default ACS Document 1996).

// rough Arial advance widths (em)
const W: Record<string, number> = {
  i: 0.222, j: 0.222, l: 0.222, f: 0.278, t: 0.278, r: 0.333, I: 0.278, J: 0.5, "(": 0.333, ")": 0.333, " ": 0.278,
  m: 0.833, w: 0.722, M: 0.833, W: 0.944, "+": 0.584, "-": 0.333, "−": 0.584, ",": 0.278, ".": 0.278, "°": 0.4,
};
const charW = (c: string) => W[c] ?? (c >= "A" && c <= "Z" ? 0.667 : c >= "0" && c <= "9" ? 0.556 : 0.556);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

interface Seg { t: string; sub?: boolean; sup?: boolean }
interface LabelBox { x0: number; x1: number; y0: number; y1: number }

interface Ctx {
  o: typeof DEF;
  bl: number; lw: number; fs: number; sp: number; margin: number;
  /** px per point, wedge wide-end width, bold-bond width, hash spacing (px) */
  pxPt: number; wedgeW: number; boldW: number; hashStep: number;
  /** drawing comes from ChemDraw: its own colours, fonts and proportions win */
  cd: boolean; labelFont: string; captionFont: string; captionSize: number;
  g: Graph; ri: RingInfo;
  /** deuterium/tritium atoms folded into their neighbour's label (CD3, ND2) */
  iso: Map<number, { D: number; T: number }>;
  boxes: Map<number, LabelBox>;
  out: string[];
  /** fills drawn behind everything (ChemDraw filled boxes, ring colours, label highlights), with their drawing order */
  bg: Array<{ z: number; svg: string }>;
  minX: number; minY: number; maxX: number; maxY: number;
}

const ext = (c: Ctx, x: number, y: number) => {
  if (x < c.minX) c.minX = x; if (x > c.maxX) c.maxX = x; if (y < c.minY) c.minY = y; if (y > c.maxY) c.maxY = y;
};

function splitDigits(text: string, mode: "label" | "free"): Seg[] {
  const segs: Seg[] = [];
  let prev = "";
  for (const ch of text) {
    const isDigit = ch >= "0" && ch <= "9";
    const sub = isDigit && (mode === "label" ? prev !== "" : /[A-Za-z)\]]/.test(prev) || (segs.length && segs[segs.length - 1].sub && /\d/.test(prev)));
    const last = segs[segs.length - 1];
    if (last && !!last.sub === !!sub && !last.sup) last.t += ch;
    else segs.push({ t: ch, sub: !!sub });
    prev = ch;
  }
  return segs;
}

function segWidth(s: Seg, fs: number) {
  let w = 0;
  for (const ch of s.t) w += charW(ch);
  return w * fs * (s.sub || s.sup ? 0.7 : 1);
}

/** Build label segments for an atom; returns null if no label drawn. */
interface LabelSpec { segs: Seg[]; anchor: number; anchorChar: number; color: string; vert?: { segs: Seg[]; up: boolean } }
function atomLabel(c: Ctx, a: Atom): LabelSpec | null {
  const g = c.g;
  const deg = g.adj.get(a.id)!.length;
  const color = a.color ?? (c.o.colorAtoms && !c.cd ? elementColor(a.el) ?? c.o.color : c.o.color);
  const nbs = g.adj.get(a.id)!.map(({ nb }) => g.atomById.get(nb)!);
  let sumDx = 0;
  for (const nb of nbs) sumDx += nb.x - a.x;
  const fromRight = nbs.length > 0 && sumDx > 0.05;
  if (a.label) {
    const txt = !a.labelFixed && fromRight && nbs.length === 1 ? reversedLabel(a.label) : a.label;
    const segs = splitDigits(txt, "label");
    if (a.charge && !a.chargeMark) segs.push({ t: chargeText(a.charge), sup: true });
    const lc = a.color ?? c.o.color;
    if (a.labelFixed) {
      if (a.labelSide !== "r") return { segs, anchor: 0, anchorChar: 0, color: lc };
      let si = segs.length - 1;
      while (si > 0 && (segs[si].sub || segs[si].sup || !/[A-Za-z]/.test(segs[si].t))) si--;
      let ci = segs[si].t.length - 1;
      while (ci > 0 && !/[A-Z]/.test(segs[si].t[ci])) ci--;
      return { segs, anchor: si, anchorChar: ci, color: lc };
    }
    const reversed = txt !== a.label;
    // anchor: first char normally, last "real" char when reversed
    if (reversed) {
      let si = segs.length - 1;
      while (si > 0 && (segs[si].sub || segs[si].sup)) si--;
      return { segs, anchor: si, anchorChar: segs[si].t.length - 1, color: lc };
    }
    return { segs, anchor: 0, anchorChar: 0, color: lc };
  }
  const isC = a.el === "C";
  const iso = c.iso.get(a.id);
  const nIso = iso ? iso.D + iso.T : 0;
  if (isC && !c.o.showCarbons && !a.showLabel && !iso && deg > 0 && !a.isotope && !(a.charge && deg === 0)) return null;
  const hPlain = Math.max(0, hydrogenCount(g, a) - nIso);
  const h = hPlain + nIso;
  const segs: Seg[] = [];
  if (a.isotope) segs.push({ t: String(a.isotope), sup: true });
  const main = a.el === "*" ? "R" : a.el;
  const cnt = (sym: string, n: number): Seg[] => (n ? [{ t: sym }, ...(n > 1 ? [{ t: String(n), sub: true }] : [])] : []);
  const hSegs: Seg[] = [...cnt("H", hPlain), ...cnt("D", iso?.D ?? 0), ...cnt("T", iso?.T ?? 0)];
  // Co(III) with a charge: “III” and the charge stand apart
  const q = a.charge && !a.chargeMark ? chargeText(a.charge) : "", chg: Seg[] = a.oxid || q ? [{ t: [a.oxid, q].filter(Boolean).join(" "), sup: true }] : [];
  const rad: Seg[] = a.radical && !a.radicalMark ? [{ t: "•", sup: true }] : [];
  // choose H side: right, left, above, below (first free sector)
  const angs = nbs.map((nb) => Math.atan2(nb.y - a.y, nb.x - a.x) * 180 / Math.PI);
  const occupied = (lo: number, hi: number) => angs.some((t) => (lo <= hi ? t > lo && t < hi : t > lo || t < hi));
  let hPos: "r" | "l" | "u" | "d" = "r";
  if (h && nbs.length) {
    if (!occupied(-55, 55)) hPos = "r";
    else if (!occupied(125, -125)) hPos = "l";
    else if (!occupied(-145, -35)) hPos = "u";
    else if (!occupied(35, 145)) hPos = "d";
    else hPos = fromRight ? "l" : "r";
    if (nbs.length === 1 && hPos === "r" && fromRight) hPos = "l";
    if (a.labelSide === "r") hPos = "l";
    else if (a.labelSide === "l") hPos = "r";
    else if (a.labelSide === "u" || a.labelSide === "d") hPos = a.labelSide;
  } else if (h && !nbs.length && ["O", "S", "Se", "Te", "F", "Cl", "Br", "I"].includes(a.el)) hPos = "l"; // H2O, HCl
  if (h && hPos === "l") {
    segs.push(...hSegs);
    const anchor = segs.length;
    segs.push({ t: main }, ...chg, ...rad);
    return { segs, anchor, anchorChar: 0, color };
  }
  const anchor = segs.length;
  if (h && (hPos === "u" || hPos === "d")) {
    segs.push({ t: main }, ...chg, ...rad);
    return { segs, anchor, anchorChar: 0, color, vert: { segs: hSegs, up: hPos === "u" } };
  }
  segs.push({ t: main }, ...hSegs, ...chg, ...rad);
  return { segs, anchor, anchorChar: 0, color };
}

function chargeText(q: number) {
  const n = Math.abs(q);
  return (n > 1 ? String(n) : "") + (q > 0 ? "+" : "−");
}

/** Element/H counts of a label text such as "H3N+", "HO", "CD3" (charges and isotope prefixes ignored). */
function labelCounts(text: string): Map<string, number> {
  const m = new Map<string, number>();
  const t = text.replace(/<[^>]+>/g, "").replace(/\d*[+\-−]+$/, "").replace(/[•·\s]/g, "").replace(/^\d+/, "");
  for (const x of t.matchAll(/([A-Z][a-z]?)(\d*)/g)) m.set(x[1], (m.get(x[1]) ?? 0) + (x[2] ? parseInt(x[2]) : 1));
  return m;
}




/** Is ChemDraw's stored label text still right for this atom (same element and hydrogens)? */
function cdLabelValid(c: Ctx, a: Atom): boolean {
  const L = a.cdLabel;
  if (!L) return false;
  const plain = L.text.replace(/<[^>]+>/g, "");
  if (a.label) {
    const p = plain.replace(/\s/g, ""), l = a.label.replace(/<[^>]+>/g, "").replace(/\s/g, "");
    // ChemDraw shows right-attached group labels reversed (CF3 → F3C)
    return p === l || (p.length === l.length && [...p].sort().join("") === [...l].sort().join(""));
  }
  if (a.el === "*") return false;
  const iso = c.iso.get(a.id);
  const nIso = iso ? iso.D + iso.T : 0;
  const want = new Map<string, number>([[a.el, 1]]);
  const h = Math.max(0, hydrogenCount(c.g, a) - nIso);
  if (a.el === "H") want.set("H", 1 + h); else if (h) want.set("H", h);
  if (iso?.D) want.set("D", iso.D);
  if (iso?.T) want.set("T", iso.T);
  // oxidation states and charges written as superscripts (Co^III, Ni^II, N^+) are decoration, not atoms
  const got = labelCounts(L.text.replace(/<sup>\s*(?:(?:[IVX]+|0)?\s*(?:\d*[+\-−•·]+\d*)?)\s*<\/sup>/g, ""));
  if (got.size !== want.size || (a.oxid ?? "") !== (oxidOf(L.text) ?? "")) return false;
  for (const [k, v] of want) if (got.get(k) !== v) return false;
  return true;
}

/** Draw the label exactly where and as ChemDraw had it. */
function drawCdLabel(c: Ctx, a: Atom) {
  const L = a.cdLabel!;
  const fs = (L.size ?? (c.cd ? c.fs / c.pxPt : 10)) * c.pxPt;
  const runs = richRuns(L.text, false, false);
  const plain = runs.map((r) => r.t).join("");
  if (a.charge && !a.chargeMark && !/[+\-−]/.test(plain)) runs.push({ t: chargeText(a.charge), sup: true });
  if (a.radical && !a.radicalMark && !plain.includes("•")) runs.push({ t: "•", sup: true });
  const color = a.color ?? (c.o.colorAtoms && !c.cd ? elementColor(a.el) ?? c.o.color : c.o.color);
  const x = a.x + L.dx * c.bl, y = a.y + L.dy * c.bl;
  const m = c.margin;
  if (L.bold) for (const r of runs) r.b = true;
  const w = runsWidth(runs, fs);
  const anchor = L.align === "right" ? "end" : L.align === "center" ? "middle" : "start";
  let s = `<text x="${n2(x)}" y="${n2(y)}" font-size="${n2(fs)}" text-anchor="${anchor}" fill="${color}" font-family="${esc(c.labelFont)}"${L.bold ? ` font-weight="bold"` : ""}${L.italic ? ` font-style="italic"` : ""}>`;
  let dyState = 0;
  for (const r of runs) {
    const want = r.sub ? 0.28 * fs : r.sup ? -0.42 * fs : 0;
    const dy = want - dyState; dyState = want;
    s += `<tspan${dy ? ` dy="${n2(dy)}"` : ""}${r.sub || r.sup ? ` font-size="${n2(fs * 0.7)}"` : ""}${r.b && !L.bold ? ` font-weight="bold"` : ""}${r.i && !L.italic ? ` font-style="italic"` : ""}${r.c ? ` fill="${esc(r.c)}"` : ""}>${esc(r.t)}</tspan>`;
  }
  c.out.push(s + "</text>");
  let x0: number, x1: number, y0: number, y1: number;
  if (L.box) { x0 = a.x + L.box[0] * c.bl; y0 = a.y + L.box[1] * c.bl; x1 = a.x + L.box[2] * c.bl; y1 = a.y + L.box[3] * c.bl; }
  else { x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2; x1 = x0 + w; y0 = y - 0.72 * fs; y1 = y + 0.22 * fs; }
  if (a.highlight) {
    // ChemDraw highlight: a rounded box in the highlight colour behind the label (bold text runs wider than its stored box)
    const tx0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    const hx0 = Math.min(x0, tx0) - 0.3 * fs, hx1 = Math.max(x1, tx0 + w) + 0.3 * fs, hy0 = y0 - 0.2 * fs, hy1 = y1 + 0.3 * fs;
    c.bg.push({ z: 1e6 + 1, svg: `<rect x="${n2(hx0)}" y="${n2(hy0)}" width="${n2(hx1 - hx0)}" height="${n2(hy1 - hy0)}" rx="${n2(0.35 * fs)}" fill="${a.highlight}" stroke="none"/>` });
    ext(c, hx0, hy0); ext(c, hx1, hy1);
  }
  // ChemDraw clips bonds at the glyph box plus the margin
  c.boxes.set(a.id, { x0: x0 - m, x1: x1 + m, y0: y0 - m, y1: y1 + m });
  ext(c, x0 - 1, y0 - 1); ext(c, x1 + 1, y1 + 1);
}

function drawLabel(c: Ctx, a: Atom) {
  // a lone "⚫"/"●" label is a dot (ChemDraw users mark a substituent with it): draw a real filled circle
  const dotText = (a.cdLabel?.text ?? a.label ?? "").replace(/<[^>]+>/g, "");
  if (a.el === "*" && /^\s*[\u26AB\u25CF]\s*$/.test(dotText)) {
    const fs = (a.cdLabel?.size ? a.cdLabel.size * c.pxPt : c.fs), r = 0.28 * fs, m = c.margin;
    c.out.push(`<circle cx="${n2(a.x)}" cy="${n2(a.y)}" r="${n2(r)}" fill="${a.color ?? c.o.color}" stroke="none"/>`);
    c.boxes.set(a.id, { x0: a.x - r - m, x1: a.x + r + m, y0: a.y - r - m, y1: a.y + r + m });
    ext(c, a.x - r, a.y - r); ext(c, a.x + r, a.y + r);
    return;
  }
  if (a.cdLabel && cdLabelValid(c, a)) { drawCdLabel(c, a); return; }
  const lab = atomLabel(c, a);
  if (!lab) return;
  const { fs } = c;
  const widths = lab.segs.map((s) => segWidth(s, fs));
  let before = 0;
  for (let i = 0; i < lab.anchor; i++) before += widths[i];
  const as = lab.segs[lab.anchor];
  let inSeg = 0;
  for (let k = 0; k < lab.anchorChar; k++) inSeg += charW(as.t[k]) * fs;
  const anchorW = charW(as.t[lab.anchorChar] ?? "C") * fs;
  const x0 = a.x - before - inSeg - anchorW / 2;
  const base = a.y + 0.358 * fs;
  const total = widths.reduce((s, w) => s + w, 0);
  let s = `<text x="${n2(x0)}" y="${n2(base)}" font-size="${n2(fs)}" fill="${lab.color}"${c.cd ? ` font-family="${esc(c.labelFont)}"` : ""}>`;
  let dyState = 0;
  lab.segs.forEach((sg) => {
    const want = sg.sub ? 0.28 * fs : sg.sup ? -0.42 * fs : 0;
    const dy = want - dyState;
    dyState = want;
    const size = sg.sub || sg.sup ? ` font-size="${n2(fs * 0.7)}"` : "";
    s += `<tspan${dy ? ` dy="${n2(dy)}"` : ""}${size}>${esc(sg.t)}</tspan>`;
  });
  s += "</text>";
  c.out.push(s);
  const m = c.margin;
  let y0 = a.y - 0.37 * fs - m, y1 = a.y + 0.37 * fs + m;
  if (lab.vert) {
    const vw = lab.vert.segs.reduce((acc, sg) => acc + segWidth(sg, fs), 0);
    const vp = c.cd ? 0.83 : 0.95, vy = lab.vert.up ? base - fs * vp : base + fs * vp;
    let t = `<text x="${n2(a.x - charW("H") * fs / 2)}" y="${n2(vy)}" font-size="${n2(fs)}" fill="${lab.color}">`;
    let st = 0;
    for (const sg of lab.vert.segs) { const want = sg.sub ? 0.28 * fs : 0; const dy = want - st; st = want; t += `<tspan${dy ? ` dy="${n2(dy)}"` : ""}${sg.sub ? ` font-size="${n2(fs * 0.7)}"` : ""}>${esc(sg.t)}</tspan>`; }
    c.out.push(t + "</text>");
    if (lab.vert.up) y0 -= fs * vp; else y1 += fs * vp;
    ext(c, a.x - vw, vy - fs); ext(c, a.x + vw, vy + fs * 0.3);
  }
  // clipping box: full label text +- margin
  c.boxes.set(a.id, { x0: x0 - m, x1: x0 + total + m, y0, y1 });
  // tighter box around the anchor glyph used for bonds coming from the far side
  ext(c, x0 - 2, a.y - fs * 0.7); ext(c, x0 + total + 2, a.y + fs * 0.6);
}

/** Parameter t (0..1) at which segment A->B leaves the label box around A. */
function clipT(box: LabelBox | undefined, ax: number, ay: number, bx: number, by: number): number {
  if (!box) return 0;
  const dx = bx - ax, dy = by - ay;
  let t = 1;
  if (dx > 1e-9) t = Math.min(t, (box.x1 - ax) / dx); else if (dx < -1e-9) t = Math.min(t, (box.x0 - ax) / dx);
  if (dy > 1e-9) t = Math.min(t, (box.y1 - ay) / dy); else if (dy < -1e-9) t = Math.min(t, (box.y0 - ay) / dy);
  return Math.max(0, Math.min(1, t));
}

function line(c: Ctx, x1: number, y1: number, x2: number, y2: number, extra = "") {
  c.out.push(`<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}"${extra}/>`);
  ext(c, x1, y1); ext(c, x2, y2);
}

function bondSide(c: Ctx, b: Bond, A: Atom, B: Atom): { side: number; inRing: boolean } {
  const rings = c.ri.bondRings.get(b.id);
  const dx = B.x - A.x, dy = B.y - A.y;
  if (rings && rings.length) {
    // prefer the ring with most double bonds, then smallest
    let best = rings[0], bestScore = -Infinity;
    for (const r of rings) {
      const dbl = c.ri.ringBondIds[r].filter((id) => c.g.adj.get(c.ri.rings[r][0]) && dblIds.has(id)).length;
      const sc = dbl * 10 - c.ri.rings[r].length;
      if (sc > bestScore) { bestScore = sc; best = r; }
    }
    let cx = 0, cy = 0;
    for (const id of c.ri.rings[best]) { const at = c.g.atomById.get(id)!; cx += at.x; cy += at.y; }
    cx /= c.ri.rings[best].length; cy /= c.ri.rings[best].length;
    const cr = dx * (cy - A.y) - dy * (cx - A.x);
    return { side: cr > 0 ? 1 : -1, inRing: true };
  }
  let s = 0;
  for (const [at, other] of [[A, B], [B, A]] as const) {
    for (const { nb } of c.g.adj.get(at.id)!) {
      if (nb === other.id) continue;
      const q = c.g.atomById.get(nb)!;
      const cr = dx * (q.y - A.y) - dy * (q.x - A.x);
      s += cr > 0 ? 1 : -1;
    }
  }
  return { side: s >= 0 ? 1 : -1, inRing: false };
}
let dblIds = new Set<number>();

/** Extra SVG attributes for a ChemDraw bond display style. */
function dispAttr(c: Ctx, d: BondDisplay | undefined, color: string | undefined): string {
  let x = color ? ` stroke="${color}"` : "";
  if (d === "bold") x += ` stroke-width="${n2(c.boldW)}" stroke-linecap="butt"`;
  else if (d === "dash") x += ` stroke-dasharray="${n2(c.lw * 3)} ${n2(c.lw * 3)}" stroke-linecap="butt"`;
  else if (d === "hbond") x += ` stroke-dasharray="${n2(c.lw * 1.6)} ${n2(c.lw * 2.4)}" stroke-linecap="butt"`;
  else if (d === "dot") x += ` stroke-dasharray="0 ${n2(c.lw * 3.2)}" stroke-width="${n2(c.lw * 1.6)}"`;
  return x;
}

/** Hashed (non-wedged) line of constant width between two points. */
function hashLine(c: Ctx, ax: number, ay: number, bx: number, by: number, color: string | undefined, w0?: number, w1?: number) {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1e-6) return;
  const px = -(by - ay) / len, py = (bx - ax) / len;
  const n = Math.max(2, Math.round(len / c.hashStep));
  const W0 = w0 ?? c.boldW, W1 = w1 ?? W0;
  let d = "";
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const w = (W0 + (W1 - W0) * t) / 2;
    const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
    d += `M${n2(x + px * w)} ${n2(y + py * w)}L${n2(x - px * w)} ${n2(y - py * w)}`;
  }
  c.out.push(`<path d="${d}" stroke-width="${n2(c.lw * 0.9)}" stroke-linecap="butt"${color ? ` stroke="${color}"` : ""}/>`);
  ext(c, ax, ay); ext(c, bx, by);
}

/** Inner-line trim at atom `at` for a double bond offset to `side`: the line ends on the bisector of the neighbouring bond (ChemDraw style). */
function innerTrim(c: Ctx, at: Atom, other: Atom, side: number, sp = c.sp): number {
  const ux = other.x - at.x, uy = other.y - at.y, L = Math.hypot(ux, uy) || 1;
  const px = -uy / L, py = ux / L;
  let best = Infinity;
  for (const { nb } of c.g.adj.get(at.id)!) {
    if (nb === other.id) continue;
    const q = c.g.atomById.get(nb)!;
    const vx = q.x - at.x, vy = q.y - at.y, VL = Math.hypot(vx, vy) || 1;
    if ((vx * px + vy * py) * side <= 0) continue; // neighbour on the other side
    const ang = Math.acos(Math.max(-1, Math.min(1, (vx * ux + vy * uy) / (VL * L))));
    if (ang < best) best = ang;
  }
  if (best === Infinity) return 0;
  return Math.min(sp / Math.tan(best / 2), L * 0.35);
}

function drawBond(c: Ctx, b: Bond) {
  const A = c.g.atomById.get(b.a), B = c.g.atomById.get(b.b);
  if (!A || !B) return;
  const L = Math.hypot(B.x - A.x, B.y - A.y);
  if (L < 1e-6) return;
  const ux = (B.x - A.x) / L, uy = (B.y - A.y) / L;
  const px = -uy, py = ux; // perpendicular: on screen (y down) this is the right-hand side of A->B
  const boxA = c.boxes.get(A.id), boxB = c.boxes.get(B.id);
  const col = b.color;
  const clip = (ax: number, ay: number, bx: number, by: number): [number, number, number, number] | null => {
    const t0 = clipT(boxA, ax, ay, bx, by);
    const t1 = 1 - clipT(boxB, bx, by, ax, ay);
    if (t1 - t0 < 0.02) return null;
    return [ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1];
  };
  const seg = (ax: number, ay: number, bx: number, by: number, d?: BondDisplay) => {
    const r = clip(ax, ay, bx, by);
    if (!r) return;
    if (d === "hash") hashLine(c, r[0], r[1], r[2], r[3], col);
    else line(c, r[0], r[1], r[2], r[3], dispAttr(c, d, col) + (b.cdLine && d !== "bold" ? ` stroke-width="${n2(Math.max(b.cdLine * c.pxPt, 0.5))}"` : ""));
  };

  if (b.stereo === 1 || b.stereo === 6) {
    const r = clip(A.x, A.y, B.x, B.y);
    if (!r) return;
    const [ax, ay, bx, by] = [A.x + (r[0] - A.x) * (boxA ? 1 : 0), A.y + (r[1] - A.y) * (boxA ? 1 : 0), r[2], r[3]];
    const ww = c.wedgeW;
    const ink = col ?? c.o.color;
    if (b.stereo === 1) {
      const nw = c.lw * 0.6;
      const pts = `${n2(ax + px * nw / 2)},${n2(ay + py * nw / 2)} ${n2(bx + px * ww / 2)},${n2(by + py * ww / 2)} ${n2(bx - px * ww / 2)},${n2(by - py * ww / 2)} ${n2(ax - px * nw / 2)},${n2(ay - py * nw / 2)}`;
      if (b.disp === "hollow") c.out.push(`<polygon points="${pts}" fill="none" stroke="${ink}"/>`);
      else c.out.push(`<polygon points="${pts}" fill="${ink}" stroke="none"/>`);
    } else {
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(3, Math.round(len / c.hashStep));
      let d = "";
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const w = (c.lw + (ww - c.lw) * t) / 2;
        const x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
        d += `M${n2(x + px * w)} ${n2(y + py * w)}L${n2(x - px * w)} ${n2(y - py * w)}`;
      }
      c.out.push(`<path d="${d}" stroke-width="${n2(c.lw * 0.9)}" stroke-linecap="butt"${col ? ` stroke="${col}"` : ""}/>`);
    }
    ext(c, ax, ay); ext(c, bx, by);
    return;
  }
  if (b.stereo === 4 && b.order === 1) {
    const r = clip(A.x, A.y, B.x, B.y);
    if (!r) return;
    const [ax, ay, bx, by] = r;
    const len = Math.hypot(bx - ax, by - ay);
    const waves = Math.max(2, Math.round(len / (c.bl * 0.16)));
    const amp = c.bl * 0.07;
    let d = `M${n2(ax)} ${n2(ay)}`;
    for (let k = 0; k < waves; k++) {
      const t1 = (k + 0.5) / waves, t2 = (k + 1) / waves;
      const sgn = k % 2 ? -1 : 1;
      const cx = ax + (bx - ax) * t1 + px * amp * 2 * sgn, cy = ay + (by - ay) * t1 + py * amp * 2 * sgn;
      d += ` Q${n2(cx)} ${n2(cy)} ${n2(ax + (bx - ax) * t2)} ${n2(ay + (by - ay) * t2)}`;
    }
    c.out.push(`<path d="${d}" fill="none"${col ? ` stroke="${col}"` : ""}/>`);
    ext(c, ax, ay); ext(c, bx, by);
    return;
  }

  const sp = b.cdSpacing !== undefined ? b.cdSpacing * c.bl : c.sp;
  if (b.order === 1 || b.order === 4) {
    if (b.disp === "dative") {
      let r = clip(A.x, A.y, B.x, B.y);
      const long = (q: typeof r) => (q ? Math.hypot(q[2] - q[0], q[3] - q[1]) : 0);
      // two labels close together (N and Pd): go a little into the free corners of their boxes, so the arrow is always there
      if (long(r) < c.lw * 9) {
        const mid = [(A.x + B.x) / 2, (A.y + B.y) / 2], half = Math.min(c.lw * 4.5, Math.hypot(B.x - A.x, B.y - A.y) * 0.22);
        const m = r ? [(r[0] + r[2]) / 2, (r[1] + r[3]) / 2] : mid;
        r = [m[0] - ux * half, m[1] - uy * half, m[0] + ux * half, m[1] + uy * half];
      }
      if (!r) return;
      const hl = Math.min(c.lw * 7, long(r) * 0.6);
      line(c, r[0], r[1], r[2] - ux * hl * 0.8, r[3] - uy * hl * 0.8, dispAttr(c, undefined, col));
      arrowHead(c, r[2], r[3], ux, uy, "both", col, { L: hl, C: hl * 0.85, W: c.lw * 2.2, type: "solid" });
      return;
    }
    seg(A.x, A.y, B.x, B.y, b.disp);
    if (b.order === 4) {
      const { side } = bondSide(c, b, A, B);
      const ox = px * sp * side, oy = py * sp * side;
      seg(A.x + ox + ux * sp * 0.6, A.y + oy + uy * sp * 0.6, B.x + ox - ux * sp * 0.6, B.y + oy - uy * sp * 0.6, "dash");
    }
    return;
  }
  if (b.order === 3) {
    seg(A.x, A.y, B.x, B.y, b.disp);
    seg(A.x + px * sp, A.y + py * sp, B.x + px * sp, B.y + py * sp, b.disp2);
    seg(A.x - px * sp, A.y - py * sp, B.x - px * sp, B.y - py * sp, b.disp2);
    return;
  }
  // double
  const degA = c.g.adj.get(A.id)!.length, degB = c.g.adj.get(B.id)!.length;
  let centred = b.dbl === 2;
  const { side: autoSide, inRing } = bondSide(c, b, A, B);
  if (!b.dbl && !inRing) {
    if ((degA === 1 && boxA) || (degB === 1 && boxB) || (degA === 1 && degB === 1)) centred = true;
    if ((degA === 1 && !boxA && degB > 2) || (degB === 1 && !boxB && degA > 2)) centred = true;
  }
  if (centred) {
    const h = sp / 2;
    seg(A.x + px * h, A.y + py * h, B.x + px * h, B.y + py * h, b.disp);
    seg(A.x - px * h, A.y - py * h, B.x - px * h, B.y - py * h, b.disp2 ?? b.disp);
    return;
  }
  const side = b.dbl === 1 ? 1 : b.dbl === -1 ? -1 : autoSide;
  seg(A.x, A.y, B.x, B.y, b.disp);
  const ox = px * sp * side, oy = py * sp * side;
  const trimA = boxA ? 0 : innerTrim(c, A, B, side, sp), trimB = boxB ? 0 : innerTrim(c, B, A, side, sp);
  seg(A.x + ox + ux * trimA, A.y + oy + uy * trimA, B.x + ox - ux * trimB, B.y + oy - uy * trimB, b.disp2);
}

function drawCarbonCharge(c: Ctx, a: Atom) {
  if (a.charge && a.chargeMark) {
    // ChemDraw's own charge symbol position
    const k = a.chargeMark, x = a.x + k.dx * c.bl, y = a.y + k.dy * c.bl;
    const r = Math.max(k.r * c.bl, c.fs * 0.28);
    const ink = a.color ?? c.o.color;
    const cs = a.color ? ` stroke="${a.color}"` : "";
    if (k.circled) c.out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}" fill="none"${cs}/>`);
    const h = k.circled ? r * 0.6 : r * 0.8;
    line(c, x - h, y, x + h, y, cs);
    if (a.charge > 0) line(c, x, y - h, x, y + h, cs);
    if (Math.abs(a.charge) > 1) c.out.push(`<text x="${n2(x - r * 1.1)}" y="${n2(y + c.fs * 0.3)}" font-size="${n2(c.fs * 0.8)}" text-anchor="end" fill="${ink}" stroke="none">${Math.abs(a.charge)}</text>`);
    ext(c, x - r, y - r); ext(c, x + r, y + r);
    return;
  }
  if (!a.charge || c.boxes.has(a.id)) return;
  const g = c.g;
  // place in the largest free direction
  const angs = g.adj.get(a.id)!.map(({ nb }) => { const q = g.atomById.get(nb)!; return Math.atan2(q.y - a.y, q.x - a.x); }).sort((x, y) => x - y);
  let th = -Math.PI / 4;
  if (angs.length) {
    let gs = angs[angs.length - 1], gap = angs[0] + 2 * Math.PI - gs;
    for (let i = 1; i < angs.length; i++) if (angs[i] - angs[i - 1] > gap) { gap = angs[i] - angs[i - 1]; gs = angs[i - 1]; }
    th = gs + gap / 2;
  }
  const r = c.fs * 0.75;
  const x = a.x + Math.cos(th) * r, y = a.y + Math.sin(th) * r;
  c.out.push(`<text x="${n2(x)}" y="${n2(y + c.fs * 0.3)}" font-size="${n2(c.fs * 0.85)}" text-anchor="middle" fill="${a.color ?? c.o.color}" stroke="none" font-family="${esc(c.o.fontFamily)}">${chargeText(a.charge)}</text>`);
  ext(c, x - c.fs * 0.5, y - c.fs * 0.5); ext(c, x + c.fs * 0.5, y + c.fs * 0.5);
}

interface HeadGeom { L: number; C: number; W: number; type: "solid" | "hollow" | "angle" }

function defaultHead(c: Ctx): HeadGeom {
  // legacy look, or ChemDraw's default arrowhead (HeadSize 1000, CenterSize 875, Width 250 → ×lw/100)
  return c.cd ? { L: c.lw * 10, C: c.lw * 8.75, W: c.lw * 2.5, type: "solid" } : { L: c.bl * 0.32, C: c.bl * 0.24, W: c.bl * 0.11, type: "solid" };
}

function arrowHead(c: Ctx, x: number, y: number, ux: number, uy: number, half: "both" | "left" | "right" = "both", color?: string, geom?: HeadGeom) {
  const G = geom ?? defaultHead(c);
  const L = G.L, Wd = G.W, notchAt = G.type === "angle" ? L : G.C;
  const bx = x - ux * L, by = y - uy * L;
  const px = -uy, py = ux;
  // "left"/"right" here are the legacy names: "right" = the barb at -p (visual left on screen)
  const lx = bx + px * Wd, ly = by + py * Wd, rx = bx - px * Wd, ry = by - py * Wd;
  const nx = x - ux * notchAt, ny = y - uy * notchAt;
  const ink = color ?? c.o.color;
  if (G.type === "angle") {
    const pts = half === "both" ? `${n2(lx)},${n2(ly)} ${n2(x)},${n2(y)} ${n2(rx)},${n2(ry)}` : half === "left" ? `${n2(lx)},${n2(ly)} ${n2(x)},${n2(y)}` : `${n2(rx)},${n2(ry)} ${n2(x)},${n2(y)}`;
    c.out.push(`<polyline points="${pts}" fill="none" stroke="${ink}"/>`);
  } else {
    let pts: string;
    if (half === "both") pts = `${n2(x)},${n2(y)} ${n2(lx)},${n2(ly)} ${n2(nx)},${n2(ny)} ${n2(rx)},${n2(ry)}`;
    else if (half === "left") pts = `${n2(x)},${n2(y)} ${n2(lx)},${n2(ly)} ${n2(nx)},${n2(ny)}`;
    else pts = `${n2(x)},${n2(y)} ${n2(rx)},${n2(ry)} ${n2(nx)},${n2(ny)}`;
    c.out.push(G.type === "hollow" ? `<polygon points="${pts}" fill="none" stroke="${ink}"/>` : `<polygon points="${pts}" fill="${ink}" stroke="none"/>`);
  }
  ext(c, lx, ly); ext(c, rx, ry);
}

function drawArrow(c: Ctx, ar: ChemDoc["arrows"][number]) {
  const s = c.bl;
  const x1 = ar.x1 * s, y1 = ar.y1 * s, x2 = ar.x2 * s, y2 = ar.y2 * s;
  const L = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / L, uy = (y2 - y1) / L;
  const px = -uy, py = ux;
  const col = ar.color;
  const cs = col ? ` stroke="${col}"` : "";
  const headL = c.cd ? c.lw * 8 : c.bl * 0.28;
  if (ar.kind === "equilibrium" && !ar.bend) {
    const o = c.cd ? Math.max(c.lw * 2.2, c.bl * 0.06) : c.bl * 0.07;
    const G = ar.head !== undefined ? geomOf(c, ar) : undefined;
    const hl = G ? G.L * 0.9 : headL;
    line(c, x1 - px * o, y1 - py * o, x2 - px * o - ux * hl * 0.3, y2 - py * o - uy * hl * 0.3, cs);
    arrowHead(c, x2 - px * o, y2 - py * o, ux, uy, "right", col, G);
    line(c, x2 + px * o, y2 + py * o, x1 + px * o + ux * hl * 0.3, y1 + py * o + uy * hl * 0.3, cs);
    arrowHead(c, x1 + px * o, y1 + py * o, -ux, -uy, "right", col, G);
    return;
  }
  if (ar.kind === "retro" && !ar.bend) {
    const o = c.bl * 0.065, hl = c.bl * 0.22;
    line(c, x1 + px * o, y1 + py * o, x2 + px * o - ux * hl * 0.8, y2 + py * o - uy * hl * 0.8, cs);
    line(c, x1 - px * o, y1 - py * o, x2 - px * o - ux * hl * 0.8, y2 - py * o - uy * hl * 0.8, cs);
    const tip = { x: x2, y: y2 };
    c.out.push(`<polyline points="${n2(tip.x - ux * hl + px * hl * 0.9)},${n2(tip.y - uy * hl + py * hl * 0.9)} ${n2(tip.x)},${n2(tip.y)} ${n2(tip.x - ux * hl - px * hl * 0.9)},${n2(tip.y - uy * hl - py * hl * 0.9)}" fill="none"${cs}/>`);
    ext(c, x1, y1); ext(c, x2 + px * hl, y2 + py * hl); ext(c, x2 - px * hl, y2 - py * hl);
    return;
  }
  // generic arrow: heads at either end, straight or arc
  const head = ar.head ?? (ar.kind === "resonance" || ar.kind === "forward" || ar.kind === "dashed" ? "full" : "none");
  const tail = ar.tail ?? (ar.kind === "resonance" ? "full" : "none");
  const G = geomOf(c, ar);
  const lineStyle = ar.line ?? (ar.kind === "dashed" ? "dashed" : undefined);
  let attr = cs;
  if (lineStyle === "dashed") attr += ` stroke-dasharray="${n2(c.lw * 5)} ${n2(c.lw * 4)}"`;
  if (lineStyle === "bold") attr += ` stroke-width="${n2(c.boldW)}"`;
  const halfOf = (h: string): "both" | "left" | "right" => h === "half-left" ? "right" : h === "half-right" ? "left" : "both";
  const back = (h: string) => h === "none" ? 0 : h === "full" ? (G.type === "angle" ? c.lw : G.C) : c.lw * 0.5;
  const bend = (ar.bend ?? 0) * s;
  if (Math.abs(bend) < 0.5) {
    const b0 = back(tail), b1 = back(head);
    line(c, x1 + ux * b0, y1 + uy * b0, x2 - ux * b1, y2 - uy * b1, attr);
    if (head !== "none") arrowHead(c, x2, y2, ux, uy, halfOf(head), col, G);
    if (tail !== "none") arrowHead(c, x1, y1, -ux, -uy, halfOf(tail), col, G);
    if (ar.nogo) nogo(c, (x1 + x2) / 2, (y1 + y2) / 2, ux, uy, ar.nogo === "hash" ? "hash" : "cross", col, G);
    return;
  }
  // arc through tail, mid (offset by `bend` to the -p side... see parser: + = along p) and head
  const mx = (x1 + x2) / 2 + px * bend, my = (y1 + y2) / 2 + py * bend;
  const half = L / 2;
  const R = (bend * bend + half * half) / (2 * Math.abs(bend));
  // centre lies on the perpendicular bisector, on the opposite side of the bulge at distance R - |bend| from the chord
  const sgn = Math.sign(bend);
  const ccx = (x1 + x2) / 2 - px * sgn * (R - Math.abs(bend)), ccy = (y1 + y2) / 2 - py * sgn * (R - Math.abs(bend));
  const a1 = Math.atan2(y1 - ccy, x1 - ccx), a2 = Math.atan2(y2 - ccy, x2 - ccx);
  const am = Math.atan2(my - ccy, mx - ccx);
  // direction of travel (+1 = increasing angle) such that the mid point is passed
  const norm = (v: number) => { while (v < 0) v += 2 * Math.PI; while (v >= 2 * Math.PI) v -= 2 * Math.PI; return v; };
  const dir = norm(am - a1) < norm(a2 - a1) ? 1 : -1;
  let sweep = dir > 0 ? norm(a2 - a1) : norm(a1 - a2);
  const b1 = back(head) / R, b0 = back(tail) / R;
  const s0 = a1 + dir * b0, s1 = a1 + dir * (sweep - b1);
  sweep = Math.max(0, sweep - b0 - b1);
  const P = (t: number) => ({ x: ccx + R * Math.cos(t), y: ccy + R * Math.sin(t) });
  const p0 = P(s0), p1 = P(s1);
  c.out.push(`<path d="M${n2(p0.x)} ${n2(p0.y)} A${n2(R)} ${n2(R)} 0 ${sweep > Math.PI ? 1 : 0} ${dir > 0 ? 1 : 0} ${n2(p1.x)} ${n2(p1.y)}" fill="none"${attr}/>`);
  for (let k = 0; k <= 8; k++) { const q = P(s0 + (dir * sweep * k) / 8); ext(c, q.x, q.y); }
  // arrowheads follow the tangent, rotated slightly into the curve like ChemDraw
  const tan = (t: number, d: number) => ({ x: -Math.sin(t) * d, y: Math.cos(t) * d });
  if (head !== "none") {
    const corr = (G.L * 0.5) / R;
    const t = tan(a2 - dir * corr, dir);
    arrowHead(c, x2, y2, t.x, t.y, halfOf(head), col, G);
  }
  if (tail !== "none") {
    const corr = (G.L * 0.5) / R;
    const t = tan(a1 + dir * corr, -dir);
    arrowHead(c, x1, y1, t.x, t.y, halfOf(tail), col, G);
  }
}

function geomOf(c: Ctx, ar: ChemDoc["arrows"][number]): HeadGeom {
  const d = defaultHead(c);
  const lw = c.lw;
  return {
    L: ar.headLen ? ar.headLen * lw : d.L,
    C: ar.headCenter ? ar.headCenter * lw : ar.headLen ? ar.headLen * lw * 0.875 : d.C,
    W: ar.headWidth ? ar.headWidth * lw : d.W,
    type: ar.headType ?? "solid",
  };
}

function nogo(c: Ctx, x: number, y: number, ux: number, uy: number, kind: "cross" | "hash", color: string | undefined, G: HeadGeom) {
  const px = -uy, py = ux, r = c.cd ? Math.max(G.W * 1.6, c.bl * 0.12) : c.bl * 0.18;
  const cs = color ? ` stroke="${color}"` : "";
  if (kind === "cross") {
    line(c, x + (ux + px) * r, y + (uy + py) * r, x - (ux + px) * r, y - (uy + py) * r, cs);
    line(c, x + (ux - px) * r, y + (uy - py) * r, x - (ux - px) * r, y - (uy - py) * r, cs);
  } else {
    for (const o of [-0.4, 0.4]) line(c, x + ux * r * o + (px + ux * 0.4) * r, y + uy * r * o + (py + uy * 0.4) * r, x + ux * r * o - (px + ux * 0.4) * r, y + uy * r * o - (py + uy * 0.4) * r, cs);
  }
}

const MASK_SEED = Math.random().toString(36).slice(2, 7);
let maskCount = 0;
/** ChemDraw coloured areas: each closed chain of bonds (a ring) filled behind the drawing. */
/** ChemDraw bond/atom highlights: round-capped bands along highlighted bonds and discs on highlighted bare atoms. */
function drawBondHighlights(c: Ctx, doc: ChemDoc) {
  const w = 0.5 * c.bl;
  const atoms = new Map(doc.atoms.map((a) => [a.id, a]));
  for (const b of doc.bonds) {
    if (!b.highlight) continue;
    const A = atoms.get(b.a), B = atoms.get(b.b);
    if (!A || !B) continue;
    c.bg.push({ z: 1e6, svg: `<line x1="${n2(A.x)}" y1="${n2(A.y)}" x2="${n2(B.x)}" y2="${n2(B.y)}" stroke="${b.highlight}" stroke-width="${n2(w)}" stroke-linecap="round"/>` });
  }
  for (const a of doc.atoms) if (a.highlight) c.bg.push({ z: 1e6, svg: `<circle cx="${n2(a.x)}" cy="${n2(a.y)}" r="${n2(w / 2)}" fill="${a.highlight}"/>` });
}

function drawAreas(c: Ctx, doc: ChemDoc) {
  if (!doc.areas?.length) return;
  const atoms = new Map(doc.atoms.map((a) => [a.id, a]));
  const bonds = new Map(doc.bonds.map((b) => [b.id, b]));
  for (const ar of doc.areas) {
    const bs = ar.bonds.map((id) => bonds.get(id)).filter((b): b is Bond => !!b);
    if (bs.length < 3 || bs.length !== ar.bonds.length) continue;
    // walk the bonds as a closed loop of atoms
    const nb = new Map<number, number[]>();
    for (const b of bs) { nb.set(b.a, [...(nb.get(b.a) ?? []), b.b]); nb.set(b.b, [...(nb.get(b.b) ?? []), b.a]); }
    if ([...nb.values()].some((v) => v.length !== 2)) continue;
    const start = bs[0].a, path = [start];
    let prev = -1, cur = start;
    for (let k = 0; k < bs.length; k++) {
      const nx = nb.get(cur)!.find((v) => v !== prev)!;
      if (nx === start) break;
      path.push(nx); prev = cur; cur = nx;
    }
    if (path.length !== bs.length) continue;
    const pts = path.map((id) => atoms.get(id)).filter((a): a is Atom => !!a);
    if (pts.length !== path.length) continue;
    const d = `M${pts.map((a) => `${n2(a.x)} ${n2(a.y)}`).join("L")}Z`;
    // like ChemDraw, the fill stops at atom labels (N of a lactam ring)
    const holes = pts.map((a) => c.boxes.get(a.id)).filter((b): b is LabelBox => !!b);
    if (!holes.length) { c.bg.push({ z: -1e9, svg: `<path d="${d}" fill="${ar.color}" stroke="none"/>` }); continue; }
    const id = `ce-area-${MASK_SEED}-${++maskCount}`;
    const xs = pts.map((a) => a.x), ys = pts.map((a) => a.y);
    const mx0 = Math.min(...xs) - 1, my0 = Math.min(...ys) - 1, mx1 = Math.max(...xs) + 1, my1 = Math.max(...ys) + 1;
    c.bg.push({ z: -1e9, svg: `<mask id="${id}" maskUnits="userSpaceOnUse" x="${n2(mx0)}" y="${n2(my0)}" width="${n2(mx1 - mx0)}" height="${n2(my1 - my0)}"><rect x="${n2(mx0)}" y="${n2(my0)}" width="${n2(mx1 - mx0)}" height="${n2(my1 - my0)}" fill="#fff"/>${holes.map((b) => { const m = c.margin * 0.6; return `<rect x="${n2(b.x0 + m)}" y="${n2(b.y0 + m)}" width="${n2(Math.max(0, b.x1 - b.x0 - 2 * m))}" height="${n2(Math.max(0, b.y1 - b.y0 - 2 * m))}" rx="${n2(c.margin)}" fill="#000"/>`; }).join("")}</mask><path d="${d}" fill="${ar.color}" stroke="none" mask="url(#${id})"/>` });
  }
}

/** Approximate advance width (px) of rich runs at font size fs. */
function runsWidth(runs: Run[], fs: number) {
  let w = 0;
  for (const r of runs) for (const ch of r.t) w += charW(ch) * fs * (r.sub || r.sup ? 0.7 : 1) * (r.b ? 1.06 : 1);
  return w;
}

function drawText(c: Ctx, t: ChemDoc["texts"][number]) {
  const s = c.bl;
  const fs = t.size ? t.size * c.pxPt : c.cd ? c.captionSize * c.pxPt : c.fs;
  const lh = fs * (t.lineHeight ?? 1.2);
  const font = t.font ? `${t.font}, ${c.o.fontFamily}` : c.cd ? c.captionFont : c.o.fontFamily;
  const fill = t.color ?? c.o.color;
  const anchor = t.align === "left" ? "start" : t.align === "right" ? "end" : "middle";
  // split into lines of runs
  const lines: Run[][] = [[]];
  if (t.rich) {
    for (const r of richRuns(t.text, !t.noAuto, !t.noAuto)) {
      const parts = r.t.split("\n");
      parts.forEach((p, i) => { if (i) lines.push([]); if (p) lines[lines.length - 1].push({ ...r, t: p }); });
    }
  } else {
    t.text.split("\n").forEach((ln, i) => { if (i) lines.push([]); for (const sg of splitDigits(ln, "free")) lines[lines.length - 1].push({ t: sg.t, sub: sg.sub }); });
  }
  const y0 = t.y * s - ((lines.length - 1) * lh) / 2 + 0.35 * fs;
  const style = `${t.bold ? ` font-weight="bold"` : ""}${t.italic ? ` font-style="italic"` : ""}`;
  // rotated text (ChemDraw RotationAngle): turn the whole block about the first baseline's anchor
  const rot = t.rotate ? ` transform="rotate(${n2(t.rotate)} ${n2(t.x * s)} ${n2(y0)})"` : "";
  if (rot) c.out.push(`<g${rot}>`);
  lines.forEach((runs, i) => {
    if (!runs.length) return;
    const w = runsWidth(runs, fs);
    const y = y0 + i * lh;
    let str = `<text x="${n2(t.x * s)}" y="${n2(y)}" font-size="${n2(fs)}" text-anchor="${anchor}" fill="${fill}" stroke="none" font-family="${esc(font)}"${style}>`;
    let dyState = 0;
    for (const r of runs) {
      const want = r.sub ? 0.28 * fs : r.sup ? -0.4 * fs : 0;
      const dy = want - dyState; dyState = want;
      const a: string[] = [];
      if (dy) a.push(`dy="${n2(dy)}"`);
      if (r.sub || r.sup) a.push(`font-size="${n2(fs * 0.7)}"`);
      if (r.b) a.push(`font-weight="bold"`);
      if (r.i) a.push(`font-style="italic"`);
      if (r.c) a.push(`fill="${esc(r.c)}"`);
      str += `<tspan${a.length ? " " + a.join(" ") : ""}>${esc(r.t)}</tspan>`;
    }
    c.out.push(str + "</text>");
    const xl = anchor === "start" ? t.x * s : anchor === "end" ? t.x * s - w : t.x * s - w / 2;
    if (!t.rotate) { ext(c, xl, y - fs); ext(c, xl + w, y + fs * 0.3); return; }
    // extent of the rotated line box
    const a = (t.rotate * Math.PI) / 180, cx = t.x * s, cy = y0;
    for (const [px, py] of [[xl, y - fs], [xl + w, y - fs], [xl, y + fs * 0.3], [xl + w, y + fs * 0.3]]) {
      const dx = px - cx, dy = py - cy;
      ext(c, cx + dx * Math.cos(a) - dy * Math.sin(a), cy + dx * Math.sin(a) + dy * Math.cos(a));
    }
  });
  if (rot) c.out.push(`</g>`);
}

function bracketPath(x: number, y1: number, y2: number, dir: number, kind: string, tick: number): string {
  // dir = +1: opening bracket "[" (ticks point right), -1: closing "]"
  const ym = (y1 + y2) / 2, t = tick * dir;
  if (kind === "square") return `M${n2(x + t)} ${n2(y1)}L${n2(x)} ${n2(y1)}L${n2(x)} ${n2(y2)}L${n2(x + t)} ${n2(y2)}`;
  if (kind === "curly") {
    const q = t * 0.5;
    return `M${n2(x + t)} ${n2(y1)}Q${n2(x)} ${n2(y1)} ${n2(x)} ${n2(y1 + Math.abs(t))}L${n2(x)} ${n2(ym - Math.abs(t))}Q${n2(x)} ${n2(ym)} ${n2(x - q)} ${n2(ym)}Q${n2(x)} ${n2(ym)} ${n2(x)} ${n2(ym + Math.abs(t))}L${n2(x)} ${n2(y2 - Math.abs(t))}Q${n2(x)} ${n2(y2)} ${n2(x + t)} ${n2(y2)}`;
  }
  return `M${n2(x + t)} ${n2(y1)}Q${n2(x - t * 0.9)} ${n2(ym)} ${n2(x + t)} ${n2(y2)}`;
}

function drawShape(c: Ctx, sh: Shape) {
  const s = c.bl;
  const x1 = sh.x1 * s, y1 = sh.y1 * s, x2 = sh.x2 * s, y2 = sh.y2 * s;
  const ink = sh.color ?? c.o.color;
  let attr = sh.color ? ` stroke="${sh.color}"` : "";
  if (sh.dashed) attr += ` stroke-dasharray="${n2(c.lw * 4)} ${n2(c.lw * 3)}"`;
  if (sh.bold) attr += ` stroke-width="${n2(c.boldW)}"`;
  const fill = sh.solid ? ` fill="${ink}"` : sh.filled ? ` fill="${ink}" fill-opacity="0.15"` : ` fill="none"`;
  ext(c, Math.min(x1, x2), Math.min(y1, y2)); ext(c, Math.max(x1, x2), Math.max(y1, y2));
  if (sh.kind === "line") { line(c, x1, y1, x2, y2, attr); return; }
  if (sh.kind === "rect") {
    const w = x2 - x1, h = y2 - y1, rx = sh.rounded ? n2(sh.corner ? Math.min(sh.corner * s, Math.min(w, h) / 2) : Math.min(Math.min(w, h) * 0.1, c.bl * 0.4)) : "0";
    if (sh.solid && !sh.shadow) {
      // a filled ChemDraw box sits behind the structures drawn on it
      c.bg.push({ z: sh.z ?? 0, svg: `<rect x="${n2(x1)}" y="${n2(y1)}" width="${n2(w)}" height="${n2(h)}" rx="${rx}" fill="${ink}" stroke="${ink}" stroke-width="${n2(c.lw)}"${sh.dashed ? attr : ""}/>` });
      return;
    }
    if (sh.shadow) { const o = c.lw * 3; c.out.push(`<rect x="${n2(x1 + o)}" y="${n2(y1 + o)}" width="${n2(w)}" height="${n2(h)}" rx="${rx}" fill="${ink}" stroke="none"/>`); ext(c, x2 + o, y2 + o); }
    c.out.push(`<rect x="${n2(x1)}" y="${n2(y1)}" width="${n2(w)}" height="${n2(h)}" rx="${rx}"${sh.shadow && !sh.filled ? ` fill="${c.o.background ?? "var(--background-primary, #fff)"}"` : fill}${attr}/>`);
    return;
  }
  if (sh.kind === "oval") {
    const el = `<ellipse cx="${n2((x1 + x2) / 2)}" cy="${n2((y1 + y2) / 2)}" rx="${n2(Math.abs(x2 - x1) / 2)}" ry="${n2(Math.abs(y2 - y1) / 2)}"${fill}${sh.solid ? ` stroke="none"` : attr}/>`;
    // solid fills are painted behind the drawing, in ChemDraw's order (a big filled oval under a catalytic cycle)
    if (sh.solid) c.bg.push({ z: sh.z ?? 0, svg: el }); else c.out.push(el);
    return;
  }
  if (sh.kind === "bracket") {
    const top = Math.min(y1, y2), bot = Math.max(y1, y2), h = bot - top;
    const tick = Math.min(Math.max(h * 0.08, c.lw * 4), c.bl * 0.3);
    const kind = sh.sub ?? "round";
    const xl = Math.min(x1, x2), xr = Math.max(x1, x2);
    let d: string;
    if (sh.pair !== false) d = bracketPath(xl, top, bot, 1, kind, tick) + bracketPath(xr, top, bot, -1, kind, tick);
    // a single bracket is stored from one end to the other; its lips point to the right of
    // that direction on the page: drawn upwards it is an opening "(", downwards a closing ")"
    else d = bracketPath((x1 + x2) / 2, top, bot, y2 <= y1 ? 1 : -1, kind, tick);
    c.out.push(`<path d="${d}" fill="none"${attr}/>`);
    return;
  }
  if (sh.kind === "symbol") {
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
    const r = Math.max(Math.min(Math.abs(x2 - x1), Math.abs(y2 - y1)) / 2, c.fs * 0.3);
    const cs = sh.color ? ` stroke="${sh.color}"` : "";
    const sym = sh.sub ?? "";
    if (/circle/.test(sym)) c.out.push(`<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(r)}" fill="none"${cs}/>`);
    const k = /circle/.test(sym) ? r * 0.6 : r * 0.8;
    if (/plus|minus/.test(sym)) line(c, cx - k, cy, cx + k, cy, cs);
    if (/plus/.test(sym)) line(c, cx, cy - k, cx, cy + k, cs);
    if (/radical|lonepair/.test(sym)) {
      const dr = c.lw * 1.1;
      const dots = sym === "lonepair" ? [cx - dr * 1.8, cx + dr * 1.8] : [cx];
      for (const dx of dots) c.out.push(`<circle cx="${n2(dx)}" cy="${n2(cy)}" r="${n2(dr)}" fill="${ink}" stroke="none"/>`);
    }
    if (sym === "dagger" || sym === "ddagger") c.out.push(`<text x="${n2(cx)}" y="${n2(cy + c.fs * 0.35)}" font-size="${n2(c.fs)}" text-anchor="middle" fill="${ink}" stroke="none">${sym === "dagger" ? "†" : "‡"}</text>`);
  }
}

export interface RenderResult {
  body: string; // inner SVG markup in px coordinates (model * bondLength)
  minX: number; minY: number; maxX: number; maxY: number;
  lineWidth: number; fontSize: number;
}

export function renderBody(doc: ChemDoc, opts: RenderOptions = {}): RenderResult {
  const o = { ...DEF, ...opts } as typeof DEF;
  const bl = o.bondLength;
  // work on px-scaled copies of atoms
  let scaled: ChemDoc = { ...doc, atoms: doc.atoms.map((a) => ({ ...a, x: a.x * bl, y: a.y * bl })) };
  // fold terminal D/T atoms into their heavy neighbour's label (shown as CD3, ND2 …)
  const iso = new Map<number, { D: number; T: number }>();
  {
    const byId = new Map(scaled.atoms.map((a) => [a.id, a]));
    const drop = new Set<number>();
    for (const h of scaled.atoms) {
      if (h.el !== "H" || (h.isotope !== 2 && h.isotope !== 3) || h.charge || h.label) continue;
      const bs = scaled.bonds.filter((b) => b.a === h.id || b.b === h.id);
      if (bs.length !== 1 || bs[0].order !== 1 || bs[0].stereo) continue;
      const nb = byId.get(bs[0].a === h.id ? bs[0].b : bs[0].a);
      if (!nb || nb.el === "H" || nb.label) continue;
      drop.add(h.id);
      const e = iso.get(nb.id) ?? { D: 0, T: 0 };
      if (h.isotope === 2) e.D++; else e.T++;
      iso.set(nb.id, e);
    }
    if (drop.size) scaled = { ...scaled, atoms: scaled.atoms.filter((a) => !drop.has(a.id)), bonds: scaled.bonds.filter((b) => !drop.has(b.a) && !drop.has(b.b)) };
  }
  const g = buildGraph(scaled);
  const ri = findRings(scaled, g);
  dblIds = new Set(scaled.bonds.filter((b) => b.order === 2).map((b) => b.id));
  const st = doc.style;
  const pxPt = bl / (st?.bondLength || 14.4);
  const withFont = (f: string | undefined) => (f ? `${f}, ${o.fontFamily}` : o.fontFamily);
  const c: Ctx = st ? {
    // ChemDraw document: its own settings (points), scaled so one bond = bl px
    o, bl, lw: Math.max(st.lineWidth * pxPt, 0.5), fs: st.labelSize * pxPt, sp: (st.bondSpacing / 100) * bl, margin: st.marginWidth * pxPt,
    pxPt, wedgeW: st.boldWidth * pxPt * 1.25, boldW: st.boldWidth * pxPt, hashStep: Math.max(st.hashSpacing * pxPt, 1.2),
    cd: true, labelFont: withFont(st.labelFont), captionFont: withFont(st.captionFont), captionSize: st.captionSize,
    g, ri, iso, boxes: new Map(), out: [], bg: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
  } : (() => {
    // default journal style (ACS 1996 unless the plugin setting picks another), as ratios of the bond length
    const j = journalStyle(), r = (v: number) => (v / j.bondLength) * bl;
    return {
    o, bl, lw: r(j.lineWidth) * 1.25, fs: r(j.labelSize), sp: (j.bondSpacing / 100) * bl, margin: r(j.marginWidth),
    pxPt, wedgeW: r(j.boldWidth) * 1.15, boldW: r(j.boldWidth), hashStep: r(j.hashSpacing) * 0.62,
    cd: false, labelFont: o.fontFamily, captionFont: o.fontFamily, captionSize: 10,
    g, ri, iso, boxes: new Map(), out: [], bg: [], minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
    };
  })();
  const labels: string[] = [];
  const saveOut = c.out;
  c.out = labels;
  for (const a of scaled.atoms) drawLabel(c, a);
  c.out = saveOut;
  const bondsOut: string[] = [];
  c.out = bondsOut;
  for (const b of scaled.bonds) drawBond(c, b);
  drawAreas(c, scaled);
  drawBondHighlights(c, scaled);
  for (const sh of doc.shapes ?? []) drawShape(c, sh);
  for (const im of doc.images ?? []) {
    const s = c.bl, x = Math.min(im.x1, im.x2) * s, y = Math.min(im.y1, im.y2) * s, w = Math.abs(im.x2 - im.x1) * s, h = Math.abs(im.y2 - im.y1) * s;
    c.bg.push({ z: im.z ?? 0, svg: `<image x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" preserveAspectRatio="none" href="${im.href}"/>` });
    ext(c, x, y); ext(c, x + w, y + h);
  }
  for (const a of scaled.atoms) drawCarbonCharge(c, a);
  for (const ar of doc.arrows) drawArrow(c, ar);
  for (const p of doc.pluses) {
    const h = bl * 0.2;
    line(c, p.x * bl - h, p.y * bl, p.x * bl + h, p.y * bl);
    line(c, p.x * bl, p.y * bl - h, p.x * bl, p.y * bl + h);
  }
  for (const t of doc.texts) drawText(c, t);
  // ChemDraw objects kept from an opened CDXML file that the reader does not turn into anything (curves, other graphics)
  const src = doc.cdxmlSource;
  const raw = src ? src.objects.filter((ob) => ob.kind === "raw").map((ob) => ob.xml) : [];
  if (src && raw.length) {
    const colours = /<colortable\b[\s\S]*?<\/colortable>/.exec(src.head)?.[0];
    const k = renderKept({ bl: src.bl, head: colours ? [colours] : [], objects: raw }, bl, c.lw, o.color);
    c.bg.push(...k.parts); // behind the structures, in ChemDraw's order among the filled shapes
    if (k.minX !== Infinity) { ext(c, k.minX, k.minY); ext(c, k.maxX, k.maxY); }
  }
  if (o.showValenceErrors) {
    for (const a of scaled.atoms) if (isOverValent(g, a)) {
      c.out.push(`<circle cx="${n2(a.x)}" cy="${n2(a.y)}" r="${n2(c.fs * 0.75)}" fill="none" stroke="#e5484d" stroke-width="${n2(c.lw)}" stroke-dasharray="2 2"/>`);
    }
  }
  for (const a of scaled.atoms) ext(c, a.x, a.y);
  const bgOut = c.bg.sort((p, q) => p.z - q.z).map((e) => e.svg).join("");
  const body = (bgOut ? `<g class="ce-bg">${bgOut}</g>` : "") +
    `<g stroke="${o.color}" stroke-width="${n2(c.lw)}" stroke-linecap="round" stroke-linejoin="round" fill="none">${bondsOut.join("")}</g>` +
    `<g font-family="${esc(o.fontFamily)}" stroke="none">${labels.join("")}</g>`;
  if (c.minX === Infinity) { c.minX = c.minY = 0; c.maxX = c.maxY = 0; }
  return { body, minX: c.minX, minY: c.minY, maxX: c.maxX, maxY: c.maxY, lineWidth: c.lw, fontSize: c.fs };
}

/** Standalone SVG document. */
export function renderSVG(doc: ChemDoc, opts: RenderOptions = {}): string {
  const o = { ...DEF, ...opts };
  const r = renderBody(doc, o);
  const pad = o.padding;
  const x = r.minX - pad, y = r.minY - pad;
  const w = Math.max(r.maxX - r.minX + 2 * pad, 10), h = Math.max(r.maxY - r.minY + 2 * pad, 10);
  let sc = o.scale ?? 1;
  if (o.maxWidth && w * sc > o.maxWidth) sc = o.maxWidth / w;
  if (o.maxHeight && h * sc > o.maxHeight) sc = Math.min(sc, o.maxHeight / h);
  const bg = o.background ? `<rect x="${n2(x)}" y="${n2(y)}" width="${n2(w)}" height="${n2(h)}" fill="${o.background}"/>` : "";
  const meta = opts.metadata ? `<metadata>${opts.metadata}</metadata>` : "";
  const cls = opts.className ? ` class="${opts.className}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg"${cls} width="${n2(w * sc)}" height="${n2(h * sc)}" viewBox="${n2(x)} ${n2(y)} ${n2(w)} ${n2(h)}">${meta}${bg}${r.body}</svg>`;
}
