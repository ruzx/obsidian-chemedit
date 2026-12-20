// Synthesis-plan geometry and exports (ChemDraw CDXML, standalone SVG).
// Pure functions — the UI and the exports share `edgeGeometry` / `edgeParts`, so a file looks like the map.

import { ChemDoc, emptyDoc, docBBox, stripCarbonHydrogens } from "./model";
import { parseAny, serialize } from "./index";
import { renderSVG } from "../render/svg";
import { richRuns, runsToSvg, FormulaMode } from "./richtext";
import type { EdgeKind, PlanStatus } from "./plan";
import { STATUS_LABEL } from "./plan";

export interface Box { x: number; y: number; w: number; h: number }
export interface ExportNode extends Box {
  id: string; kind: "link" | "smiles" | "text" | "group" | "embed";
  /** embedded structure file (kind "embed") */
  doc?: ChemDoc;
  /** embedded image as a data: URL (kind "embed") */
  image?: string;
  smiles?: string; code?: string; title?: string; caption?: string;
  /** raw status text shown on cards (ELN wording) */
  status?: string;
  /** normalised status used for colour */
  st?: PlanStatus;
  prio?: string; prioRank?: number; note?: string; count?: number;
  yieldPct?: number | null;
}
export interface ExportEdge { from: string; to: string; label?: string; dashed?: boolean; back?: boolean; kind?: EdgeKind; yield?: string; reagents?: string[]; via?: Pt[] }
export interface ExportGroup extends Box { id: string; title: string; color: string; collapsed?: boolean; count?: number }
export interface ExportColumn { label: string; x: number; y: number; w: number; h: number }
export type EdgeStyle = "curved" | "elbow" | "straight";
export type FlowDir = "LR" | "TB";
export interface PlanView { style?: EdgeStyle; dir?: FlowDir }

// ------------------------------------------------------------------ palette

export const STATUS_HEX: Record<PlanStatus, string> = { idea: "#9c36b5", planned: "#1c7ed6", running: "#e8590c", done: "#2f9e44", failed: "#e03131", onhold: "#868e96" };
export const GROUP_COLORS: Record<string, string> = {
  blue: "#1c7ed6", purple: "#7048e8", teal: "#0c8599", cyan: "#1098ad", orange: "#e8590c", pink: "#c2255c", green: "#2f9e44",
  indigo: "#4263eb", yellow: "#e67700", red: "#e03131", gray: "#868e96", grey: "#868e96",
};
const GROUP_CYCLE = ["blue", "purple", "teal", "orange", "pink", "green", "indigo", "yellow"];
/** Group colour as a palette name (for CSS) or #hex. */
export function groupColor(color: string | undefined, order: number): string {
  const c = (color ?? "").trim().toLowerCase();
  if (GROUP_COLORS[c]) return c;
  if (/^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(c)) return c.length === 4 ? "#" + [...c.slice(1)].map((x) => x + x).join("") : c;
  return GROUP_CYCLE[order % GROUP_CYCLE.length];
}
export const colorHex = (c: string) => GROUP_COLORS[c] ?? (c.startsWith("#") ? c : "#1c7ed6");
export const PRIO_HEX = ["#e03131", "#e8590c", "#e67700", "#1c7ed6", "#868e96"];

// ------------------------------------------------------------------ edge geometry

export interface Pt { x: number; y: number }
export interface EdgeGeo {
  d: string; pts: Pt[]; type: "bezier" | "poly";
  p1: Pt; p2: Pt; mx: number; my: number;
  /** label anchor */ lx: number; ly: number; anchor: "middle" | "start";
  /** yield badge centre */ yx: number; yy: number;
  /** reagent structure box (centre-x, bottom-y for horizontal; right-x, centre-y for vertical) */ rx: number; ry: number;
  vertical: boolean; loop: boolean;
  /** label / badge / reagents sit beside the line (it runs vertically there) */ side: boolean;
}

const sub = (a: Pt, b: Pt) => ({ x: a.x - b.x, y: a.y - b.y });
const len = (a: Pt) => Math.hypot(a.x, a.y) || 1;
const unit = (a: Pt) => { const l = len(a); return { x: a.x / l, y: a.y / l }; };
const f1 = (n: number) => Math.round(n * 10) / 10;

