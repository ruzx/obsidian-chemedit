// Draws the ChemDraw objects that ChemEdit keeps from a CDXML file but does not edit
// (shapes, brackets, symbols, curved and mechanism arrows, free curves). Read-only.

import { parseXml, XNode } from "../chem/formats";

/** What the renderer needs from an opened CDXML file: its bond length (points), header XML (for the colour table) and the objects to draw. */
export interface CdxmlKeep { bl: number; head: string[]; objects: string[] }

/** `parts`: one picture per object with its place in the drawing order (CDXML Z), so that an arrow lies on a filled panel and not under it. */
export interface KeptRender { parts: Array<{ z: number; svg: string }>; minX: number; minY: number; maxX: number; maxY: number }

const n2 = (v: number) => (Math.round(v * 100) / 100).toString();
const nums = (s: string | undefined) => (s ?? "").trim().split(/\s+/).filter(Boolean).map(Number);

function colourTable(keep: CdxmlKeep): string[] {
  // CDXML colour indices: 0 = black, 1 = white, 2.. = entries of <colortable>
  const out = ["#000000", "#ffffff"];
  const ct = keep.head.find((h) => h.startsWith("<colortable"));
  if (!ct) return out;
  const hex = (v: string) => Math.round(Math.max(0, Math.min(1, parseFloat(v) || 0)) * 255).toString(16).padStart(2, "0");
  for (const c of parseXml(ct).children[0]?.children ?? []) if (c.tag === "color") out.push(`#${hex(c.attr.r)}${hex(c.attr.g)}${hex(c.attr.b)}`);
  return out;
}

/**
 * @param bl  px per bond in the target drawing
 * @param lw  stroke width in px
 * @param ink default colour
 */
