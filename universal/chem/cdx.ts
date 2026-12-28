// Binary ChemDraw CDX reader (the format ChemDraw puts on the clipboard and saves as .cdx).
// The tagged object tree is translated into the same element tree the CDXML reader walks,
// so both formats share one importer. Spec: CambridgeSoft "CDX File Format" (little-endian,
// 28-byte header, objects = tag ≥ 0x8000 + UINT32 id + properties/children + 0x0000).

import { ChemDoc } from "./model";
import { XNode, parseCdxmlTree } from "./formats";

const OBJ: Record<number, string> = {
  0x8000: "CDXML", 0x8001: "page", 0x8002: "group", 0x8003: "fragment", 0x8004: "n", 0x8005: "b",
  0x8006: "t", 0x8007: "graphic", 0x8021: "arrow", 0x8027: "arrow", 0x8032: "ColoredMolecularArea",
};
const NODE_TYPE = ["Unspecified", "Element", "ElementList", "ElementListNickname", "Nickname", "Fragment", "Formula", "GenericNickname",
  "AnonymousAlternativeGroup", "NamedAlternativeGroup", "MultiAttachment", "VariableAttachment", "ExternalConnectionPoint", "LinkNode"];
const BOND_DISPLAY = ["Solid", "Dash", "Hash", "WedgedHashBegin", "WedgedHashEnd", "Bold", "WedgeBegin", "WedgeEnd", "Wavy",
  "HollowWedgeBegin", "HollowWedgeEnd", "WavyWedgeBegin", "WavyWedgeEnd", "Dot", "DashDot"];
const GRAPHIC_TYPE = ["Undefined", "Line", "Arc", "Rectangle", "Oval", "Orbital", "Bracket", "Symbol"];
const HEAD_POS = ["", "None", "Full", "HalfLeft", "HalfRight"];
const HEAD_TYPE = ["", "Solid", "Hollow", "Angle"];

const SYMBOL_TYPE = ["LonePair", "Electron", "RadicalCation", "RadicalAnion", "CirclePlus", "CircleMinus", "Dagger", "DoubleDagger", "Plus", "Minus"];
const BRACKET_TYPE = ["RoundPair", "SquarePair", "CurlyPair", "Square", "Curly", "Round"];
const LABEL_ALIGN = ["Auto", "Left", "Center", "Right", "Above", "Below"];
/** names of the set bits, as CDXML writes them ("RoundEdge Filled") */
const bits = (v: number, names: string[]) => names.filter((_, i) => v & (1 << i)).join(" ") || "Plain";
const justify = (v: number) => (v === -1 ? "Right" : v === 1 ? "Center" : v === 3 ? "Above" : v === 4 ? "Below" : "Left");

/** True if the bytes start with the CDX signature "VjCD". */
export function isCdx(b: Uint8Array): boolean { return b.length > 28 && b[0] === 0x56 && b[1] === 0x6a && b[2] === 0x43 && b[3] === 0x44; }