function pathD(pts: Pt[], type: "bezier" | "poly", r = 10): string {
  if (type === "bezier") {
    // one or more chained cubic segments: p0 c c p1 c c p2 …
    let d = `M${f1(pts[0].x)},${f1(pts[0].y)}`;
    for (let i = 1; i + 2 < pts.length; i += 3) d += ` C${f1(pts[i].x)},${f1(pts[i].y)} ${f1(pts[i + 1].x)},${f1(pts[i + 1].y)} ${f1(pts[i + 2].x)},${f1(pts[i + 2].y)}`;
    return d;
  }
  let d = `M${f1(pts[0].x)},${f1(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1], q = pts[i], n = pts[i + 1];
    const a = len(sub(q, p)), b = len(sub(n, q));
    const rr = Math.min(r, a / 2, b / 2);
    if (rr < 0.5) { d += ` L${f1(q.x)},${f1(q.y)}`; continue; }
    const u1 = unit(sub(q, p)), u2 = unit(sub(n, q));
    d += ` L${f1(q.x - u1.x * rr)},${f1(q.y - u1.y * rr)} Q${f1(q.x)},${f1(q.y)} ${f1(q.x + u2.x * rr)},${f1(q.y + u2.y * rr)}`;
  }
  const z = pts[pts.length - 1];
  return d + ` L${f1(z.x)},${f1(z.y)}`;
}

function pointAt(pts: Pt[], type: "bezier" | "poly", t: number): Pt {
  if (type === "bezier") {
    const nseg = Math.max(1, Math.floor((pts.length - 1) / 3));
    const si = Math.min(nseg - 1, Math.floor(t * nseg));
    t = t * nseg - si;
    const [a, b, c, d] = pts.slice(si * 3, si * 3 + 4), u = 1 - t;
    return { x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * d.x, y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * d.y };
  }
  const segs = pts.slice(1).map((p, i) => len(sub(p, pts[i])));
  let want = segs.reduce((s, x) => s + x, 0) * t;
  for (let i = 0; i < segs.length; i++) {
    if (want <= segs[i] || i === segs.length - 1) { const k = Math.min(1, want / segs[i]); return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * k, y: pts[i].y + (pts[i + 1].y - pts[i].y) * k }; }
    want -= segs[i];
  }
  return pts[pts.length - 1];
}

function finishGeo(pts: Pt[], type: "bezier" | "poly", vertical: boolean, loop: boolean, lab?: Pt): EdgeGeo {
  const p1 = pts[0], p2 = pts[pts.length - 1];
  const m = lab ?? pointAt(pts, type, 0.5);
  const g: EdgeGeo = { d: pathD(pts, type), pts, type, p1, p2, mx: m.x, my: m.y, lx: m.x, ly: m.y - 7, anchor: "middle", yx: m.x, yy: m.y + 14, rx: m.x, ry: m.y - 20, vertical, loop, side: false };
  // labels go beside the line where it runs vertically at the label point, above it where it runs horizontally
  const a = lab ? m : pointAt(pts, type, 0.44), b = lab ? m : pointAt(pts, type, 0.56);
  const steep = lab ? vertical : Math.abs(b.y - a.y) > Math.abs(b.x - a.x) * 1.3;
  if (steep) { g.lx = m.x + 9; g.ly = m.y + 4; g.anchor = "start"; g.yx = m.x - 26; g.yy = m.y; g.rx = m.x - 10; g.ry = m.y; g.side = true; }
  return g;
}

/** Arrow path between two boxes. LR: side→side unless stacked; TB: bottom→top unless side by side. Back edges loop around. */
export function edgeGeometry(A: Box, B: Box, back = false, style: EdgeStyle = "curved", dir: FlowDir = "LR"): EdgeGeo {
  const ca = { x: A.x + A.w / 2, y: A.y + A.h / 2 }, cb = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
  const fin = finishGeo;
  if (back) {
    if (dir === "TB") {
      const xr = Math.max(A.x + A.w, B.x + B.w) + 28;
      const a = { x: A.x + A.w, y: ca.y }, b = { x: B.x + B.w + 3, y: cb.y };
      const g = fin([a, { x: xr + 20, y: a.y }, { x: xr + 20, y: b.y }, b], "bezier", true, true);
      g.lx = xr + 14; g.ly = (a.y + b.y) / 2; g.anchor = "start"; g.side = true;
      return g;
    }
    const yb = Math.max(A.y + A.h, B.y + B.h) + 28;
    const a = { x: ca.x, y: A.y + A.h }, b = { x: cb.x, y: B.y + B.h + 3 };
    const g = fin([a, { x: a.x, y: yb + 20 }, { x: b.x, y: yb + 20 }, b], "bezier", false, true);
    g.ly = yb + 26; g.yy = yb + 40;
    return g;
  }
  const dx = cb.x - ca.x, dy = cb.y - ca.y;
  const horizontal = dir === "LR" ? (Math.abs(dx) >= Math.abs(dy) * 0.8 || Math.abs(dx) > A.w) : !(Math.abs(dy) >= Math.abs(dx) * 0.8 || Math.abs(dy) > A.h);
  let p1: Pt, p2: Pt;
  if (horizontal) {
    const sg = Math.sign(dx) || 1;
    p1 = { x: sg > 0 ? A.x + A.w : A.x, y: ca.y }; p2 = { x: sg > 0 ? B.x - 3 : B.x + B.w + 3, y: cb.y };
    if (style === "straight") return fin([p1, p2], "poly", false, false);
    if (style === "elbow") {
      if (Math.abs(p1.y - p2.y) < 2) return fin([p1, p2], "poly", false, false);
      const bx = p1.x + sg * Math.min(26, Math.abs(p2.x - p1.x) / 2);
      return fin([p1, { x: bx, y: p1.y }, { x: bx, y: p2.y }, p2], "poly", false, false, { x: (bx + p2.x) / 2, y: p2.y });
    }
    const k = Math.max(30, Math.abs(p2.x - p1.x) * 0.5);
    return fin([p1, { x: p1.x + sg * k, y: p1.y }, { x: p2.x - sg * k, y: p2.y }, p2], "bezier", false, false);
  }
  const sg = Math.sign(dy) || 1;
  p1 = { x: ca.x, y: sg > 0 ? A.y + A.h : A.y }; p2 = { x: cb.x, y: sg > 0 ? B.y - 3 : B.y + B.h + 3 };
  if (style === "straight") return fin([p1, p2], "poly", true, false);
  if (style === "elbow") {
    if (Math.abs(p1.x - p2.x) < 2) return fin([p1, p2], "poly", true, false);
    const by = p1.y + sg * Math.min(24, Math.abs(p2.y - p1.y) / 2);
    return fin([p1, { x: p1.x, y: by }, { x: p2.x, y: by }, p2], "poly", true, false, { x: p2.x, y: (by + p2.y) / 2 });
  }
  const k = Math.max(24, Math.abs(p2.y - p1.y) * 0.45);
  return fin([p1, { x: p1.x, y: p1.y + sg * k }, { x: p2.x, y: p2.y - sg * k }, p2], "bezier", true, false);
}

/**
 * Arrow through bend points (long arrows routed around the columns they cross). The label sits on the first
 * stretch, in the gap right after the source, which the layout keeps wide enough for it.
 */
export function edgeGeometryVia(A: Box, B: Box, via: Pt[], style: EdgeStyle = "curved", dir: FlowDir = "LR"): EdgeGeo {
  if (!via.length) return edgeGeometry(A, B, false, style, dir);
  const H = dir === "LR";
  const p1 = H ? { x: A.x + A.w, y: A.y + A.h / 2 } : { x: A.x + A.w / 2, y: A.y + A.h };
  const p2 = H ? { x: B.x - 3, y: B.y + B.h / 2 } : { x: B.x + B.w / 2, y: B.y - 3 };
  const all = [p1, ...via, p2];
  const lab = { x: (all[0].x + all[1].x) / 2, y: (all[0].y + all[1].y) / 2 };
  if (style === "straight") return finishGeo(all, "poly", !H, false, lab);
  if (style === "elbow") {
    const pts: Pt[] = [all[0]];
    for (let i = 0; i + 1 < all.length; i++) {
      const a = all[i], b = all[i + 1];
      if (H ? Math.abs(a.y - b.y) < 1 : Math.abs(a.x - b.x) < 1) { pts.push(b); continue; }
      const m = H ? (i === 0 ? a.x + Math.min(26, (b.x - a.x) / 2) : (a.x + b.x) / 2) : (i === 0 ? a.y + Math.min(24, (b.y - a.y) / 2) : (a.y + b.y) / 2);
      pts.push(H ? { x: m, y: a.y } : { x: a.x, y: m }, H ? { x: m, y: b.y } : { x: b.x, y: m }, b);
    }
    const l0 = H ? { x: (pts[2].x + pts[3].x) / 2, y: pts[2].y } : { x: pts[2].x, y: (pts[2].y + pts[3].y) / 2 };
    return finishGeo(pts, "poly", !H, false, pts.length > 3 ? l0 : lab);
  }
  const pts: Pt[] = [all[0]];
  for (let i = 0; i + 1 < all.length; i++) {
    const a = all[i], b = all[i + 1], k = (H ? b.x - a.x : b.y - a.y) * 0.5;
    pts.push(H ? { x: a.x + k, y: a.y } : { x: a.x, y: a.y + k }, H ? { x: b.x - k, y: b.y } : { x: b.x, y: b.y - k }, b);
  }
  return finishGeo(pts, "bezier", !H, false, pointAt(pts.slice(0, 4), "bezier", 0.5));
}

export type PartRole = "line" | "dashed" | "back" | "failed" | "cross" | "half" | "retro" | "retro-head";
export interface EdgePart { d: string; role: PartRole; marker?: "ah" | "ahb" | "ahf" | "half" }

/** Primitive strokes for an arrow of a given kind (shared by the map and the SVG export). */
export function edgeParts(kind: EdgeKind | undefined, g: EdgeGeo): EdgePart[] {
  const k = kind ?? "normal";
  if (g.loop && (k === "normal" || k === "dashed")) return [{ d: g.d, role: "back", marker: "ahb" }];
  const p2 = g.p2, prev = g.pts[g.pts.length - 2];
  const dirEnd = unit(sub(p2, prev));
  // offset direction: perpendicular to the flow at the ends (vertical lines shift sideways, horizontal ones up/down)
  const chord = unit(sub(g.p2, g.p1));
  const flow = g.type === "bezier" || g.pts.length > 2 ? (g.vertical ? { x: 0, y: Math.sign(chord.y) || 1 } : { x: Math.sign(chord.x) || 1, y: 0 }) : chord;
  const nrm = { x: flow.y, y: -flow.x };
  const shift = (o: number) => g.pts.map((p) => ({ x: p.x + nrm.x * o, y: p.y + nrm.y * o }));
  switch (k) {
    case "dashed": return [{ d: g.d, role: "dashed", marker: "ah" }];
    case "failed": {
      const c = pointAt(g.pts, g.type, 0.62), s = 5;
      return [{ d: g.d, role: "failed", marker: "ahf" }, { d: `M${f1(c.x - s)},${f1(c.y - s)} L${f1(c.x + s)},${f1(c.y + s)} M${f1(c.x + s)},${f1(c.y - s)} L${f1(c.x - s)},${f1(c.y + s)}`, role: "cross" }];
    }
    case "equil": {
      const a = shift(2.6), b = shift(-2.6).reverse();
      return [{ d: pathD(a, g.type), role: "half", marker: "half" }, { d: pathD(b, g.type), role: "half", marker: "half" }];
    }
    case "retro": {
      const cut = (pts: Pt[]) => { const q = pts.map((p) => ({ ...p })); const z = q[q.length - 1]; z.x -= dirEnd.x * 7; z.y -= dirEnd.y * 7; if (g.type === "bezier") { q[q.length - 2].x -= dirEnd.x * 7; q[q.length - 2].y -= dirEnd.y * 7; } return q; };
      const h = 9, w = 7;
      const head = `M${f1(p2.x - dirEnd.x * h + nrm.x * w)},${f1(p2.y - dirEnd.y * h + nrm.y * w)} L${f1(p2.x)},${f1(p2.y)} L${f1(p2.x - dirEnd.x * h - nrm.x * w)},${f1(p2.y - dirEnd.y * h - nrm.y * w)}`;
      return [{ d: pathD(cut(shift(2.4)), g.type), role: "retro" }, { d: pathD(cut(shift(-2.4)), g.type), role: "retro" }, { d: head, role: "retro-head" }];
    }
    default: return [{ d: g.d, role: "line", marker: "ah" }];
  }
}

export const EDGE_KIND_LABEL: Record<EdgeKind, string> = { normal: "Step", dashed: "Planned step", failed: "Tried, failed", equil: "Equilibrium", retro: "Retrosynthetic" };

// ------------------------------------------------------------------ CDXML

const molOf = (smi?: string): ChemDoc | null => {
  if (!smi) return null;
  try { const d = stripCarbonHydrogens(parseAny(smi)); return d.atoms.length ? d : null; } catch { return null; }
};

/** Copy `src` into `dst`, translated by (dx, dy). */
export function mergeDoc(dst: ChemDoc, src: ChemDoc, dx: number, dy: number) {
  const map = new Map<number, number>();
  for (const a of src.atoms) { const id = dst.nextId++; map.set(a.id, id); dst.atoms.push({ ...a, id, x: a.x + dx, y: a.y + dy }); }
  for (const b of src.bonds) dst.bonds.push({ ...b, id: dst.nextId++, a: map.get(b.a)!, b: map.get(b.b)! });
  for (const r of src.arrows) dst.arrows.push({ ...r, id: dst.nextId++, x1: r.x1 + dx, y1: r.y1 + dy, x2: r.x2 + dx, y2: r.y2 + dy });
  for (const p of src.pluses) dst.pluses.push({ ...p, id: dst.nextId++, x: p.x + dx, y: p.y + dy });
  for (const t of src.texts) dst.texts.push({ ...t, id: dst.nextId++, x: t.x + dx, y: t.y + dy });
}

/** Structure area inside a node (px). */
const structBox = (n: ExportNode): Box => n.kind === "smiles"
  ? { x: n.x + 6, y: n.y + 4, w: n.w - 12, h: n.h - (n.caption ? 30 : 8) }
  : { x: n.x + 6, y: n.y + 24, w: n.w - 12, h: n.h - 48 };

export const reagentBox = (g: EdgeGeo, i: number, n: number): Box => {
  const w = 64, h = 40, gap = 4;
  if (g.side) return { x: g.rx - w, y: g.ry - (n * h + (n - 1) * gap) / 2 + i * (h + gap), w, h };
  const tot = n * w + (n - 1) * gap;
  return { x: g.rx - tot / 2 + i * (w + gap), y: g.ry - h, w, h };
};

export interface PlanExtras extends PlanView { title?: string; groups?: ExportGroup[]; columns?: ExportColumn[]; legend?: boolean; formula?: FormulaMode }

/** One ChemDoc with every structure, label and arrow of the plan (bond length = 1). */
export function planToDoc(nodes: ExportNode[], edges: ExportEdge[], x: PlanExtras = {}): ChemDoc {
  const mols = new Map<string, ChemDoc>();
  for (const n of nodes) { const m = n.kind === "smiles" || n.kind === "link" ? molOf(n.smiles) : null; if (m) mols.set(n.id, m); }
  // px per bond: largest value at which every structure still fits its box (clamped to a readable range)
  let u = 30;
  for (const n of nodes) {
    const m = mols.get(n.id); if (!m) continue;
    const bb = docBBox(m), sb = structBox(n);
    u = Math.min(u, (sb.w - 8) / Math.max(1, bb.maxX - bb.minX), (sb.h - 8) / Math.max(1, bb.maxY - bb.minY));
  }
  u = Math.max(14, u);
  const doc = emptyDoc();
  const T = (text: string, tx: number, ty: number, o: { bold?: boolean; size?: number; rich?: boolean } = {}) => { if (text) doc.texts.push({ id: doc.nextId++, x: tx / u, y: ty / u, text, rich: true, ...o }); };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const gr of x.groups ?? []) {
    (doc.frames ??= []).push({ x1: gr.x / u, y1: gr.y / u, x2: (gr.x + gr.w) / u, y2: (gr.y + gr.h) / u, color: colorHex(gr.color), title: gr.title });
    T(gr.title.replace(/<[^>]+>/g, ""), gr.x + 12 + gr.title.length * 3.2, gr.y + 15, { bold: true, rich: false });
  }
  for (const c of x.columns ?? []) if (c.label) T(c.label, c.x + c.w / 2, c.y + 12, { bold: true });
  for (const n of nodes) {
    const cx = n.x + n.w / 2;
    const m = mols.get(n.id);
    if (m) { const bb = docBBox(m), sb = structBox(n); mergeDoc(doc, m, (sb.x + sb.w / 2) / u - (bb.minX + bb.maxX) / 2, (sb.y + sb.h / 2) / u - (bb.minY + bb.maxY) / 2); }
    const tag = [n.st && n.kind !== "link" ? STATUS_LABEL[n.st] : "", n.prio ? `prio ${n.prio}` : ""].filter(Boolean).join(" · ");
    if (n.kind === "embed") {
      if (n.doc) {
        const d = JSON.parse(JSON.stringify(n.doc)) as ChemDoc, bb = docBBox(d);
        const k = Math.min(1, ((n.w - 12) / u) / Math.max(0.5, bb.maxX - bb.minX), ((n.h - (n.caption ? 26 : 10)) / u) / Math.max(0.5, bb.maxY - bb.minY));
        if (k < 1) { for (const a of d.atoms) { a.x *= k; a.y *= k; } for (const r of d.arrows) { r.x1 *= k; r.y1 *= k; r.x2 *= k; r.y2 *= k; } for (const t of d.texts) { t.x *= k; t.y *= k; } for (const p of d.pluses) { p.x *= k; p.y *= k; } }
        const b2 = docBBox(d);
        mergeDoc(doc, d, cx / u - (b2.minX + b2.maxX) / 2, (n.y + (n.h - (n.caption ? 18 : 0)) / 2) / u - (b2.minY + b2.maxY) / 2);
      } else T(`[image: ${n.title ?? ""}]`, cx, n.y + n.h / 2);
      if (n.caption) T(n.caption, cx, n.y + n.h - 8);
    } else if (n.kind === "text") T(n.title ?? "", cx, n.y + n.h / 2);
    else if (n.kind === "group") { T(n.title ?? "", cx, n.y + n.h / 2 - 6, { bold: true }); T(`${n.count ?? 0} nodes`, cx, n.y + n.h / 2 + 10); }
    else if (n.kind === "smiles") T(n.caption ?? "", cx, n.y + n.h - 12);
    else {
      T(n.code ?? "", cx, n.y + 12, { bold: true });
      const foot = [n.title, typeof n.yieldPct === "number" && isFinite(n.yieldPct) ? `${Math.round(n.yieldPct)}%` : ""].filter(Boolean).join(" · ");
      T(foot || (n.status ?? ""), cx, n.y + n.h - 10);
      if (!m && n.status && foot) T(n.status, cx, n.y + n.h / 2);
    }
    if (tag) T(tag, cx, n.y - 6, { size: 8 });
  }
  for (const e of edges) {
    const A = byId.get(e.from), B = byId.get(e.to); if (!A || !B) continue;
    const g = edgeGeometry(A, B, e.back, "straight", x.dir);
    const k = e.kind ?? (e.dashed ? "dashed" : "normal");
    doc.arrows.push({ id: doc.nextId++, x1: g.p1.x / u, y1: g.p1.y / u, x2: g.p2.x / u, y2: g.p2.y / u, kind: k === "dashed" ? "dashed" : k === "equil" ? "equilibrium" : k === "retro" ? "retro" : "forward", ...(k === "failed" ? { nogo: true } : {}) });
    const lab = [e.label, e.yield ? `(${e.yield})` : ""].filter(Boolean).join(" ");
    if (lab) T(lab, g.side ? g.lx + lab.length * 2.8 : g.lx, g.side ? g.ly : g.ly - 4);
    (e.reagents ?? []).forEach((s, i, all) => {
      const m = molOf(s); if (!m) return;
      const bb = docBBox(m), rb = reagentBox(g, i, all.length);
      const k2 = Math.min(1, (rb.w / u) / Math.max(1, bb.maxX - bb.minX + 1), (rb.h / u) / Math.max(1, bb.maxY - bb.minY + 1));
      if (k2 < 1) for (const a of m.atoms) { a.x *= k2; a.y *= k2; }
      const b2 = docBBox(m);
      mergeDoc(doc, m, (rb.x + rb.w / 2) / u - (b2.minX + b2.maxX) / 2, (rb.y + rb.h / 2 - (lab && !g.side ? 8 : 0)) / u - (b2.minY + b2.maxY) / 2);
    });
  }
  if (x.legend) {
    let maxY = 0, minX = Infinity;
    for (const n of nodes) { maxY = Math.max(maxY, n.y + n.h); minX = Math.min(minX, n.x); }
    for (const gr of x.groups ?? []) maxY = Math.max(maxY, gr.y + gr.h);
    const items = legendItems(nodes, edges);
    let lx = minX, ly = maxY + 40;
    for (const it of items.edges) {
      doc.arrows.push({ id: doc.nextId++, x1: lx / u, y1: ly / u, x2: (lx + 40) / u, y2: ly / u, kind: it === "dashed" ? "dashed" : it === "equil" ? "equilibrium" : it === "retro" ? "retro" : "forward", ...(it === "failed" ? { nogo: true } : {}) });
      T(EDGE_KIND_LABEL[it], lx + 48 + EDGE_KIND_LABEL[it].length * 2.8, ly);
      lx += 70 + EDGE_KIND_LABEL[it].length * 6;
    }
    if (items.status.length) { ly += 22; T("Status: " + items.status.map((s) => STATUS_LABEL[s]).join(" · "), minX + 90, ly); }
  }
  return doc;
}

export const planToCdxml = (nodes: ExportNode[], edges: ExportEdge[], x: PlanExtras = {}) => serialize(planToDoc(nodes, edges, x), "cdxml");

/** Which statuses / arrow kinds a legend has to explain. */
export function legendItems(nodes: Array<{ st?: PlanStatus }>, edges: Array<{ kind?: EdgeKind; dashed?: boolean; back?: boolean }>) {
  const st = new Set<PlanStatus>(); for (const n of nodes) if (n.st) st.add(n.st);
  const ek = new Set<EdgeKind>(); for (const e of edges) ek.add(e.kind ?? (e.dashed ? "dashed" : "normal"));
  const order: EdgeKind[] = ["normal", "dashed", "failed", "equil", "retro"];
  const sOrder: PlanStatus[] = ["idea", "planned", "running", "done", "failed", "onhold"];
  return { status: sOrder.filter((s) => st.has(s)), edges: order.filter((k) => ek.has(k)), back: edges.some((e) => e.back) };
}

// ------------------------------------------------------------------ SVG

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const RAW_STATUS_INK: Record<string, string> = { completed: "#2f9e44", running: "#e8590c", workup: "#7048e8", purification: "#7048e8", failed: "#e03131", planned: "#1c7ed6", onhold: "#868e96" };
const INK = "#495057";

function partSvg(p: EdgePart, ink: string): string {
  const dash = p.role === "dashed" ? ` stroke-dasharray="6 5"` : p.role === "back" ? ` stroke-dasharray="4 4"` : "";
  const col = p.role === "failed" || p.role === "cross" ? "#e03131" : p.role === "back" ? "#7048e8" : ink;
  const w = p.role === "cross" ? 2.2 : p.role === "retro" || p.role === "retro-head" ? 1.4 : 1.6;
  return `<path d="${p.d}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${dash}${p.marker ? ` marker-end="url(#${p.marker})"` : ""}/>`;
}

const SVG_MARKERS = `<marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="${INK}"/></marker><marker id="ahb" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#7048e8"/></marker><marker id="ahf" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#e03131"/></marker><marker id="half" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,0L10,5L0,5z" fill="${INK}"/></marker>`;

/** Standalone SVG of the plan (black on white, fonts inline) for files, slides and PNG. */
export function planToSvg(nodes: ExportNode[], edges: ExportEdge[], extras: PlanExtras | string = {}): string {
  const x: PlanExtras = typeof extras === "string" ? { title: extras } : extras;
  const title = x.title;
  let W = 0, H = 0;
  for (const n of nodes) { W = Math.max(W, n.x + n.w); H = Math.max(H, n.y + n.h); }
  for (const g of x.groups ?? []) { W = Math.max(W, g.x + g.w); H = Math.max(H, g.y + g.h); }
  const items = legendItems(nodes, edges);
  const showLegend = !!x.legend && (items.edges.length + items.status.length > 0);
  const top = title ? 34 : 0;
  const legendH = showLegend ? 34 : 0;
  W = Math.ceil(W + 24); H = Math.ceil(H + top + (edges.some((e) => e.back) ? 70 : 24) + legendH);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const text = (s: string, tx: number, ty: number, a: string, auto = true) => `<text x="${f1(tx)}" y="${f1(ty)}" ${a}>${runsToSvg(richRuns(s, auto ? x.formula ?? true : false))}</text>`;
  const out: string[] = [];
  let clip = 0;
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>`);
  if (title) out.push(text(title, 16, 24, `font-size="16" font-weight="bold"`, false));
  out.push(`<g transform="translate(0,${top})">`);
  out.push(`<defs>${SVG_MARKERS}</defs>`);
  for (const c of x.columns ?? []) {
    out.push(`<rect x="${c.x}" y="${c.y}" width="${c.w}" height="${c.h}" rx="10" fill="#f8f9fa"/>`);
    if (c.label) out.push(text(c.label.toUpperCase(), c.x + c.w / 2, c.y + 16, `text-anchor="middle" font-size="10" font-weight="bold" letter-spacing="1" fill="#868e96"`));
  }
  for (const g of x.groups ?? []) {
    const col = colorHex(g.color);
    out.push(`<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="14" fill="${col}" fill-opacity="0.06" stroke="${col}" stroke-opacity="0.45" stroke-width="1.2"/>`);
    out.push(text(g.title, g.x + 14, g.y + 19, `font-size="12" font-weight="bold" fill="${col}"`, false));
    if (g.count) out.push(`<text x="${g.x + g.w - 12}" y="${g.y + 19}" text-anchor="end" font-size="10" fill="${col}" fill-opacity="0.8">${g.count}</text>`);
  }
  const shown = new Set<string>();
  for (const e of edges) {
    const A = byId.get(e.from), B = byId.get(e.to); if (!A || !B) continue;
    const g = e.via?.length && !e.back ? edgeGeometryVia(A, B, e.via, x.style, x.dir) : edgeGeometry(A, B, e.back, x.style, x.dir);
    const kind = e.kind ?? (e.dashed ? "dashed" : "normal");
    for (const p of edgeParts(kind, g)) out.push(partSvg(p, INK));
    const sig = e.from + "|" + kind + "|" + (e.label ?? "") + "|" + (e.yield ?? "") + "|" + (e.reagents ?? []).join(".");
    if (shown.has(sig)) continue;
    shown.add(sig);
    if (e.label) out.push(text(e.label, g.lx, kind === "equil" && !g.side ? g.ly - 2 : g.ly, `text-anchor="${g.anchor}" font-size="11" stroke="#ffffff" stroke-width="4" paint-order="stroke" stroke-linejoin="round" fill="#212529"`));
    if (e.yield) {
      const t = e.yield, w = t.length * 6 + 12, col = kind === "failed" ? "#e03131" : "#2f9e44";
      const cx = g.side ? g.yx - w / 2 + 16 : g.yx;
      out.push(`<rect x="${f1(cx - w / 2)}" y="${f1(g.yy - 8)}" width="${w}" height="16" rx="8" fill="${col}" fill-opacity="0.12" stroke="${col}" stroke-opacity="0.5"/><text x="${f1(cx)}" y="${f1(g.yy + 4)}" text-anchor="middle" font-size="10" font-weight="bold" fill="${col}">${esc(t)}</text>`);
    }
    (e.reagents ?? []).forEach((s, i, all) => {
      const m = molOf(s); if (!m) return;
      const rb = reagentBox(g, i, all.length);
      if (e.label && !g.side) rb.y -= 8;
      out.push(nestedMol(m, rb, 14));
    });
  }
  for (const n of nodes) {
    const st = n.st ? STATUS_HEX[n.st] : undefined;
    if (n.kind === "embed") {
      out.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="10" fill="#ffffff" stroke="#dee2e6"/>`);
      const capH = n.caption ? 20 : 0;
      if (n.image) out.push(`<image x="${n.x + 4}" y="${n.y + 4}" width="${n.w - 8}" height="${n.h - 8 - capH}" preserveAspectRatio="xMidYMid meet" href="${n.image}"/>`);
      else if (n.doc) out.push(nestedMol(n.doc, { x: n.x + 6, y: n.y + 6, w: n.w - 12, h: n.h - 12 - capH }, 18));
      if (n.caption) out.push(text(n.caption, n.x + n.w / 2, n.y + n.h - 8, `text-anchor="middle" font-size="11" fill="#212529"`));
    } else if (n.kind === "text") {
      out.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${n.h / 2}" fill="${st ? st : "#f1f3f5"}" fill-opacity="${st ? 0.1 : 1}" stroke="${st ?? "#adb5bd"}"${st && n.st !== "idea" ? "" : ` stroke-dasharray="4 3"`}/>`);
      const t = n.title ?? "", maxCh = Math.floor((n.w - 20) / 6.6);
      if (t.length <= maxCh) out.push(text(t, n.x + n.w / 2, n.y + n.h / 2 + 4, `text-anchor="middle" font-size="12" font-weight="bold" fill="#212529"`));
      else {
        // two lines, split at the space nearest the middle
        const sp = [...t.matchAll(/ /g)].map((m) => m.index ?? 0).sort((a, b) => Math.abs(a - t.length / 2) - Math.abs(b - t.length / 2))[0] ?? Math.floor(t.length / 2);
        const fs = Math.min(11, ((n.w - 16) / Math.max(sp, t.length - sp)) * 1.75);
        out.push(text(t.slice(0, sp).trim(), n.x + n.w / 2, n.y + n.h / 2 - 2, `text-anchor="middle" font-size="${f1(fs)}" font-weight="bold" fill="#212529"`));
        out.push(text(t.slice(sp).trim(), n.x + n.w / 2, n.y + n.h / 2 + fs, `text-anchor="middle" font-size="${f1(fs)}" font-weight="bold" fill="#212529"`));
      }
    } else if (n.kind === "group") {
      out.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="12" fill="#ffffff" stroke="#adb5bd" stroke-dasharray="5 3"/>`);
      out.push(text(n.title ?? "", n.x + n.w / 2, n.y + n.h / 2 - 2, `text-anchor="middle" font-size="12" font-weight="bold" fill="#212529"`));
      out.push(`<text x="${n.x + n.w / 2}" y="${n.y + n.h / 2 + 14}" text-anchor="middle" font-size="10" fill="#868e96">${n.count ?? 0} nodes (collapsed)</text>`);
    } else {
      const ink = n.kind === "link" ? (st ?? RAW_STATUS_INK[(n.status ?? "").toLowerCase().replace(/[^a-z]/g, "")] ?? "#1c7ed6") : st;
      const ci = `c${clip++}`;
      out.push(`<clipPath id="${ci}"><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="12"/></clipPath>`);
      out.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="12" fill="#ffffff" stroke="${n.kind === "smiles" && ink ? ink : "#ced4da"}"${n.kind === "smiles" && n.st === "idea" ? ` stroke-dasharray="4 3"` : ""}/>`);
      if (n.kind === "link") {
        out.push(`<rect x="${n.x}" y="${n.y}" width="${n.w}" height="4" fill="${ink}" clip-path="url(#${ci})"/>`);
        out.push(`<text x="${n.x + 8}" y="${n.y + 18}" font-size="12" font-weight="bold" font-family="Consolas, monospace" fill="#212529">${esc(n.code ?? "")}</text>`);
        if (n.status) out.push(`<text x="${n.x + n.w - (n.prio ? 30 : 8)}" y="${n.y + 18}" text-anchor="end" font-size="10" fill="${ink}">${esc(n.status)}</text>`);
        const foot = n.title ?? "";
        if (foot) out.push(text(foot.length > 26 ? foot.slice(0, 25) + "…" : foot, n.x + 8, n.y + n.h - 8, `font-size="10" fill="#495057"`));
        if (typeof n.yieldPct === "number" && isFinite(n.yieldPct)) out.push(`<text x="${n.x + n.w - 8}" y="${n.y + n.h - 8}" text-anchor="end" font-size="10" font-weight="bold" fill="#2f9e44">${Math.round(n.yieldPct)}%</text>`);
      } else {
        if (ink) out.push(`<rect x="${n.x}" y="${n.y}" width="4" height="${n.h}" fill="${ink}" clip-path="url(#${ci})"/>`);
        if (n.caption) out.push(text(n.caption, n.x + n.w / 2, n.y + n.h - 9, `text-anchor="middle" font-size="11" fill="#212529"`));
      }
      const m = molOf(n.smiles);
      if (m) out.push(nestedMol(m, structBox(n), 18));
    }
    if (n.prio) {
      const c = PRIO_HEX[Math.min(PRIO_HEX.length - 1, n.prioRank ?? 0)], w = Math.max(18, n.prio.length * 6.5 + 8);
      out.push(`<rect x="${f1(n.x + n.w - w + 6)}" y="${n.y - 7}" width="${f1(w)}" height="16" rx="8" fill="${c}"/><text x="${f1(n.x + n.w - w / 2 + 6)}" y="${n.y + 5}" text-anchor="middle" font-size="10" font-weight="bold" fill="#ffffff">${esc(n.prio)}</text>`);
    }
    if (n.note) out.push(text(n.note.length > 60 ? n.note.slice(0, 59) + "…" : n.note, n.x + n.w / 2, n.y + n.h + 13, `text-anchor="middle" font-size="9.5" font-style="italic" fill="#868e96"`));
  }
  if (showLegend) out.push(legendSvg(items, 16, H - top - legendH + 8));
  out.push("</g>");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">${out.join("")}</svg>`;
}

