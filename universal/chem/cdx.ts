// Binary ChemDraw CDX reader (the format ChemDraw puts on the clipboard and saves as .cdx).
// The tagged object tree is translated into the same element tree the CDXML reader walks,
// so both formats share one importer. Spec: CambridgeSoft "CDX File Format" (little-endian,
// 28-byte header, objects = tag ≥ 0x8000 + UINT32 id + properties/children + 0x0000).

import { ChemDoc } from "./model";
import { XNode, parseCdxmlTree } from "./formats";

const OBJ: Record<number, string> = {
  0x8000: "CDXML", 0x8001: "page", 0x8002: "group", 0x8003: "fragment", 0x8004: "n", 0x8005: "b",
  0x8006: "t", 0x8007: "graphic", 0x8027: "arrow",
};
const NODE_TYPE = ["Unspecified", "Element", "ElementList", "ElementListNickname", "Nickname", "Fragment", "Formula", "GenericNickname",
  "AnonymousAlternativeGroup", "NamedAlternativeGroup", "MultiAttachment", "VariableAttachment", "ExternalConnectionPoint", "LinkNode"];
const BOND_DISPLAY = ["Solid", "Dash", "Hash", "WedgedHashBegin", "WedgedHashEnd", "Bold", "WedgeBegin", "WedgeEnd", "Wavy",
  "HollowWedgeBegin", "HollowWedgeEnd", "WavyWedgeBegin", "WavyWedgeEnd", "Dot", "DashDot"];
const GRAPHIC_TYPE = ["Undefined", "Line", "Arc", "Rectangle", "Oval", "Orbital", "Bracket", "Symbol"];
const HEAD_POS = ["", "None", "Full", "HalfLeft", "HalfRight"];
const HEAD_TYPE = ["", "Solid", "Hollow", "Angle"];

/** True if the bytes start with the CDX signature "VjCD". */
export function isCdx(b: Uint8Array): boolean { return b.length > 28 && b[0] === 0x56 && b[1] === 0x6a && b[2] === 0x43 && b[3] === 0x44; }

export function parseCdx(bytes: Uint8Array | ArrayBuffer): ChemDoc {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!isCdx(b)) throw new Error("Not a ChemDraw CDX document");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const pt = (v: number) => (v / 65536).toFixed(2); // CDX coordinates are 1/65536 pt; CDXML uses pt
  const int = (o: number, len: number, signed: boolean) =>
    len >= 4 ? (signed ? dv.getInt32(o, true) : dv.getUint32(o, true)) : len === 2 ? (signed ? dv.getInt16(o, true) : dv.getUint16(o, true)) : len === 1 ? (signed ? dv.getInt8(o) : dv.getUint8(o)) : 0;
  const str = (o: number, len: number) => {
    if (len < 2) return "";
    const runs = dv.getUint16(o, true);
    const start = o + 2 + runs * 10;
    const raw = b.subarray(Math.min(start, o + len), o + len);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(raw); } catch { return new TextDecoder("windows-1252").decode(raw); }
  };
  const root: XNode = { tag: "#root", attr: {}, children: [], text: "" };
  const stack: XNode[] = [root];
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
      case 0x0700: x.text = str(o, len); break;
      case 0x0a00: a.GraphicType = GRAPHIC_TYPE[int(o, len, true)] ?? "Undefined"; break;
      case 0x0a01: if (int(o, len, true) & 1) a.LineType = "Dashed"; break;
      case 0x0a02: { // INT16 (written as INT8 by ChemDraw 8.0)
        const v = int(o, len, true);
        a.ArrowType = v & 32 ? "RetroSynthetic" : v & 8 ? "Equilibrium" : v & 4 ? "Resonance" : v & 16 ? "Hollow" : v & 2 ? "FullHead" : v & 1 ? "HalfHead" : "NoHead";
        if (v & 64) a.NoGo = "Cross";
        break;
      }
      case 0x0a07: if (int(o, len, true) === 8) a.SymbolType = "Plus"; break;
      case 0x0a2f: { const v = HEAD_TYPE[int(o, len, true)]; if (v) a.ArrowheadType = v; break; }
      case 0x0a35: { const v = HEAD_POS[int(o, len, true)]; if (v && v !== "None") a.ArrowheadHead = v; break; }
      case 0x0a36: { const v = HEAD_POS[int(o, len, true)]; if (v && v !== "None") a.ArrowheadTail = v; break; }
      case 0x0a3b: if (int(o, len, true) === 2) a.NoGo = "Cross"; break;
      default: break;
    }
    o += len;
  }
  // CDXPoint3D order is documented inconsistently; pick the reading that lies inside the arrow's bounding box
  function point3(at: number) {
    const v0 = dv.getInt32(at, true), v1 = dv.getInt32(at + 4, true), v2 = dv.getInt32(at + 8, true);
    return `${pt(v0)} ${pt(v1)}|${pt(v2)} ${pt(v1)}`;
  }
  fixArrows(root);
  return parseCdxmlTree(root);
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