export function parseCdx(bytes: Uint8Array | ArrayBuffer): ChemDoc {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isCdx(b)) throw new Error("Not a ChemDraw CDX document");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const pt = (v: number) => (v / 65536).toFixed(2); // CDX coordinates are 1/65536 pt; CDXML uses pt
  const int = (o: number, len: number, signed: boolean) =>
    len >= 4 ? (signed ? dv.getInt32(o, true) : dv.getUint32(o, true)) : len === 2 ? (signed ? dv.getInt16(o, true) : dv.getUint16(o, true)) : len === 1 ? (signed ? dv.getInt8(o) : dv.getUint8(o)) : 0;
  const decode = (raw: Uint8Array) => { try { return new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { return new TextDecoder("windows-1252").decode(raw); } };
  const str = (o: number, len: number) => {
    if (len < 2) return "";
    return decode(b.subarray(Math.min(o + 2 + dv.getUint16(o, true) * 10, o + len), o + len));
  };
  // styled text: count, then per run {first byte, font, face, size in 1/20 pt, colour}, then the characters
  const styled = (o: number, len: number): XNode[] => {
    const n = len < 2 ? 0 : dv.getUint16(o, true), from = o + 2 + n * 10, end = o + len;
    if (!n || from > end) return [];
    const at = (k: number) => Math.min(end, from + dv.getUint16(o + 2 + k * 10, true));
    const out: XNode[] = [];
    for (let k = 0; k < n; k++) {
      const r = o + 2 + k * 10, a = k ? at(k) : from, z = k + 1 < n ? at(k + 1) : end;
      if (z <= a) continue;
      out.push({ tag: "s", attr: { font: String(dv.getUint16(r + 2, true)), face: String(dv.getUint16(r + 4, true)), size: String(dv.getUint16(r + 6, true) / 20), color: String(dv.getUint16(r + 8, true)) }, children: [], text: decode(b.subarray(a, z)) });
    }
    return out;
  };
  const setText = (x: XNode, o: number, len: number) => { x.children = x.children.filter((c) => c.tag !== "s"); const runs = styled(o, len); if (runs.length) { x.text = ""; x.children.push(...runs); } else x.text = str(o, len); };
  const root: XNode = { tag: "#root", attr: {}, children: [], text: "" };
  const stack: XNode[] = [root];
  const utf8 = new Set<XNode>();
  // The document object (tag 0x8000) follows the header. Files have a 28-byte header, but some writers (e.g. the
  // ChemDraw clipboard) use a 22-byte one; reading those from byte 28 skipped the document object and failed.
  let o = b.length > 24 && dv.getUint16(22, true) === 0x8000 ? 22 : 28;
  while (o + 2 <= b.length) {
    const tag = dv.getUint16(o, true); o += 2;
    if (tag === 0) { if (stack.length > 1) stack.pop(); else break; continue; }
    if (tag & 0x8000) {
      const id = dv.getUint32(o, true); o += 4;
      const x: XNode = { tag: OBJ[tag] ?? "obj", attr: { id: String(id) }, children: [], text: "" };
      stack[stack.length - 1].children.push(x);
      stack.push(x);
      continue;
    }
    let len = dv.getUint16(o, true); o += 2;
    if (len === 0xffff) { len = dv.getUint32(o, true); o += 4; }
    if (o + len > b.length) break;
    const x = stack[stack.length - 1], a = x.attr;
    switch (tag) {
      case 0x0200: if (len >= 8) a.p = `${pt(dv.getInt32(o + 4, true))} ${pt(dv.getInt32(o, true))}`; break; // y, x
      case 0x0204: if (len >= 16) a.BoundingBox = `${pt(dv.getInt32(o + 4, true))} ${pt(dv.getInt32(o, true))} ${pt(dv.getInt32(o + 12, true))} ${pt(dv.getInt32(o + 8, true))}`; break; // top,left,bottom,right
      case 0x0207: case 0x0208: if (len >= 12) a[tag === 0x0207 ? "Head3D" : "Tail3D"] = point3(o); break;
      case 0x020d: case 0x020e: case 0x020f: if (len >= 8) a[tag === 0x020d ? "Center3D" : tag === 0x020e ? "MajorAxisEnd3D" : "MinorAxisEnd3D"] = `${pt(dv.getInt32(o, true))} ${pt(dv.getInt32(o + 4, true))}`; break;
      // document: fonts, colours, drawing style
      case 0x0003: if (x.tag === "CDXML") a.CreationProgram = str(o, len); break;
      case 0x0100: if (x.tag === "CDXML") x.children.push(fontTable(o, len)); break;
      case 0x0300: if (x.tag === "CDXML") x.children.push(colorTable(o, len)); break;
      case 0x0804: a.BondSpacing = String(int(o, len, true) / 10); break;
      case 0x0806: a.BoldWidth = pt(int(o, len, true)); break;
      case 0x0807: a.LineWidth = pt(int(o, len, true)); break;
      case 0x0808: a.MarginWidth = pt(int(o, len, true)); break;
      case 0x0809: a.HashSpacing = pt(int(o, len, true)); break;
      case 0x080a: case 0x080b: if (len >= 8) { const k = tag === 0x080a ? "Label" : "Caption"; a[k + "Font"] = String(dv.getUint16(o, true)); a[k + "Face"] = String(dv.getUint16(o + 2, true)); a[k + "Size"] = String(dv.getUint16(o + 4, true) / 20); } break;
      case 0x000a: a.Z = String(int(o, len, true)); break;
      case 0x0301: a.color = String(int(o, len, false)); break;
      case 0x0302: a.bgcolor = String(int(o, len, false)); break;
      case 0x0308: a.highlightColor = String(int(o, len, false)); break;
      case 0x0b82: { const ids: number[] = []; for (let k = 0; k + 4 <= len; k += 4) ids.push(dv.getUint32(o + k, true)); a.BasisObjects = ids.join(" "); break; }
      case 0x0805: a.BondLength = pt(int(o, len, true)); break;
      case 0x0012: a.SupersededBy = String(int(o, len, false)); break;
      case 0x0400: a.NodeType = NODE_TYPE[int(o, len, true)] ?? "Element"; break;
      case 0x0402: a.Element = String(int(o, len, true)); break;
      case 0x0420: a.Isotope = String(int(o, len, true)); break;
      case 0x0421: a.Charge = String(int(o, len, true)); break;
      case 0x0422: if (int(o, len, false)) a.Radical = "Doublet"; break;
      case 0x042b: a.NumHydrogens = String(int(o, len, false)); break;
      case 0x0433: a.GenericNickname = str(o, len); break;
      case 0x0600: { const v = int(o, len, false); a.Order = v & 0x0080 ? "1.5" : v & 0x0004 ? "3" : v & 0x0002 ? "2" : "1"; break; }
      case 0x0601: a.Display = BOND_DISPLAY[int(o, len, true)] ?? "Solid"; break;
      case 0x0603: { const v = int(o, len, true) & 0xff; a.DoublePosition = v === 1 ? "Right" : v === 2 ? "Left" : "Center"; break; }
      case 0x0604: a.B = String(int(o, len, false)); break;
      case 0x0605: a.E = String(int(o, len, false)); break;
      case 0x0602: a.Display2 = BOND_DISPLAY[int(o, len, true)] ?? "Solid"; break;
      case 0x0700: if (!utf8.has(x)) setText(x, o, len); break;
      case 0x0709: utf8.add(x); setText(x, o, len); break; // the same text in UTF-8 (newer files)
      case 0x0701: a.Justification = justify(int(o, len, true)); break;
      case 0x080c: if (x.tag === "t") a.CaptionJustification = justify(int(o, len, true)); break;
      case 0x0823: if (x.tag === "t") a.LabelJustification = justify(int(o, len, true)); break;
      case 0x0705: { const v = LABEL_ALIGN[int(o, len, true)]; if (v && v !== "Auto") a.LabelAlignment = v; break; }
      case 0x0702: { const v = int(o, len, false); a.LineHeight = v === 0 ? "variable" : v === 1 ? "auto" : String(v / 20); break; }
      case 0x0704: { const l: number[] = []; for (let k = 2; k + 2 <= len; k += 2) l.push(dv.getUint16(o + k, true)); a.LineStarts = l.join(" "); break; }
      case 0x0a00: a.GraphicType = GRAPHIC_TYPE[int(o, len, true)] ?? "Undefined"; break;
      case 0x0a01: { const v = int(o, len, false); if (v) a.LineType = bits(v, ["Dashed", "Bold", "Wavy"]); break; }
      case 0x0a03: a.RectangleType = bits(int(o, len, false), ["RoundEdge", "Shadow", "Shaded", "Filled", "Dashed", "Bold"]); break;
      case 0x0a04: a.OvalType = bits(int(o, len, false), ["Circle", "Shaded", "Filled", "Dashed", "Bold", "Shadowed"]); break;
      case 0x0a06: a.BracketType = BRACKET_TYPE[int(o, len, true)] ?? "RoundPair"; break;
      case 0x0a20: a.HeadSize = String(int(o, len, false)); break;
      case 0x0a30: a.HeadCenterSize = String(int(o, len, false)); break;
      case 0x0a31: a.HeadWidth = String(int(o, len, false)); break;
      case 0x0a21: a.AngularSize = String(int(o, len, true) / 10); break;
      case 0x0a02: { // INT16 (written as INT8 by ChemDraw 8.0)
        const v = int(o, len, true);
        a.ArrowType = v & 32 ? "RetroSynthetic" : v & 8 ? "Equilibrium" : v & 4 ? "Resonance" : v & 16 ? "Hollow" : v & 2 ? "FullHead" : v & 1 ? "HalfHead" : "NoHead";
        if (v & 64) a.NoGo = "Cross";
        break;
      }
      case 0x0a07: { const v = SYMBOL_TYPE[int(o, len, true)]; if (v) a.SymbolType = v; break; }
      case 0x0a2f: { const v = HEAD_TYPE[int(o, len, true)]; if (v) a.ArrowheadType = v; break; }
      case 0x0a35: { const v = HEAD_POS[int(o, len, true)]; if (v && v !== "None") a.ArrowheadHead = v; break; }
      case 0x0a36: { const v = HEAD_POS[int(o, len, true)]; if (v && v !== "None") a.ArrowheadTail = v; break; }
      case 0x0a3b: { const v = int(o, len, true); if (v === 2) a.NoGo = "Cross"; else if (v === 3) a.NoGo = "Hash"; break; }
      default: break;
    }
    o += len;
  }
  // font table: platform, count, then {id, charset, name length, name}
  function fontTable(at: number, len: number): XNode {
    const t: XNode = { tag: "fonttable", attr: {}, children: [], text: "" }, end = at + len;
    let p = at + 4;
    for (let n = len >= 4 ? dv.getUint16(at + 2, true) : 0; n > 0 && p + 6 <= end; n--) {
      const l = dv.getUint16(p + 4, true);
      t.children.push({ tag: "font", attr: { id: String(dv.getUint16(p, true)), name: decode(b.subarray(p + 6, Math.min(end, p + 6 + l))) }, children: [], text: "" });
      p += 6 + l;
    }
    return t;
  }
  // colour table: count, then red, green, blue as 16-bit numbers
  function colorTable(at: number, len: number): XNode {
    const t: XNode = { tag: "colortable", attr: {}, children: [], text: "" };
    const v = (p: number) => (dv.getUint16(p, true) / 65535).toFixed(4);
    for (let p = at + 2; p + 6 <= at + len; p += 6) t.children.push({ tag: "color", attr: { r: v(p), g: v(p + 2), b: v(p + 4) }, children: [], text: "" });
    return t;
  }
  // CDXPoint3D order is documented inconsistently; pick the reading that lies inside the arrow's bounding box
  function point3(at: number) {
    const v0 = dv.getInt32(at, true), v1 = dv.getInt32(at + 4, true), v2 = dv.getInt32(at + 8, true);
    return `${pt(v0)} ${pt(v1)}|${pt(v2)} ${pt(v1)}`;
  }
  fixArrows(root);
  fixLabels(root);
  return parseCdxmlTree(root);
}