function nestedMol(m: ChemDoc, sb: Box, bondLength: number): string {
  // same bond length for every structure; shrink only if it would not fit
  const s = renderSVG(m, { bondLength, color: "#000000", padding: 2 });
  const mw = parseFloat(/width="([\d.]+)"/.exec(s)?.[1] ?? "0"), mh = parseFloat(/height="([\d.]+)"/.exec(s)?.[1] ?? "0");
  const k = Math.min(1, sb.w / (mw || 1), sb.h / (mh || 1));
  const w = mw * k, h = mh * k, x = sb.x + (sb.w - w) / 2, y = sb.y + (sb.h - h) / 2;
  return s.replace(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]*?width="[^"]*" height="[^"]*"/, `<svg x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"`);
}

function legendSvg(items: ReturnType<typeof legendItems>, x0: number, y0: number): string {
  const out: string[] = [];
  let x = x0;
  const y = y0 + 10;
  for (const k of items.edges) {
    const g = edgeGeometry({ x, y: y - 10, w: 0, h: 20 }, { x: x + 38, y: y - 10, w: 0, h: 20 }, false, "straight");
    for (const p of edgeParts(k, g)) out.push(partSvg(p, INK));
    out.push(`<text x="${x + 44}" y="${y + 4}" font-size="10" fill="#495057">${EDGE_KIND_LABEL[k]}</text>`);
    x += 56 + EDGE_KIND_LABEL[k].length * 5.6;
  }
  if (items.edges.length && items.status.length) x += 8;
  for (const s of items.status) {
    out.push(`<circle cx="${x + 5}" cy="${y}" r="5" fill="${STATUS_HEX[s]}"/><text x="${x + 14}" y="${y + 4}" font-size="10" fill="#495057">${STATUS_LABEL[s]}</text>`);
    x += 26 + STATUS_LABEL[s].length * 5.8;
  }
  return out.join("");
}