export function renderKept(keep: CdxmlKeep, bl: number, lw: number, ink: string): KeptRender {
  const k = bl / keep.bl; // points -> px
  const colours = colourTable(keep);
  const out: string[] = [], parts: KeptRender["parts"] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const ext = (x: number, y: number) => { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; };
  const colorOf = (x: XNode) => {
    const i = parseInt(x.attr.color ?? "");
    // index 0 means "foreground"; follow the drawing ink so dark themes stay readable
    return isNaN(i) || i === 0 || (i === 1 && !x.attr.FillType) ? ink : colours[i] ?? ink;
  };
  const P = (x: number, y: number) => ({ x: x * k, y: y * k });

  const head = (tip: { x: number; y: number }, ux: number, uy: number, col: string, kind: string) => {
    if (!kind || kind === "None" || kind === "Unspecified") return;
    const L = bl * 0.26, W = bl * 0.1;
    const px = -uy, py = ux;
    const bx = tip.x - ux * L, by = tip.y - uy * L;
    const left = `${n2(bx + px * W)},${n2(by + py * W)}`, right = `${n2(bx - px * W)},${n2(by - py * W)}`, nx = `${n2(tip.x - ux * L * 0.8)},${n2(tip.y - uy * L * 0.8)}`;
    const t = `${n2(tip.x)},${n2(tip.y)}`;
    const pts = kind === "HalfLeft" ? `${t} ${left} ${nx}` : kind === "HalfRight" ? `${t} ${right} ${nx}` : `${t} ${left} ${nx} ${right}`;
    out.push(`<polygon points="${pts}" fill="${col}" stroke="none"/>`);
    ext(bx + px * W, by + py * W); ext(bx - px * W, by - py * W);
  };

  // CurveType is a sum of bits: 1 closed, 2 dashed, 4 bold, 8/16 arrowhead at the end/start, 128 filled
  const curveBits = (x: XNode) => (/^\d+$/.test(x.attr.CurveType ?? "") ? parseInt(x.attr.CurveType) : 0);

  const stroke = (col: string, x: XNode) => {
    const dash = x.attr.LineType === "Dashed" || x.attr.CurveType?.includes("Dashed") || curveBits(x) & 2 ? ` stroke-dasharray="${n2(lw * 4)} ${n2(lw * 3)}"` : "";
    const bold = x.attr.LineType === "Bold" || curveBits(x) & 4 ? 2.5 : 1;
    return `stroke="${col}" stroke-width="${n2(lw * bold)}" fill="none"${dash}`;
  };

  const bracket = (x0: number, y0: number, x1: number, y1: number, type: string, col: string, x: XNode) => {
    const h = y1 - y0, tick = Math.min(bl * 0.18, Math.abs(x1 - x0) / 2 || bl * 0.18);
    const st = stroke(col, x);
    const side = (xe: number, dir: number) => {
      if (/Round/.test(type)) out.push(`<path d="M${n2(xe + dir * tick)} ${n2(y0)} Q${n2(xe - dir * tick * 0.6)} ${n2(y0 + h / 2)} ${n2(xe + dir * tick)} ${n2(y1)}" ${st}/>`);
      else if (/Curly/.test(type)) {
        const m = y0 + h / 2, c = tick * 0.6;
        out.push(`<path d="M${n2(xe + dir * tick)} ${n2(y0)} Q${n2(xe)} ${n2(y0)} ${n2(xe)} ${n2(y0 + c)} L${n2(xe)} ${n2(m - c)} Q${n2(xe)} ${n2(m)} ${n2(xe - dir * c)} ${n2(m)} Q${n2(xe)} ${n2(m)} ${n2(xe)} ${n2(m + c)} L${n2(xe)} ${n2(y1 - c)} Q${n2(xe)} ${n2(y1)} ${n2(xe + dir * tick)} ${n2(y1)}" ${st}/>`);
      } else out.push(`<polyline points="${n2(xe + dir * tick)},${n2(y0)} ${n2(xe)},${n2(y0)} ${n2(xe)},${n2(y1)} ${n2(xe + dir * tick)},${n2(y1)}" ${st}/>`);
    };
    side(x0, 1);
    if (/Pair/.test(type)) side(x1, -1);
  };

  const drawGraphic = (x: XNode) => {
    const col = colorOf(x);
    const bb = nums(x.attr.BoundingBox);
    const type = x.attr.GraphicType ?? "";
    if (type === "Oval" && x.attr.Center3D) {
      const c = nums(x.attr.Center3D), a = nums(x.attr.MajorAxisEnd3D), b = nums(x.attr.MinorAxisEnd3D);
      const C = P(c[0], c[1]), A = P(a[0] ?? c[0], a[1] ?? c[1]), B = P(b[0] ?? c[0], b[1] ?? c[1]);
      const rx = Math.hypot(A.x - C.x, A.y - C.y), ry = Math.hypot(B.x - C.x, B.y - C.y) || rx;
      const rot = (Math.atan2(A.y - C.y, A.x - C.x) * 180) / Math.PI;
      const filled = /Filled/.test(x.attr.OvalType ?? "");
      out.push(`<ellipse cx="${n2(C.x)}" cy="${n2(C.y)}" rx="${n2(rx)}" ry="${n2(ry)}" transform="rotate(${n2(rot)} ${n2(C.x)} ${n2(C.y)})" ${filled ? `fill="${col}" stroke="none"` : stroke(col, x)}/>`);
      ext(C.x - rx, C.y - rx); ext(C.x + rx, C.y + rx);
      return;
    }
    if (bb.length < 4) return;
    const p0 = P(bb[0], bb[1]), p1 = P(bb[2], bb[3]);
    if (type === "Line") {
      // BoundingBox of a line is head(x,y) tail(x,y)
      out.push(`<line x1="${n2(p1.x)}" y1="${n2(p1.y)}" x2="${n2(p0.x)}" y2="${n2(p0.y)}" ${stroke(col, x)}/>`);
      ext(p0.x, p0.y); ext(p1.x, p1.y);
      if (x.attr.ArrowType) {
        const L = Math.hypot(p0.x - p1.x, p0.y - p1.y) || 1;
        head(p0, (p0.x - p1.x) / L, (p0.y - p1.y) / L, col, x.attr.ArrowType.includes("Half") ? "HalfLeft" : "Full");
      }
      return;
    }
    const x0 = Math.min(p0.x, p1.x), y0 = Math.min(p0.y, p1.y), x1 = Math.max(p0.x, p1.x), y1 = Math.max(p0.y, p1.y);
    ext(x0, y0); ext(x1, y1);
    if (type === "Rectangle") {
      const rt = x.attr.RectangleType ?? "";
      const r = /RoundEdge/.test(rt) ? bl * 0.25 : 0;
      const filled = /Filled/.test(rt);
      if (/Shadow/.test(rt)) out.push(`<rect x="${n2(x0 + lw * 3)}" y="${n2(y0 + lw * 3)}" width="${n2(x1 - x0)}" height="${n2(y1 - y0)}" rx="${n2(r)}" fill="${col}" stroke="none" opacity="0.35"/>`);
      out.push(`<rect x="${n2(x0)}" y="${n2(y0)}" width="${n2(x1 - x0)}" height="${n2(y1 - y0)}" rx="${n2(r)}" ${filled ? `fill="${col}" stroke="none"` : stroke(col, x)}/>`);
    } else if (type === "Bracket") {
      bracket(x0, y0, x1, y1, x.attr.BracketType ?? "SquarePair", col, x);
    } else if (type === "Symbol") {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, r = Math.max((x1 - x0) / 2, bl * 0.08);
      const s = x.attr.SymbolType ?? "";
      const st = `stroke="${col}" stroke-width="${n2(lw)}" fill="none"`;
      if (s === "Radical") out.push(`<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(bl * 0.04)}" fill="${col}" stroke="none"/>`);
      else if (s === "LonePair") {
        const d = bl * 0.06;
        out.push(`<circle cx="${n2(cx - d)}" cy="${n2(cy)}" r="${n2(bl * 0.035)}" fill="${col}" stroke="none"/><circle cx="${n2(cx + d)}" cy="${n2(cy)}" r="${n2(bl * 0.035)}" fill="${col}" stroke="none"/>`);
      } else {
        const hr = r * 0.6;
        if (/Circle/.test(s)) out.push(`<circle cx="${n2(cx)}" cy="${n2(cy)}" r="${n2(r)}" ${st}/>`);
        if (/Plus|Minus/.test(s)) out.push(`<line x1="${n2(cx - hr)}" y1="${n2(cy)}" x2="${n2(cx + hr)}" y2="${n2(cy)}" ${st}/>`);
        if (/Plus/.test(s)) out.push(`<line x1="${n2(cx)}" y1="${n2(cy - hr)}" x2="${n2(cx)}" y2="${n2(cy + hr)}" ${st}/>`);
        if (/Dagger/.test(s)) out.push(`<path d="M${n2(cx)} ${n2(y0)}V${n2(y1)}M${n2(x0)} ${n2(cy - r * 0.3)}H${n2(x1)}" ${st}/>`);
      }
    }
  };

  const drawArrow = (x: XNode) => {
    const col = colorOf(x);
    const hd = nums(x.attr.Head3D), tl = nums(x.attr.Tail3D);
    if (hd.length < 2 || tl.length < 2) return;
    const H = P(hd[0], hd[1]), T = P(tl[0], tl[1]);
    const ang = parseFloat(x.attr.AngularSize ?? "0");
    const ce = nums(x.attr.Center3D);
    let ux: number, uy: number, ux0: number, uy0: number;
    if (Math.abs(ang) > 0.01 && ce.length >= 2) {
      const C = P(ce[0], ce[1]);
      const r = Math.hypot(T.x - C.x, T.y - C.y);
      const a0 = Math.atan2(T.y - C.y, T.x - C.x), a1 = Math.atan2(H.y - C.y, H.x - C.x);
      let span = ((a1 - a0) * 180) / Math.PI;
      span = ((span % 360) + 360) % 360; // clockwise (screen) span tail -> head
      const cw = Math.abs(span - Math.abs(ang)) < Math.abs(360 - span - Math.abs(ang));
      const large = Math.abs(ang) > 180 ? 1 : 0;
      out.push(`<path d="M${n2(T.x)} ${n2(T.y)} A${n2(r)} ${n2(r)} 0 ${large} ${cw ? 1 : 0} ${n2(H.x)} ${n2(H.y)}" ${stroke(col, x)}/>`);
      // tangent directions at the ends
      const tan = (px: number, py: number, s: number) => { const dx = px - C.x, dy = py - C.y, L = Math.hypot(dx, dy) || 1; return { x: (-dy / L) * s, y: (dx / L) * s }; };
      const s = cw ? 1 : -1;
      ({ x: ux, y: uy } = tan(H.x, H.y, s));
      ({ x: ux0, y: uy0 } = tan(T.x, T.y, -s));
      ext(C.x - r, C.y - r); ext(C.x + r, C.y + r);
      // the arc's bounding box is generous; clamp to the end points plus the arc midpoint
      minX = Math.min(minX, T.x, H.x); maxX = Math.max(maxX, T.x, H.x);
    } else {
      const L = Math.hypot(H.x - T.x, H.y - T.y) || 1;
      ux = (H.x - T.x) / L; uy = (H.y - T.y) / L; ux0 = -ux; uy0 = -uy;
      out.push(`<line x1="${n2(T.x)}" y1="${n2(T.y)}" x2="${n2(H.x)}" y2="${n2(H.y)}" ${stroke(col, x)}/>`);
      ext(T.x, T.y); ext(H.x, H.y);
      if (x.attr.NoGo === "Cross") {
        const mx = (T.x + H.x) / 2, my = (T.y + H.y) / 2, d = bl * 0.15;
        out.push(`<path d="M${n2(mx - d)} ${n2(my - d)}L${n2(mx + d)} ${n2(my + d)}M${n2(mx - d)} ${n2(my + d)}L${n2(mx + d)} ${n2(my - d)}" ${stroke(col, x)}/>`);
      }
    }
    head(H, ux, uy, col, x.attr.ArrowheadHead ?? "");
    head(T, ux0, uy0, col, x.attr.ArrowheadTail ?? "");
  };

  const drawCurve = (x: XNode) => {
    const col = colorOf(x);
    const v = nums(x.attr.CurvePoints);
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i + 1 < v.length; i += 2) pts.push(P(v[i], v[i + 1]));
    if (pts.length < 4) return;
    // ChemDraw stores either [in-ctrl, anchor, out-ctrl] triples (3n points) or a plain
    // cubic spline (3n+1 points: anchor, ctrl, ctrl, anchor, …)
    const triples = pts.length % 3 === 0;
    const first = triples ? 1 : 0, lastA = triples ? pts.length - 2 : pts.length - 1;
    let d = `M${n2(pts[first].x)} ${n2(pts[first].y)}`;
    for (let i = first; i + 3 <= lastA; i += 3) d += ` C${n2(pts[i + 1].x)} ${n2(pts[i + 1].y)} ${n2(pts[i + 2].x)} ${n2(pts[i + 2].y)} ${n2(pts[i + 3].x)} ${n2(pts[i + 3].y)}`;
    const closed = /Closed/.test(x.attr.CurveType ?? "") || !!(curveBits(x) & 1);
    const filled = /Filled/.test(x.attr.CurveType ?? "") || !!(curveBits(x) & 128) || x.attr.FillType === "Solid";
    out.push(`<path d="${d}${closed ? "Z" : ""}" ${filled ? `fill="${col}" stroke="none"` : stroke(col, x)}/>`);
    for (let i = first; i <= lastA; i++) ext(pts[i].x, pts[i].y);
    const dir = (a: { x: number; y: number }, b: { x: number; y: number }) => { const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; return { x: (b.x - a.x) / L, y: (b.y - a.y) / L }; };
    if (x.attr.ArrowheadHead) { let i = lastA - 1; while (i > first && Math.hypot(pts[i].x - pts[lastA].x, pts[i].y - pts[lastA].y) < 0.01) i--; const u = dir(pts[i], pts[lastA]); head(pts[lastA], u.x, u.y, col, x.attr.ArrowheadHead); }
    if (x.attr.ArrowheadTail) { let i = first + 1; while (i < lastA && Math.hypot(pts[i].x - pts[first].x, pts[i].y - pts[first].y) < 0.01) i++; const u = dir(pts[i], pts[first]); head(pts[first], u.x, u.y, col, x.attr.ArrowheadTail); }
  };

  const placeholder = (x: XNode) => {
    const bb = nums(x.attr.BoundingBox);
    if (bb.length < 4) return;
    const p0 = P(bb[0], bb[1]), p1 = P(bb[2], bb[3]);
    const x0 = Math.min(p0.x, p1.x), y0 = Math.min(p0.y, p1.y), w = Math.abs(p1.x - p0.x), h = Math.abs(p1.y - p0.y);
    out.push(`<rect x="${n2(x0)}" y="${n2(y0)}" width="${n2(w)}" height="${n2(h)}" fill="none" stroke="${ink}" stroke-opacity="0.35" stroke-width="${n2(lw)}" stroke-dasharray="${n2(lw * 3)} ${n2(lw * 3)}"/>`);
    out.push(`<text x="${n2(x0 + w / 2)}" y="${n2(y0 + h / 2)}" font-size="${n2(bl * 0.4)}" text-anchor="middle" fill="${ink}" fill-opacity="0.5" font-family="Arial, Helvetica, sans-serif">${x.tag}</text>`);
    ext(x0, y0); ext(x0 + w, y0 + h);
  };

  for (const raw of keep.objects) {
    const x = parseXml(raw).children[0];
    if (!x) continue;
    const from = out.length;
    if (x.tag === "graphic") drawGraphic(x);
    else if (x.tag === "arrow") drawArrow(x);
    else if (x.tag === "curve") drawCurve(x);
    else if (x.tag === "bracketedgroup" || x.tag === "bracketattachment" || x.tag === "crossingbond" || x.tag === "objecttag" || x.tag === "chemicalproperty" || x.tag === "altgroup" || x.tag === "geometry" || x.tag === "constraint" || x.tag === "splitter" || x.tag === "scheme" || x.tag === "step") continue; // no geometry of their own
    else placeholder(x);
    const z = parseInt(x.attr.Z ?? "");
    if (out.length > from) parts.push({ z: Number.isFinite(z) ? z : -1e9, svg: out.slice(from).join("") });
  }
  return { parts, minX, minY, maxX, maxY };
}