/**
 * Right-justified atom labels without a stored box: their position is the left edge of the text as drawn, not the
 * right edge as for the others. Seen in files saved by ChemDraw 22.
 */
function fixLabels(n: XNode) {
  if (n.tag === "n") for (const t of n.children) {
    if (t.tag !== "t" || t.attr.LabelJustification !== "Right" || t.attr.BoundingBox || !t.attr.p || !n.attr.p) continue;
    if (parseFloat(t.attr.p) < parseFloat(n.attr.p) - 0.5) { t.attr.LabelJustification = "Left"; delete t.attr.LabelAlignment; }
  }
  for (const c of n.children) fixLabels(c);
}

function fixArrows(n: XNode) {
  if (n.tag === "arrow") {
    const bb = (n.attr.BoundingBox ?? "").split(/\s+/).map(Number);
    for (const k of ["Head3D", "Tail3D"]) {
      const v = n.attr[k]; if (!v?.includes("|")) continue;
      const [a, c] = v.split("|");
      const inside = (s: string) => { const [x, y] = s.split(" ").map(Number); return bb.length < 4 || (x >= bb[0] - 30 && x <= bb[2] + 30 && y >= bb[1] - 30 && y <= bb[3] + 30); };
      n.attr[k] = inside(a) || !inside(c) ? a : c;
    }
  }
  for (const c of n.children) fixArrows(c);
}

/** MDLCT clipboard format (ChemDraw / ISIS on Windows): each line is a length byte followed by the text. */
export function mdlctToMolfile(b: Uint8Array): string {
  const lines: string[] = [];
  let o = 0;
  while (o < b.length) {
    const n = b[o++];
    if (o + n > b.length) break;
    lines.push(new TextDecoder("windows-1252").decode(b.subarray(o, o + n)));
    o += n;
  }
  return lines.join("\n");
}
