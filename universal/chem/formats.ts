// Additional file formats: RXN (V2000), SDF, ChemDraw CDXML, Ketcher KET.

import { ELEMENTS, atomicNumber } from "./elements";
import { isMetalEl } from "./check";
import { Atom, Arrow, ArrowHead, ArrowKind, BondDisplay, BondStereo, ChemDoc, CdxmlObject, DoublePos, Shape, TextItem, addAtom, addBond, buildGraph, components, emptyDoc, mergeInto, newId, translateDoc, docBBox, hydrogenCount, oxidOf } from "./model";
import { drawingOf3DMolfile } from "./formats3d";
import { parseMolfile, writeMolfile, normaliseScale, hasCoordinates, mdlType, setMdlLook } from "./molfile";
import { layoutDoc, arrangeDoc } from "./layout";
import { reactionRoles, Role, kekulize } from "./smiles";
import { expandAbbreviations, isReversedLabel, lookupAbbreviation } from "./abbrev";
import { richRuns, plainOf } from "./richtext";
import { journalStyle } from "./journals";

// ------------------------------------------------------------------ RXN

export function isRxn(s: string) { return /^\s*\$RXN/.test(s); }

export function parseRxn(text: string): ChemDoc {
  const lines = text.replace(/\r/g, "").split("\n");
  const start = lines.findIndex((l) => l.startsWith("$RXN"));
  const counts = lines[start + 4] ?? "";
  const nR = parseInt(counts.slice(0, 3)) || 0, nP = parseInt(counts.slice(3, 6)) || 0, nA = parseInt(counts.slice(6, 9)) || 0;
  const blocks = text.replace(/\r/g, "").split(/^\$MOL\s*$/m).slice(1);
  const doc = emptyDoc();
  const roles = new Map<number, Role>();
  blocks.forEach((b, i) => {
    const m = parseMolfile(b);
    if (!hasCoordinates(m)) layoutDoc(m);
    const role: Role = i < nR ? "r" : i < nR + nP ? "p" : "a";
    void nA;
    const map = mergeInto(doc, m);
    for (const a of m.atoms) roles.set(map.get(a.id)!, role);
  });
  arrangeDoc(doc, roles);
  return doc;
}

function rolesOf(doc: ChemDoc) {
  const g = buildGraph(doc);
  const comps = components(doc, g);
  const r = reactionRoles(doc, comps);
  return { comps, roles: r };
}

function subDoc(doc: ChemDoc, ids: number[]): ChemDoc {
  const s = new Set(ids);
  const d = emptyDoc();
  mergeInto(d, { atoms: doc.atoms.filter((a) => s.has(a.id)), bonds: doc.bonds.filter((b) => s.has(b.a) && s.has(b.b)), arrows: [], pluses: [], texts: [], nextId: 0 });
  return d;
}

export function writeRxn(src: ChemDoc): string {
  const doc = expandAbbreviations(src);
  const { comps, roles } = rolesOf(doc);
  const R = comps.filter((_, i) => !roles || roles[i] === "r");
  const P = roles ? comps.filter((_, i) => roles[i] === "p") : [];
  const A = roles ? comps.filter((_, i) => roles[i] === "a") : [];
  const i3 = (v: number) => String(v).padStart(3);
  let out = `$RXN\n\n  ChemEdit\n\n${i3(R.length)}${i3(P.length)}${A.length ? i3(A.length) : ""}\n`;
  for (const c of [...R, ...P, ...A]) out += "$MOL\n" + writeMolfile(subDoc(doc, c)) + "\n";
  return out;
}

// ------------------------------------------------------------------ SDF

export interface SdfRecord { doc: ChemDoc; name: string; fields: Record<string, string> }

export function isSdf(s: string) { return /\$\$\$\$/.test(s) && /V[23]000/.test(s); }

export function parseSdf(text: string): SdfRecord[] {
  const out: SdfRecord[] = [];
  for (const rec of text.replace(/\r/g, "").split(/^\$\$\$\$\s*$/m)) {
    if (!/V[23]000/.test(rec)) continue;
    const end = rec.search(/^M\s+END/m);
    const molPart = rec.slice(0, end + 6);
    const rest = rec.slice(end + 6);
    const mol3 = drawingOf3DMolfile(molPart);
    const doc = mol3 ?? parseMolfile(molPart.replace(/^\n+/, (m) => m.length > 1 ? "\n" : m));
    if (!hasCoordinates(doc)) layoutDoc(doc);
    const fields: Record<string, string> = {};
    const re = />\s*(?:<([^>]+)>)?[^\n]*\n([\s\S]*?)(?=\n\s*\n|\n?$)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rest))) if (m[1]) fields[m[1].trim()] = m[2].trim();
    const name = molPart.replace(/^\n/, "").split("\n")[0].trim() || fields["NAME"] || fields["Name"] || fields["ID"] || `Record ${out.length + 1}`;
    out.push({ doc, name, fields });
  }
  return out;
}

export function writeSdf(records: Array<{ doc: ChemDoc; name?: string; fields?: Record<string, string> }>): string {
  return records.map((r) => {
    let s = writeMolfile(expandAbbreviations(r.doc), r.name ?? "") + "\n";
    for (const [k, v] of Object.entries(r.fields ?? {})) s += `> <${k}>\n${v}\n\n`;
    return s + "$$$$";
  }).join("\n") + "\n";
}

/** Each connected fragment as one SDF record. */
export function docToSdf(doc: ChemDoc, nameBase = "Structure"): string {
  const d = expandAbbreviations(doc);
  const g = buildGraph(d);
  return writeSdf(components(d, g).map((c, i) => ({ doc: subDoc(d, c), name: `${nameBase} ${i + 1}` })));
}

/** All SDF records placed side by side in one document. */
export function sdfToDoc(text: string): ChemDoc {
  const recs = parseSdf(text);
  const doc = emptyDoc();
  let x = 0;
  for (const r of recs.slice(0, 60)) {
    const bb = docBBox(r.doc);
    const map = mergeInto(doc, r.doc);
    translateDoc(doc, x - bb.minX, -(bb.minY + bb.maxY) / 2, new Set(map.values()));
    x += bb.w + 2;
  }
  return doc;
}

// ------------------------------------------------------------------ tiny XML

export interface XNode { tag: string; attr: Record<string, string>; children: XNode[]; text: string }

export function parseXml(src: string): XNode {
  const root: XNode = { tag: "#root", attr: {}, children: [], text: "" };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[\s\S]*?>|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_: string, n: string) => String.fromCharCode(+n)).replace(/&#x([\da-f]+);/gi, (_: string, n: string) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, "&");
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) {
      const node: XNode = { tag: m[3], attr: {}, children: [], text: "" };
      const ar = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let a: RegExpExecArray | null;
      while ((a = ar.exec(m[4]))) node.attr[a[1]] = unesc(a[2] ?? a[3] ?? "");
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6]) top.text += unesc(m[6]);
  }
  return root;
}

const walk = (n: XNode, fn: (x: XNode, parent: XNode | null) => void, parent: XNode | null = null) => { fn(n, parent); for (const c of n.children) walk(c, fn, n); };
const textOf = (n: XNode): string => n.text + n.children.map(textOf).join("");

// ------------------------------------------------------------------ CDXML

export function isCdxml(s: string) { return /<CDXML[\s>]/.test(s); }

export function parseCdxml(text: string): ChemDoc { return parseCdxmlTree(parseXml(text), text); }

const xesc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Element tree → XML (used to write untouched ChemDraw objects back as they were). */
export function xmlOf(n: XNode): string {
  const attrs = Object.entries(n.attr).map(([k, v]) => ` ${k}="${xesc(v).replace(/\n/g, "&#10;")}"`).join("");
  const inner = xesc(n.text) + n.children.map(xmlOf).join("");
  return inner ? `<${n.tag}${attrs}>${inner}</${n.tag}>` : `<${n.tag}${attrs}/>`;
}

const r3 = (v: number) => Math.round(v * 1000);
/** Fingerprint of the entities an original CDXML object produced — if it still matches, the object is untouched. */
function cdxSig(doc: ChemDoc, o: CdxmlObject): string | null {
  const A = new Map(doc.atoms.map((a) => [a.id, a])), B = new Map(doc.bonds.map((b) => [b.id, b]));
  const T = new Map(doc.texts.map((t) => [t.id, t])), R = new Map(doc.arrows.map((r) => [r.id, r])), P = new Map(doc.pluses.map((p) => [p.id, p]));
  const S = new Map((doc.shapes ?? []).map((h) => [h.id, h]));
  const out: string[] = [];
  for (const id of o.atoms ?? []) { const a = A.get(id); if (!a) return null; out.push(`a${id}:${a.el}|${a.charge}|${a.isotope ?? ""}|${a.label ?? ""}|${a.hCount ?? ""}|${a.radical ?? ""}|${r3(a.x)},${r3(a.y)}`); }
  for (const id of o.bonds ?? []) { const b = B.get(id); if (!b) return null; out.push(`b${id}:${b.a}-${b.b}|${b.order}|${b.stereo}|${b.dbl ?? ""}`); }
  for (const id of o.texts ?? []) { const t = T.get(id); if (!t) return null; out.push(`t${id}:${t.text}|${r3(t.x)},${r3(t.y)}|${t.size ?? ""}|${t.bold ?? ""}`); }
  for (const id of o.arrows ?? []) { const r = R.get(id); if (!r) return null; out.push(`r${id}:${r3(r.x1)},${r3(r.y1)},${r3(r.x2)},${r3(r.y2)}|${r.kind}|${r.nogo ?? ""}`); }
  for (const id of o.pluses ?? []) { const p = P.get(id); if (!p) return null; out.push(`p${id}:${r3(p.x)},${r3(p.y)}`); }
  for (const id of o.shapes ?? []) { const h = S.get(id); if (!h) return null; out.push(`s${id}:${h.kind}|${r3(h.x1)},${r3(h.y1)},${r3(h.x2)},${r3(h.y2)}`); }
  return out.join(";");
}

/** Deuterium/tritium formula labels (CD3, OCD3, ND2…) → heavy atoms + explicit isotopic H. */
export function isotopeLabel(label: string) {
  const s = label.replace(/[+\-−•·\s]/g, "");
  if (!/[DT]/.test(s) || !/^(?:[A-Z][a-z]?\d*)+$/.test(s)) return null;
  const toks = [...s.matchAll(/([A-Z][a-z]?)(\d*)/g)].map((m) => ({ el: m[1], n: m[2] ? parseInt(m[2]) : 1 }));
  const heavy: Array<{ el: string; H: number; D: number; T: number }> = [];
  const lead = { H: 0, D: 0, T: 0 };
  for (const t of toks) {
    if (t.el === "H" || t.el === "D" || t.el === "T") { const tgt = heavy.length ? heavy[heavy.length - 1] : lead; tgt[t.el] += t.n; continue; }
    if (!ELEMENTS.includes(t.el) || t.n !== 1) return null;
    heavy.push({ el: t.el, H: 0, D: 0, T: 0 });
  }
  if (!heavy.length || heavy.length > 3) return null;
  const reversed = lead.H + lead.D + lead.T > 0;
  if (reversed) { heavy[0].H += lead.H; heavy[0].D += lead.D; heavy[0].T += lead.T; }
  return { heavy, attach: reversed ? heavy.length - 1 : 0, reversed };
}

/** Element symbols that are never used as placeholders (unlike Y, W, V, U or Ar). */
const ELEMENT_LABEL = new Set("H F Cl Br I Li Na K Cs Mg Zn Cu Ag Au Ni Pd Pt Co Rh Ir Fe Ru Os Mn Re Cr Mo Ti Zr Sc Al Sn Hg Sm Yb Ce In Bi".split(" "));
const NICK_TYPES = new Set(["Nickname", "Fragment", "GenericNickname", "Unspecified", "Anonymous", "Formula", "ElementList", "ElementListNickname", "AnonymousAlternativeGroup", "NamedAlternativeGroup", "MultiAttachment", "VariableAttachment", "LinkNode"]);

/** Read a CDXML element tree (also produced by the binary CDX reader). With the source text, remember the file for faithful saving. */
export function parseCdxmlTree(root: XNode, sourceText?: string): ChemDoc {
  let cd: XNode | null = null;
  walk(root, (x) => { if (!cd && x.tag === "CDXML") cd = x; });
  if (!cd) throw new Error("Not a CDXML document");
  const CD = cd as XNode;
  const A = CD.attr;
  const num = (v: string | undefined, d: number) => { const x = parseFloat(v ?? ""); return Number.isFinite(x) ? x : d; };

  // ---- colour and font tables (colour 0 = black, 1 = white, table entries from 2)
  const colors: string[] = ["#000000", "#ffffff"];
  const ct = CD.children.find((c) => c.tag === "colortable");
  const hex = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  if (ct) for (const c of ct.children.filter((k) => k.tag === "color")) colors.push(`#${hex(num(c.attr.r, 0))}${hex(num(c.attr.g, 0))}${hex(num(c.attr.b, 0))}`);
  else colors.push("#ffffff", "#000000");
  const colorOf = (v: string | undefined): string | undefined => {
    if (v === undefined || v === "") return undefined;
    const c = colors[parseInt(v)];
    return !c || c === "#000000" ? undefined : c; // black follows the theme ink
  };
  const fonts = new Map<string, string>();
  const ft = CD.children.find((c) => c.tag === "fonttable");
  if (ft) for (const f of ft.children.filter((k) => k.tag === "font")) fonts.set(f.attr.id, f.attr.name);

  // ---- coordinate unit: the real (median) bond length, so drawings made with another style keep their look
  const lens: number[] = [];
  const P = (s: string | undefined) => (s ?? "0 0").trim().split(/\s+/).map(Number);
  walk(CD, (x) => {
    if (x.tag !== "fragment") return;
    const pos = new Map<string, number[]>();
    for (const n of x.children) if (n.tag === "n" && n.attr.p) pos.set(n.attr.id, P(n.attr.p));
    for (const b of x.children) if (b.tag === "b") { const p = pos.get(b.attr.B), q = pos.get(b.attr.E); if (p && q) lens.push(Math.hypot(p[0] - q[0], p[1] - q[1])); }
  });
  lens.sort((a, b) => a - b);
  const docBL = num(A.BondLength, 14.4) || 14.4;
  const med = lens.length ? lens[Math.floor(lens.length / 2)] : docBL;
  // the document's BondLength wins when a fair share of the bonds really have it (edited drawings mix lengths)
  const atDoc = lens.filter((l) => Math.abs(l - docBL) / docBL <= 0.03).length;
  const bl = med > 1 && Math.abs(med - docBL) / docBL > 0.03 && atDoc < lens.length / 4 ? med : docBL;

  const fromChemEdit = /ChemEdit/.test(A.CreationProgram ?? "");
  const doc = emptyDoc();
  doc.style = {
    bondLength: bl,
    lineWidth: num(A.LineWidth, 0.6), boldWidth: num(A.BoldWidth, 2), hashSpacing: num(A.HashSpacing, 2.5),
    marginWidth: num(A.MarginWidth, 1.6), bondSpacing: num(A.BondSpacing, 18),
    labelSize: num(A.LabelSize, 10), captionSize: num(A.CaptionSize, 10),
    labelFont: fonts.get(A.LabelFont ?? ""), captionFont: fonts.get(A.CaptionFont ?? ""),
  };
  // ChemDraw scales bond spacing with the bond, but line widths/fonts stay in points
  const shapes: Shape[] = [];
  doc.shapes = shapes;
  const idMap = new Map<string, number>();
  const pt = (s: string | undefined) => { const v = P(s); return { x: (v[0] || 0) / bl, y: (v[1] || 0) / bl }; };
  const runColor = (t: XNode | undefined) => {
    if (!t) return undefined;
    if (t.attr.color) return colorOf(t.attr.color);
    const s = t.children.find((c) => c.tag === "s" && c.attr.color);
    return s ? colorOf(s.attr.color) : undefined;
  };

  // style attributes can be set on any object and are inherited by everything inside it
  const parentOf = new Map<XNode, XNode | null>();
  walk(CD, (x, p) => parentOf.set(x, p));
  const inherited = (x: XNode, key: string): number | undefined => {
    for (let n: XNode | null | undefined = x; n && n !== CD; n = parentOf.get(n)) {
      const v = parseFloat(n.attr[key] ?? "");
      if (Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const bondMap = new Map<string, number>();
  const readFragment = (frag: XNode) => {
    for (const n of frag.children.filter((c) => c.tag === "n")) {
      const type = n.attr.NodeType ?? "Element";
      if (type === "ExternalConnectionPoint") continue;
      const p = pt(n.attr.p);
      const z = parseInt(n.attr.Element ?? "6");
      const label = n.children.find((c) => c.tag === "t");
      const txt = label ? textOf(label).replace(/\s+/g, " ").trim() : "";
      const just = label ? (label.attr.LabelJustification ?? label.attr.Justification ?? label.attr.LabelAlignment ?? "") : "";
      const right = just === "Right";
      const color = runColor(label) ?? colorOf(n.attr.color);
      const iso = txt ? isotopeLabel(txt) : null;
      if (iso) {
        const ids: number[] = [];
        iso.heavy.forEach((h, k) => {
          const at = addAtom(doc, h.el, p.x + k * 0.9 * (iso.reversed ? -1 : 1), p.y, {});
          ids.push(at.id);
          if (k) addBond(doc, ids[k - 1], at.id, 1, 0);
          let j = 0;
          for (const [mass, cnt] of [[1, h.H], [2, h.D], [3, h.T]] as const) for (let q = 0; q < cnt; q++, j++) {
            const ang = (j * 2 * Math.PI) / Math.max(3, h.H + h.D + h.T) + 0.5;
            const H = addAtom(doc, "H", at.x + 0.6 * Math.cos(ang), at.y + 0.6 * Math.sin(ang), {});
            if (mass > 1) H.isotope = mass;
            addBond(doc, at.id, H.id, 1, 0);
          }
        });
        idMap.set(n.attr.id, ids[iso.attach]);
        continue;
      }
      let a;
      if (NICK_TYPES.has(type)) {
        const t = txt || (n.attr.GenericNickname ?? "R");
        a = addAtom(doc, "*", p.x, p.y, { label: t, labelFixed: !!txt });
        if (right) a.labelSide = "r";
        // ChemDraw also stores plain “Cl”, “H” or “Pd” this way (e.g. in pasted drawings); without this they would be
        // missing from the formula. The label itself stays, so the file is written back unchanged.
        const ex = lookupAbbreviation(t) ?? (ELEMENT_LABEL.has(t) ? `[${t}]` : null);
        if (ex) a.expand = ex;
      } else {
        a = addAtom(doc, ELEMENTS[z - 1] ?? "C", p.x, p.y, { charge: parseInt(n.attr.Charge ?? "0") || 0 });
        if (n.attr.Isotope) a.isotope = parseInt(n.attr.Isotope);
        if (n.attr.NumHydrogens !== undefined) a.hCount = parseInt(n.attr.NumHydrogens);
        if (n.attr.Radical && n.attr.Radical !== "None") a.radical = 1;
        if (label && a.el === "C") a.showLabel = true;
        // H written before the element (HO, H2N) or right-justified label → hydrogens on the left
        if (right || (txt.length > 1 && a.el !== "H" && /^H/.test(txt))) a.labelSide = "r";
        else if (label && just === "Left") a.labelSide = "l";
      }
      if (color) a.color = color;
      const hl = colorOf(n.attr.highlightColor) ?? (n.attr.highlightColor === "0" ? "#000000" : undefined);
      if (hl) a.highlight = hl;
      // H above / below the element (ChemDraw LabelAlignment Above/Below draws it as a two-line label)
      const vAlign = label ? (label.attr.LabelAlignment ?? just) : "";
      if (vAlign === "Above") a.labelSide = "u"; else if (vAlign === "Below") a.labelSide = "d";
      // keep ChemDraw's own label text and placement (one line, horizontal justification)
      if (label && label.attr.p && !/Above|Below/.test(vAlign)) {
        const r = cdRuns(label);
        // ChemDraw shows a right-justified group label reversed (CF3 → F3C, CO2Me → MeO2C)
        if (right && (type === "Fragment" || type === "Nickname" || (type === "Unspecified" && n.children.some((c) => c.tag === "fragment"))) && r.chunks.filter((c) => c.t.trim()).length === 1 && /^([A-Z][a-z]?\d*){2,}$/.test(r.plain.trim()) && !isReversedLabel(r.plain.trim())) {
          const rev = (r.plain.trim().match(/[A-Z][a-z]?\d*/g) ?? []).reverse().join("");
          const ch = r.chunks.find((c) => c.t.trim())!;
          r.rich = (ch.face & 96) === 96 ? rev.replace(/([A-Za-z)\]])(\d+)/g, "$1<sub>$2</sub>") : rev;
          r.plain = rev;
        }
        if (r.plain.trim() && !r.plain.includes("\n")) {
          const lp = pt(label.attr.p);
          // ChemDraw gives the right end of a right-justified label; other programs give its left end, clearly left of the atom
          const align = just === "Right" && lp.x < p.x - (0.5 * (r.size ?? 10)) / bl ? "left" : just === "Right" ? "right" : just === "Center" ? "center" : "left";
          a.cdLabel = { text: r.rich, dx: lp.x - p.x, dy: lp.y - p.y, align, ...(r.size ? { size: r.size } : {}), ...(r.allBold ? { bold: true } : {}), ...(r.allItalic ? { italic: true } : {}) };
          if (a.el !== "*" && isMetalEl(a)) { const ox = oxidOf(r.rich); if (ox) a.oxid = ox; }
          const bbx = label.attr.BoundingBox ? P(label.attr.BoundingBox) : null;
          if (bbx && bbx.length >= 4 && bbx.every(Number.isFinite)) a.cdLabel.box = [bbx[0] / bl - p.x, bbx[1] / bl - p.y, bbx[2] / bl - p.x, bbx[3] / bl - p.y];
        }
      }
      idMap.set(n.attr.id, a.id);
    }
    for (const b of frag.children.filter((c) => c.tag === "b")) {
      const A0 = idMap.get(b.attr.B), B0 = idMap.get(b.attr.E);
      if (A0 === undefined || B0 === undefined) continue;
      const o = (b.attr.Order ?? "1").trim();
      // an aromatic bond drawn with a dashed (or other styled) second line is a fixed double bond picture
      const styled2 = o === "1.5" && /^(Dash|DashDot|Hash|Dot|Bold)$/.test(b.attr.Display2 ?? "");
      const order = o === "2" || styled2 ? 2 : o === "3" ? 3 : o === "1.5" ? 4 : 1;
      const disp = b.attr.Display ?? "";
      let st: BondStereo = 0, from = A0, to = B0, look: BondDisplay | undefined;
      if (/End$/.test(disp)) { from = B0; to = A0; }
      if (/^Wedge(Begin|End)$/.test(disp)) st = 1;
      else if (/^WedgedHash/.test(disp)) st = 6;
      else if (/^HollowWedge/.test(disp)) { st = 1; look = "hollow"; }
      else if (/^Wavy/.test(disp)) st = 4;
      else if (disp === "Bold") look = "bold";
      else if (disp === "Dash" || disp === "DashDot") look = "dash";
      else if (disp === "Hash") look = "hash";
      else if (disp === "Dot") look = "dot";
      if (o === "dative") look = "dative";
      else if (o === "hydrogen" || o === "0.5") look = "hbond";
      const bd = addBond(doc, from, to, order === 4 ? 4 : order, st);
      if (!bd) continue;
      bondMap.set(b.attr.id, bd.id);
      if (look) bd.disp = look;
      const bhl = colorOf(b.attr.highlightColor);
      if (bhl) bd.highlight = bhl;
      const d2 = b.attr.Display2 ?? "";
      if (order === 2 && d2) bd.disp2 = d2 === "Bold" ? "bold" : d2 === "Dash" || d2 === "DashDot" ? "dash" : d2 === "Hash" ? "hash" : d2 === "Dot" ? "dot" : undefined;
      const bc = colorOf(b.attr.color);
      if (bc) bd.color = bc;
      // object-level style (ChemDraw writes it on the bond or an enclosing fragment/group when it differs from the document)
      const sp = inherited(b, "BondSpacing"), lw = inherited(b, "LineWidth");
      if (sp !== undefined && Math.abs(sp - doc.style!.bondSpacing) > 0.5) bd.cdSpacing = sp / 100;
      if (lw !== undefined && Math.abs(lw - doc.style!.lineWidth) > 0.01) bd.cdLine = lw;
      // DoublePosition: Right/Left seen from the begin atom towards the end atom (page coordinates, y down)
      const dp = b.attr.DoublePosition;
      if (dp) {
        let side: DoublePos = dp === "Center" ? 2 : dp === "Right" ? 1 : -1;
        if (side !== 2 && from !== A0) side = (-side) as DoublePos; // bond stored reversed (…End wedges)
        bd.dbl = side;
      }
    }
    readAreas(frag);
  };

  /** ChemDraw "ColoredMolecularArea": a filled region (a ring) behind the bonds listed in BasisObjects. */
  const readAreas = (frag: XNode) => {
    for (const x of frag.children.filter((c) => c.tag === "ColoredMolecularArea")) {
      const color = colors[parseInt(x.attr.bgcolor ?? x.attr.color ?? "")];
      const bonds = (x.attr.BasisObjects ?? "").trim().split(/\s+/).map((id) => bondMap.get(id)).filter((v): v is number => v !== undefined);
      if (color && bonds.length >= 3) (doc.areas ??= []).push({ bonds, color });
    }
  };

  /** <t> runs → rich text with <sub>/<sup>/<b>/<i> (face bits: 1 bold, 2 italic, 32 sub, 64 sup, 96 formula). */
  const cdRuns = (x: XNode, breaks = false) => {
    const runs = x.children.filter((c) => c.tag === "s");
    const chunks: Array<{ t: string; face: number; c?: string }> = [];
    let size = 0, font: string | undefined;
    const own = x.attr.color ?? (parentOf.get(x)?.tag === "n" ? parentOf.get(x)!.attr.color : undefined);
    if (runs.length) {
      // a run without its own colour is drawn black by ChemDraw, whatever colour the <t> has
      for (const s of runs) {
        const t = textOf(s).replace(/\r\n?/g, "\n");
        if (!t) continue;
        chunks.push({ t, face: parseInt(s.attr.face ?? "0") || 0, c: colorOf(s.attr.color) });
        size = size || num(s.attr.size, 0);
        font = font ?? fonts.get(s.attr.font ?? "");
      }
    } else chunks.push({ t: textOf(x).replace(/\r\n?/g, "\n"), face: parseInt(x.attr.LabelFace ?? "0") || 0, c: colorOf(own) });
    // LineStarts: where ChemDraw ends each line (character offsets), also for lines it wrapped itself (WordWrapWidth)
    if (breaks) {
      const ends = new Set((x.attr.LineStarts ?? "").trim().split(/\s+/).map(Number).filter((v) => v > 0));
      // offsets count UTF-8 bytes (° is 2), not characters
      const bytes = (ch: string) => { const c = ch.codePointAt(0) ?? 0; return c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; };
      const chars = chunks.flatMap((c) => [...c.t]);
      const total = chars.reduce((n, ch) => n + bytes(ch), 0);
      // LineStarts are often left over from an earlier version of the text: ChemDraw only keeps
      // them when they still end at the text's end and agree with every typed line break
      {
        let o = 0;
        const nl: number[] = [];
        for (const ch of chars) { o += bytes(ch); if (ch === "\n") nl.push(o); }
        if (ends.size && (Math.max(...ends) !== total || nl.some((v) => !ends.has(v)))) ends.clear();
      }
      let off = 0, k = 0;
      for (const c of chunks) {
        let out = "";
        for (const ch of c.t) {
          off += bytes(ch); k++;
          if (ends.has(off) && off < total && ch !== "\n" && chars[k] !== "\n") out += ch === " " ? "\n" : ch + "\n";
          else out += ch;
        }
        c.t = out;
      }
    }
    const plain = chunks.map((c) => c.t).join("");
    const visible = chunks.filter((c) => c.t.trim());
    const allBold = visible.length > 0 && visible.every((c) => c.face & 1), allItalic = visible.length > 0 && visible.every((c) => c.face & 2);
    // one colour for the whole text, or per-run colours when they differ (black text with a blue line)
    const color = visible.length && visible.every((c) => c.c === visible[0].c) ? visible[0].c : undefined;
    const mixed = visible.some((c) => c.c !== visible[0]?.c);
    const rich = chunks.map(({ t, face, c }, k) => {
      let out = t;
      // a formula run that is only a count continues the formula before it (Cl + "2" → Cl₂)
      if ((face & 96) === 96 && /^\d+\s*$/.test(t) && k > 0 && /[A-Za-z)\]]$/.test(chunks[k - 1].t)) out = t.replace(/\d+/, "<sub>$&</sub>");
      else if ((face & 96) === 96) {
        // leading digits continue the formula of the run before (LiClO + "4 (0.29 M)" → LiClO₄)
        const lead = k > 0 && /[A-Za-z)\]]$/.test(chunks[k - 1].t) ? /^\d+/.exec(out)?.[0] ?? "" : "";
        out = (lead ? `<sub>${lead}</sub>` : "") + out.slice(lead.length).replace(/([A-Za-z)\]])(\d+)/g, "$1<sub>$2</sub>").replace(/([A-Za-z)\]\d>])(\d*[+\-−]+)$/, "$1<sup>$2</sup>");
      }
      else if (face & 32) out = `<sub>${out}</sub>`;
      else if (face & 64) out = `<sup>${out}</sup>`;
      if (face & 2 && !allItalic) out = `<i>${out}</i>`;
      if (face & 1 && !allBold) out = `<b>${out}</b>`;
      if (mixed && c) out = out.split("\n").map((ln) => (ln ? `<font color="${c}">${ln}</font>` : ln)).join("\n");
      return out;
    }).join("").replace(/^\n+|\n+$/g, "");
    return { chunks, plain, rich, size, font, color, allBold, allItalic };
  };

  /** Is a text inside an <objecttag> drawn by ChemDraw? Bracket repeat labels (n, m, x) are,
   *  even when marked invisible; the bracket's internal usage tag ("1" at y = 0) is not. */
  const objTagShown = (tag: XNode, t: XNode) => {
    if (!t.attr.p) return false;
    if (tag.attr.Name === "bracketusage") return false;
    if (tag.attr.Name === "parameterizedBracketLabel") return true;
    return tag.attr.Visible !== "no" && t.attr.Visible !== "no";
  };

  const readText = (x: XNode) => {
    const lhAttr = x.attr.LineHeight ?? x.attr.CaptionLineHeight ?? "auto";
    const variable = lhAttr === "variable";
    const r0 = cdRuns(x, true);
    const { plain, size, font, color, allBold, allItalic } = r0;
    // "variable" line height: an empty line takes no room
    const rich = variable ? r0.rich.replace(/\n(\s*\n)+/g, "\n") : r0.rich;
    if (!plain.trim()) return;
    if (plain.trim() === "+" && !x.children.some((c) => c.tag === "s" && /[1-9]/.test(c.attr.face ?? ""))) {
      const p = x.attr.BoundingBox ? P(x.attr.BoundingBox) : null;
      const q = pt(x.attr.p), fs0 = (size || doc.style!.captionSize) / bl;
      doc.pluses.push({ id: newId(doc), x: p && p.length >= 4 ? (p[0] + p[2]) / 2 / bl : q.x + 0.3 * fs0, y: p && p.length >= 4 ? (p[1] + p[3]) / 2 / bl : q.y - 0.35 * fs0 });
      return;
    }
    const sz = size || doc.style!.captionSize;
    const fs = sz / bl; // font size in bond units
    const lines = rich.split("\n").length;
    const lhPt = parseFloat(lhAttr);
    const lhF = Number.isFinite(lhPt) && lhPt > 0 ? lhPt / sz : variable ? 1.06 : 1.2;
    const just = x.attr.Justification ?? x.attr.CaptionJustification ?? "Left";
    const align: TextItem["align"] = just === "Center" ? "center" : just === "Right" ? "right" : "left";
    const bb = x.attr.BoundingBox ? P(x.attr.BoundingBox) : null;
    let tx: number, ty: number;
    if (x.attr.p) {
      const p = pt(x.attr.p); // baseline of the first line, at the justification point
      tx = p.x; ty = p.y - 0.35 * fs + ((lines - 1) * fs * lhF) / 2;
    } else if (bb && bb.length >= 4) {
      tx = (align === "left" ? bb[0] : align === "right" ? bb[2] : (bb[0] + bb[2]) / 2) / bl; ty = (bb[1] + bb[3]) / 2 / bl;
    } else return;
    const item: TextItem = { id: newId(doc), x: tx, y: ty, text: rich, rich: true, noAuto: true, align, size: sz, ...(lhF !== 1.2 ? { lineHeight: lhF } : {}) };
    if (allBold) item.bold = true;
    if (allItalic) item.italic = true;
    if (color) item.color = color;
    if (font) item.font = font;
    // RotationAngle is in 1/65536 degree, clockwise on the page, about the text's anchor point
    const rot = num(x.attr.RotationAngle, 0) / 65536;
    if (rot && Math.abs(rot % 360) > 0.01) item.rotate = rot;
    doc.texts.push(item);
  };

  const arrowFrom = (x: XNode) => {
    const h = pt(x.attr.Head3D), t = pt(x.attr.Tail3D);
    const head = (x.attr.ArrowheadHead ?? "None");
    const tail = (x.attr.ArrowheadTail ?? "None");
    const conv = (v: string): ArrowHead => v === "Full" ? "full" : v === "HalfLeft" ? "half-left" : v === "HalfRight" ? "half-right" : "none";
    const type = x.attr.ArrowheadType ?? "Solid";
    const shaft = num(x.attr.ArrowShaftSpacing, 0);
    let kind: ArrowKind = "forward";
    if (shaft > 0 && type === "Hollow") kind = "retro";
    else if (x.attr.NoGo === "Retro") kind = "retro";
    else if (shaft > 0 && head.startsWith("Half") && tail.startsWith("Half")) kind = "equilibrium";
    else if (head === "Full" && tail === "Full") kind = "resonance";
    if (x.attr.LineType === "Dashed" && kind === "forward") kind = "dashed";
    const ar: Arrow = { id: newId(doc), x1: t.x, y1: t.y, x2: h.x, y2: h.y, kind, head: conv(head), tail: conv(tail) };
    ar.headType = type === "Hollow" ? "hollow" : type === "Angle" ? "angle" : "solid";
    if (x.attr.HeadSize) ar.headLen = num(x.attr.HeadSize, 1000) / 100;
    if (x.attr.HeadCenterSize) ar.headCenter = num(x.attr.HeadCenterSize, 875) / 100;
    if (x.attr.HeadWidth) ar.headWidth = num(x.attr.HeadWidth, 250) / 100;
    if (x.attr.LineType === "Bold") ar.line = "bold";
    else if (x.attr.LineType === "Dashed") ar.line = "dashed";
    if (x.attr.NoGo === "Cross") ar.nogo = "cross"; else if (x.attr.NoGo === "Hash") ar.nogo = "hash";
    const col = colorOf(x.attr.color);
    if (col) ar.color = col;
    // arcs: Center3D + AngularSize
    const ang = num(x.attr.AngularSize, 0);
    if (x.attr.Center3D && Math.abs(ang) > 0.5) {
      const c = pt(x.attr.Center3D);
      const r = Math.hypot(t.x - c.x, t.y - c.y);
      const a0 = Math.atan2(t.y - c.y, t.x - c.x), th = (Math.abs(ang) * Math.PI) / 180;
      let best = 1, err = Infinity;
      for (const dir of [1, -1]) {
        const e = Math.hypot(c.x + r * Math.cos(a0 + dir * th) - h.x, c.y + r * Math.sin(a0 + dir * th) - h.y);
        if (e < err) { err = e; best = dir; }
      }
      const mx = c.x + r * Math.cos(a0 + (best * th) / 2), my = c.y + r * Math.sin(a0 + (best * th) / 2);
      const L = Math.hypot(h.x - t.x, h.y - t.y) || 1;
      const px = -(h.y - t.y) / L, py = (h.x - t.x) / L;
      const bend = (mx - (t.x + h.x) / 2) * px + (my - (t.y + h.y) / 2) * py;
      if (Math.abs(bend) > 1e-3) ar.bend = bend;
    }
    doc.arrows.push(ar);
  };

  const zOf = (x: XNode) => { const v = parseInt(x.attr.Z ?? ""); return Number.isFinite(v) ? v : undefined; };
  const readGraphic = (x: XNode, parent: XNode | null) => {
    const bb = (x.attr.BoundingBox ?? "").trim().split(/\s+/).map(Number);
    if (bb.length < 4 || bb.some((v) => !Number.isFinite(v))) return;
    const [x1, y1, x2, y2] = bb.map((v) => v / bl);
    const gt = x.attr.GraphicType ?? "";
    const color = colorOf(x.attr.color);
    if (gt === "Line" && x.attr.ArrowType && !hasArrowSibling(parent, x)) {
      // older CDXML: BoundingBox = head(x,y) tail(x,y)
      const at = x.attr.ArrowType;
      doc.arrows.push({ id: newId(doc), x1: x2, y1: y2, x2: x1, y2: y1, kind: /Equilibrium/.test(at) ? "equilibrium" : /Resonance/.test(at) ? "resonance" : at === "RetroSynthetic" ? "retro" : "forward", ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Line" && !x.attr.ArrowType) {
      const lt = x.attr.LineType ?? "";
      shapes.push({ id: newId(doc), kind: "line", x1, y1, x2, y2, dashed: /Dashed/.test(lt), bold: /Bold/.test(lt), ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Rectangle") {
      const rt = x.attr.RectangleType ?? "";
      const cr = num(x.attr.CornerRadius, NaN);
      shapes.push({ id: newId(doc), kind: "rect", x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2), rounded: /RoundEdge/.test(rt), dashed: /Dashed/.test(rt), bold: /Bold/.test(rt), shadow: /Shadow/.test(rt), filled: /Filled|Shaded/.test(rt), ...(/Filled/.test(rt) ? { solid: true } : {}), ...(Number.isFinite(cr) && /RoundEdge/.test(rt) ? { corner: cr / 256 / bl } : {}), ...(zOf(x) !== undefined ? { z: zOf(x) } : {}), ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Orbital" && x.attr.Center3D && x.attr.MajorAxisEnd3D && /Filled|Shaded/.test((x.attr.OrbitalType ?? "") + (x.attr.OvalType ?? ""))) {
      // filled s orbital: ChemDraw users draw dots with it
      const c = pt(x.attr.Center3D), m = pt(x.attr.MajorAxisEnd3D);
      const r = Math.hypot(m.x - c.x, m.y - c.y);
      if (r > 0) shapes.push({ id: newId(doc), kind: "oval", x1: c.x - r, y1: c.y - r, x2: c.x + r, y2: c.y + r, filled: true, solid: true, ...(zOf(x) !== undefined ? { z: zOf(x) } : {}), ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Oval") {
      const ot = x.attr.OvalType ?? "";
      let r = { x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2) };
      if (x.attr.Center3D && x.attr.MajorAxisEnd3D) {
        const c = pt(x.attr.Center3D), m = pt(x.attr.MajorAxisEnd3D), n = x.attr.MinorAxisEnd3D ? pt(x.attr.MinorAxisEnd3D) : m;
        const rx = Math.max(Math.abs(m.x - c.x), Math.abs(n.x - c.x)), ry = Math.max(Math.abs(m.y - c.y), Math.abs(n.y - c.y));
        if (rx > 0 && ry > 0) r = { x1: c.x - rx, y1: c.y - ry, x2: c.x + rx, y2: c.y + ry };
        else if (rx > 0 || ry > 0) { const rr = Math.max(rx, ry, Math.hypot(m.x - c.x, m.y - c.y)); r = { x1: c.x - rr, y1: c.y - rr, x2: c.x + rr, y2: c.y + rr }; }
      }
      shapes.push({ id: newId(doc), kind: "oval", ...r, dashed: /Dashed/.test(ot), bold: /Bold/.test(ot), filled: /Filled|Shaded/.test(ot), ...(/Filled/.test(ot) ? { solid: true } : {}), ...(zOf(x) !== undefined ? { z: zOf(x) } : {}), ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Bracket") {
      const t = x.attr.BracketType ?? "RoundPair";
      const sub = /Square/.test(t) ? "square" : /Curly/.test(t) ? "curly" : "round";
      shapes.push({ id: newId(doc), kind: "bracket", sub, pair: /Pair$/.test(t) || !x.attr.BracketType, x1, y1, x2, y2, ...(color ? { color } : {}) });
      return;
    }
    if (gt === "Symbol") {
      const st = x.attr.SymbolType ?? "";
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
      if (st === "Plus" && fromChemEdit && !doc.atoms.some((a) => a.charge && Math.hypot(a.x - cx, a.y - cy) < 0.75)) { doc.pluses.push({ id: newId(doc), x: cx, y: cy }); return; }
      const map: Record<string, string> = { Plus: "plus", Minus: "minus", CirclePlus: "circleplus", CircleMinus: "circleminus", Radical: "radical", RadicalCation: "radicalcation", RadicalAnion: "radicalanion", LonePair: "lonepair", Electron: "radical", Dagger: "dagger", DoubleDagger: "ddagger" };
      const sym = map[st];
      if (!sym) return;
      // a charge symbol belongs to the nearest atom with that charge sign: remember where ChemDraw put it
      if (/plus|minus/.test(sym)) {
        const sign = /plus/.test(sym) ? 1 : -1;
        let best: (typeof doc.atoms)[number] | null = null, bd = 1.1;
        for (const a of doc.atoms) { const d = Math.hypot(a.x - cx, a.y - cy); if (a.charge && Math.sign(a.charge) === sign && d < bd && !a.chargeMark) { bd = d; best = a; } }
        if (best) { best.chargeMark = { dx: cx - best.x, dy: cy - best.y, r: Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) / 2, ...(/circle/.test(sym) ? { circled: true } : {}) }; return; }
      }
      if (sym === "radical") {
        const near = doc.atoms.find((a) => a.radical && Math.hypot(a.x - cx, a.y - cy) < 1);
        if (near) near.radicalMark = true;
      }
      shapes.push({ id: newId(doc), kind: "symbol", sub: sym, x1, y1, x2, y2, ...(color ? { color } : {}) });
    }
  };

  /** Pictures pasted into ChemDraw are stored as Windows metafiles; show the bitmap inside one. */
  const readEmbedded = (x: XNode) => {
    const bb = x.attr.BoundingBox ? P(x.attr.BoundingBox) : null;
    const hex = x.attr.WindowsMetafile;
    if (!bb || bb.length < 4 || !hex) return;
    const href = wmfBitmap(hex);
    if (!href) return;
    (doc.images ??= []).push({ x1: bb[0] / bl, y1: bb[1] / bl, x2: bb[2] / bl, y2: bb[3] / bl, href, ...(zOf(x) !== undefined ? { z: zOf(x) } : {}) });
  };

  // fragments first (charge symbols check atoms), then everything else in document order
  const readRest = (x: XNode, parent: XNode | null) => {
    if (!parent) return;
    if (x.tag === "t" && parent.tag !== "n" && (parent.tag !== "objecttag" || objTagShown(parent, x))) readText(x);
    else if (x.tag === "arrow" && x.attr.Head3D && x.attr.Tail3D) arrowFrom(x);
    else if (x.tag === "graphic") readGraphic(x, parent);
    else if (x.tag === "embeddedobject") readEmbedded(x);
    else if (x.tag === "page" && parent.tag === "table") {
      // table cell: ChemDraw draws its grid line
      const b = P(x.attr.BoundsInParent ?? "");
      if (b.length >= 4 && b.every(Number.isFinite)) shapes.push({ id: newId(doc), kind: "rect", x1: b[0] / bl, y1: b[1] / bl, x2: b[2] / bl, y2: b[3] / bl, ...(colorOf(parent.attr.color) ? { color: colorOf(parent.attr.color) } : {}) });
    }
  };
  const readFrags = (x: XNode, parent: XNode | null) => { if (x.tag === "fragment" && parent && parent.tag !== "n") readFragment(x); };
  const finish = () => {
    if (!shapes.length) delete doc.shapes;
    const arom = new Set<number>();
    for (const b of doc.bonds) if (b.order === 4) { arom.add(b.a); arom.add(b.b); }
    if (arom.size) kekulize(doc, buildGraph(doc), arom);
  };
  // table cells are <page> objects inside a <table>; only the document's own pages count here
  const inTable = (x: XNode) => { for (let q = parentOf.get(x); q; q = parentOf.get(q)) if (q.tag === "table") return true; return false; };
  const pages: XNode[] = [];
  walk(CD, (x) => { if (x.tag === "page" && !inTable(x)) pages.push(x); });
  const src = sourceText?.replace(/^\uFEFF/, "");
  const open = src ? /<page\b[^>]*>/.exec(src) : null;
  const origXml = new Map<XNode, string>();
  if (pages.length === 1) for (const c of pages[0].children) origXml.set(c, xmlOf(c));
  placeTableCells(CD);
  if (src && open && pages.length === 1 && src.lastIndexOf("</page>") > open.index) {
    // faithful mode: import page object by page object and remember each one's XML, so saving
    // writes everything you did not edit back exactly as ChemDraw wrote it
    const page = pages[0];
    let maxId = 0;
    walk(CD, (x) => { const v = parseInt(x.attr.id ?? ""); if (v > maxId) maxId = v; });
    const ids = <T extends { id: number }>(arr: T[], from: number) => arr.slice(from).map((e) => e.id);
    const frags = page.children.map((c) => {
      const a0 = doc.atoms.length, b0 = doc.bonds.length;
      walk(c, readFrags, page);
      return { atoms: ids(doc.atoms, a0), bonds: ids(doc.bonds, b0) };
    });
    const rest = page.children.map((c) => {
      const t0 = doc.texts.length, r0 = doc.arrows.length, p0 = doc.pluses.length, s0 = shapes.length;
      walk(c, readRest, page);
      return { texts: ids(doc.texts, t0), arrows: ids(doc.arrows, r0), pluses: ids(doc.pluses, p0), shapes: ids(shapes, s0) };
    });
    finish();
    const objects = page.children.map((c, i): CdxmlObject => {
      const xml = origXml.get(c) ?? xmlOf(c);
      const ents = { ...frags[i], ...rest[i] };
      if (Object.values(ents).every((v) => !v.length)) {
        if (c.tag === "scheme") return { kind: "scheme", xml };
        if (c.tag === "graphic" && c.attr.SupersededBy) return { kind: "superseded", xml, ref: c.attr.SupersededBy };
        return { kind: "raw", xml };
      }
      const o: CdxmlObject = { kind: "tracked", xml, origId: c.attr.id, ...ents };
      o.sig = cdxSig(doc, o) ?? "";
      return o;
    });
    doc.cdxmlSource = { head: src.slice(0, open.index), pageOpen: open[0], tail: src.slice(src.lastIndexOf("</page>")), bl, maxId, objects };
    return doc;
  }
  walk(CD, readFrags);
  walk(CD, readRest);
  finish();
  return doc;
}

/** The largest bitmap drawn by a Windows metafile (hex), as a data:image/bmp URL. */
export function wmfBitmap(hex: string): string | null {
  const n = hex.length >> 1;
  const d = new Uint8Array(n);
  for (let i = 0; i < n; i++) d[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const u16 = (o: number) => d[o] | (d[o + 1] << 8);
  const u32 = (o: number) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
  let off = u16(2) * 2, best: Uint8Array | null = null;
  while (off + 6 <= n) {
    const size = u32(off) * 2, fn = u16(off + 4);
    if (!size || off + size > n) break;
    // META_DIBSTRETCHBLT (0x0B41), META_STRETCHDIB (0x0F43), META_DIBBITBLT (0x0940): parameters, then a DIB
    const skip = fn === 0x0b41 ? 20 : fn === 0x0f43 ? 22 : fn === 0x0940 ? 16 : -1;
    if (skip >= 0 && size - 6 - skip > 40) {
      const dib = d.subarray(off + 6 + skip, off + size);
      if (u32(off + 6 + skip) === 40 && (!best || dib.length > best.length)) best = dib;
    }
    off += size;
  }
  if (!best) return null;
  const v = new DataView(best.buffer, best.byteOffset, best.length);
  const bpp = v.getUint16(14, true), used = v.getUint32(32, true);
  const colors = used || (bpp <= 8 ? 1 << bpp : 0);
  const bmp = new Uint8Array(14 + best.length);
  const h = new DataView(bmp.buffer);
  bmp[0] = 0x42; bmp[1] = 0x4d;
  h.setUint32(2, bmp.length, true);
  h.setUint32(10, 14 + 40 + colors * 4, true);
  bmp.set(best, 14);
  let bin = "";
  for (let i = 0; i < bmp.length; i += 0x8000) bin += String.fromCharCode(...bmp.subarray(i, i + 0x8000));
  const g = window as unknown as { btoa?: (s: string) => string; Buffer?: { from(b: Uint8Array): { toString(e: string): string } } };
  const b64 = g.btoa ? g.btoa(bin) : g.Buffer ? g.Buffer.from(bmp).toString("base64") : "";
  if (!b64) return null;
  return "data:image/bmp;base64," + b64;
}

const COORD_ATTRS = ["p", "BoundingBox", "Head3D", "Tail3D", "Center3D", "MajorAxisEnd3D", "MinorAxisEnd3D"];
/** Move every coordinate inside a node by (dx, dy). */
function shiftCoords(n: XNode, dx: number, dy: number) {
  for (const k of COORD_ATTRS) {
    const v = n.attr[k];
    if (!v) continue;
    const a = v.trim().split(/\s+/).map(Number);
    if (a.some((x) => !Number.isFinite(x))) continue;
    // BoundingBox: x y x y; points: x y [z]
    const out = a.map((x, i) => (k === "BoundingBox" ? (i % 2 ? x + dy : x + dx) : i === 0 ? x + dx : i === 1 ? x + dy : x));
    n.attr[k] = out.map((x) => +x.toFixed(2)).join(" ");
  }
  for (const c of n.children) shiftCoords(c, dx, dy);
}
/** Extent of the drawn points inside a node (atom positions, text anchors, boxes). */
function coordBox(n: XNode): [number, number, number, number] | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const visit = (q: XNode) => {
    for (const k of ["p", "Head3D", "Tail3D", "BoundingBox"]) {
      const v = q.attr[k];
      if (!v) continue;
      const a = v.trim().split(/\s+/).map(Number);
      const pts = k === "BoundingBox" ? [[a[0], a[1]], [a[2], a[3]]] : [[a[0], a[1]]];
      for (const [x, y] of pts) if (Number.isFinite(x) && Number.isFinite(y)) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    }
    q.children.forEach(visit);
  };
  n.children.forEach(visit);
  return Number.isFinite(x0) ? [x0, y0, x1, y1] : null;
}
/**
 * ChemDraw tables: each cell is a <page> with BoundsInParent (its box on the real page). When the
 * cell's contents are not already inside that box, they are cell-local: move them into the cell,
 * centred as ChemDraw shows them.
 */
function placeTableCells(root: XNode) {
  walk(root, (t) => {
    if (t.tag !== "table") return;
    for (const cell of t.children) {
      if (cell.tag !== "page") continue;
      const b = (cell.attr.BoundsInParent ?? "").trim().split(/\s+/).map(Number);
      if (b.length < 4 || b.some((x) => !Number.isFinite(x))) continue;
      const bx0 = Math.min(b[0], b[2]), bx1 = Math.max(b[0], b[2]), by0 = Math.min(b[1], b[3]), by1 = Math.max(b[1], b[3]);
      const cb = coordBox(cell);
      if (!cb) continue;
      const tol = 2;
      if (cb[0] >= bx0 - tol && cb[2] <= bx1 + tol && cb[1] >= by0 - tol && cb[3] <= by1 + tol) continue;
      shiftCoords(cell, (bx0 + bx1) / 2 - (cb[0] + cb[2]) / 2, (by0 + by1) / 2 - (cb[1] + cb[3]) / 2);
    }
  });
}

function hasArrowSibling(parent: XNode | null, g: XNode) {
  return !!parent?.children.some((c) => c.tag === "arrow" && (c.attr.id === g.attr.SupersededBy || g.attr.SupersededBy));
}

export function writeCdxml(src: ChemDoc): string {
  if (src.cdxmlSource) { const r = writeCdxmlFaithful(src); if (r) return r; }
  // a drawing without its own ChemDraw style is written in the default journal style (ACS 1996 unless set otherwise)
  const st = src.style ?? journalStyle();
  // colour table: 2 = white (background), 3 = black (foreground), then every colour used
  const palette = ["#ffffff", "#000000"];
  const { body } = cdxmlBody(src, { palette, BL: st.bondLength });
  const f2 = (v: number) => v.toFixed(2);
  const styleAttrs = st
    ? `BondLength="${f2(st.bondLength)}" LineWidth="${f2(st.lineWidth)}" BoldWidth="${f2(st.boldWidth)}" HashSpacing="${f2(st.hashSpacing)}" MarginWidth="${f2(st.marginWidth)}" BondSpacing="${st.bondSpacing}" LabelFont="3" LabelSize="${st.labelSize}" LabelFace="96" CaptionFont="3" CaptionSize="${st.captionSize}"`
    : `BondLength="14.40" LineWidth="0.60" BoldWidth="2" HashSpacing="2.50" MarginWidth="1.60" BondSpacing="18" LabelFont="3" LabelSize="10" LabelFace="96" CaptionFont="3" CaptionSize="10"`;
  const rgb = (h: string) => { const v = parseInt(h.slice(1), 16); return `r="${(((v >> 16) & 255) / 255).toFixed(3)}" g="${(((v >> 8) & 255) / 255).toFixed(3)}" b="${((v & 255) / 255).toFixed(3)}"`; };
  return `<?xml version="1.0" encoding="UTF-8" ?>
<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd" >
<CDXML CreationProgram="ChemEdit" ${styleAttrs} color="3" bgcolor="2">
<colortable>${palette.map((c) => `<color ${rgb(c)}/>`).join("")}</colortable>
<fonttable><font id="3" charset="iso-8859-1" name="${xesc(st?.labelFont ?? "Arial")}"/></fonttable>
<page id="1">${body}</page>
</CDXML>
`;
}

/**
 * Save a drawing that was read from CDXML the way ChemDraw wrote it: the original header (styles, fonts, colours,
 * page setup) and every object you did not change are written back verbatim, in their original order; only what
 * you added or edited is written anew, at the original coordinates. Returns null if the source can't be reused.
 */
export function writeCdxmlFaithful(doc: ChemDoc): string | null {
  const src = doc.cdxmlSource;
  if (!src) return null;
  const bondsOf = new Map<number, number[]>();
  for (const b of doc.bonds) for (const a of [b.a, b.b]) (bondsOf.get(a) ?? bondsOf.set(a, []).get(a)!).push(b.id);
  const covered = { atoms: new Set<number>(), bonds: new Set<number>(), texts: new Set<number>(), arrows: new Set<number>(), pluses: new Set<number>(), shapes: new Set<number>() };
  const keptIds = new Set<string>();
  const unchanged = (o: CdxmlObject) => {
    if (o.kind !== "tracked" || !o.sig || cdxSig(doc, o) !== o.sig) return false;
    // a new bond from one of its atoms to something else also counts as a change
    const own = new Set(o.bonds ?? []);
    return (o.atoms ?? []).every((a) => (bondsOf.get(a) ?? []).every((b) => own.has(b)));
  };
  const keep = new Map<CdxmlObject, boolean>();
  let anyChange = false;
  for (const o of src.objects) if (o.kind === "tracked") {
    const k = unchanged(o); keep.set(o, k);
    if (!k) anyChange = true;
    else {
      if (o.origId) keptIds.add(o.origId);
      for (const id of o.atoms ?? []) covered.atoms.add(id);
      for (const id of o.bonds ?? []) covered.bonds.add(id);
      for (const id of o.texts ?? []) covered.texts.add(id);
      for (const id of o.arrows ?? []) covered.arrows.add(id);
      for (const id of o.pluses ?? []) covered.pluses.add(id);
      for (const id of o.shapes ?? []) covered.shapes.add(id);
    }
  }
  // everything not covered by an untouched original object is new or edited
  const rest: ChemDoc = {
    ...doc, cdxmlSource: undefined, frames: undefined,
    atoms: doc.atoms.filter((a) => !covered.atoms.has(a.id)),
    bonds: doc.bonds.filter((b) => !covered.bonds.has(b.id) && !covered.atoms.has(b.a) && !covered.atoms.has(b.b)),
    texts: doc.texts.filter((t) => !covered.texts.has(t.id)),
    arrows: doc.arrows.filter((r) => !covered.arrows.has(r.id)),
    pluses: doc.pluses.filter((p) => !covered.pluses.has(p.id)),
    shapes: (doc.shapes ?? []).filter((h) => !covered.shapes.has(h.id)),
  };
  if (rest.atoms.length || rest.texts.length || rest.arrows.length || rest.pluses.length || rest.shapes!.length) anyChange = true;
  const parts: string[] = [];
  for (const o of src.objects) {
    if (o.kind === "raw") parts.push(o.xml);
    else if (o.kind === "tracked") { if (keep.get(o)) parts.push(o.xml); }
    else if (o.kind === "superseded") { if (o.ref && keptIds.has(o.ref)) parts.push(o.xml); }
    else if (o.kind === "scheme" && !anyChange) parts.push(o.xml);
  }
  // regenerated parts reuse the file's own colour table (colours it lacks fall back to black)
  const palette: string[] = [];
  const ct = /<colortable>([\s\S]*?)<\/colortable>/.exec(src.head);
  const hx = (v: string) => Math.round(Math.max(0, Math.min(1, parseFloat(v) || 0)) * 255).toString(16).padStart(2, "0");
  if (ct) for (const m of ct[1].matchAll(/<color\b[^>]*?\br="([^"]*)"[^>]*?\bg="([^"]*)"[^>]*?\bb="([^"]*)"/g)) palette.push(`#${hx(m[1])}${hx(m[2])}${hx(m[3])}`);
  const { body } = cdxmlBody(rest, { BL: src.bl, ox: 0, oy: 0, startId: src.maxId + 1, palette, fixedPalette: true });
  // the regenerated parts use font 3 (Arial): make sure the font table has it
  let head = src.head;
  if (body && !/<font\b[^>]*\bid="3"/.test(head)) {
    head = /<\/fonttable>/.test(head) ? head.replace(/<\/fonttable>/, `<font id="3" charset="iso-8859-1" name="Arial"/></fonttable>`) : head + `<fonttable><font id="3" charset="iso-8859-1" name="Arial"/></fonttable>`;
  }
  return head + src.pageOpen + parts.join("") + body + src.tail;
}

/** CDXML for the atoms, bonds, texts, pluses, shapes, frames and arrows of a drawing (the inside of a page). */
function cdxmlBody(src: ChemDoc, o: { BL?: number; ox?: number; oy?: number; startId?: number; palette: string[]; fixedPalette?: boolean }): { body: string } {
  // a group with one bond stays a label (Boc, OMe …) with its atoms inside, as ChemDraw writes it; others are expanded
  // “Pd” or “Cl” kept as a label is written as the element it is
  src = { ...src, atoms: src.atoms.map((a) => { const el = a.label && /^\[([A-Z][a-z]?)\]$/.exec(a.expand ?? "")?.[1]; if (!el) return a; const { label: _l, expand: _e, labelFixed: _f, ...rest } = a; return { ...rest, el, hCount: 0 }; }) };
  const g0 = buildGraph(src);
  const inner = (a: Atom) => !!a.label && !!a.expand && g0.adj.get(a.id)!.length === 1;
  const doc = expandAbbreviations(src, new Set(src.atoms.filter((a) => a.expand && !inner(a)).map((a) => a.id)));
  const g = buildGraph(doc);
  const st = doc.style;
  const BL = o.BL ?? st?.bondLength ?? 14.4;
  const bb = docBBox(doc);
  const ox = o.ox ?? 40 - bb.minX * BL, oy = o.oy ?? 40 - bb.minY * BL;
  const P = (x: number, y: number) => `${(x * BL + ox).toFixed(2)} ${(y * BL + oy).toFixed(2)}`;
  const esc = xesc;
  const palette = o.palette;
  const cidx = (c: string | undefined) => {
    if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return "";
    let i = palette.indexOf(c.toLowerCase());
    if (i < 0) {
      if (o.fixedPalette) return "";
      palette.push(c.toLowerCase()); i = palette.length - 1;
    }
    return ` color="${i + 2}"`;
  };
  const labelSize = st?.labelSize ?? 10, capSize = st?.captionSize ?? 10;
  let id = o.startId ?? 1000;
  /** the atoms behind a group label, with the point where the outside bond comes in */
  const groupFragment = (a: Atom): string => {
    const at = g.adj.get(a.id)![0], nb = at && g.atomById.get(at.nb);
    if (!nb) return "";
    const mini = expandAbbreviations({ ...emptyDoc(), atoms: [{ id: nb.id, el: "C", x: nb.x, y: nb.y, charge: 0 }, { ...a }], bonds: [{ ...at.bond }] });
    if (mini.atoms.length < 2) return "";
    const mg = buildGraph(mini), ids = new Map<number, number>();
    let s = `<fragment id="${id++}">`;
    for (const m of mini.atoms) {
      const k = id++; ids.set(m.id, k);
      if (m.id === nb.id) { s += `<n id="${k}" p="${P(m.x, m.y)}" NodeType="ExternalConnectionPoint"/>`; continue; }
      s += `<n id="${k}" p="${P(m.x, m.y)}"${m.el !== "C" ? ` Element="${atomicNumber(m.el)}" NumHydrogens="${hydrogenCount(mg, m)}"` : ""}${m.charge ? ` Charge="${m.charge}"` : ""}/>`;
    }
    for (const b of mini.bonds) s += `<b id="${id++}" B="${ids.get(b.a)}" E="${ids.get(b.b)}"${b.order !== 1 ? ` Order="${b.order === 4 ? "1.5" : b.order}"` : ""}/>`;
    return s + "</fragment>";
  };
  const nid = new Map<number, number>(), bid2 = new Map<number, number>();
  let body = "";
  for (const comp of components(doc, g)) {
    body += `<fragment id="${id++}">`;
    for (const aid of comp) {
      const a = g.atomById.get(aid)!;
      const i = id++;
      nid.set(aid, i);
      let attrs = `id="${i}" p="${P(a.x, a.y)}"`;
      if (a.el !== "C" && a.el !== "*") attrs += ` Element="${atomicNumber(a.el)}"`;
      if (a.charge) attrs += ` Charge="${a.charge}"`;
      if (a.isotope) attrs += ` Isotope="${a.isotope}"`;
      const h = hydrogenCount(g, a);
      const showLabel = a.el !== "C" || !!a.showLabel || g.adj.get(aid)!.length === 0 || a.charge !== 0;
      if (a.hCount !== undefined || showLabel) attrs += ` NumHydrogens="${h}"`;
      const group = a.el === "*" && a.label && a.expand ? groupFragment(a) : "";
      if (group) attrs += ` NodeType="Fragment"`;
      else if (a.el === "*") attrs += ` NodeType="GenericNickname" GenericNickname="${esc(a.label ?? "R")}"`;
      if (a.highlight) attrs += cidx(a.highlight).replace("color", "highlightColor");
      body += `<n ${attrs}`;
      if (showLabel) {
        const right = a.labelSide === "r";
        const main = a.el === "*" ? a.label ?? "R" : a.el;
        const hs = h && a.el !== "*" ? "H" + (h > 1 ? h : "") : "";
        const lab = right && a.el !== "*" ? hs + main : main + hs;
        const just = right ? "Right" : "Left";
        const cl = a.cdLabel, own = cl && (plainOf(richRuns(cl.text)) === lab || (!!a.oxid && oxidOf(cl.text) === a.oxid && plainOf(richRuns(cl.text)).startsWith(lab))) ? cl : null;
        if (own) {
          // the label as it was drawn: its place, size and italic or coloured parts
          const j = own.align === "right" ? "Right" : own.align === "center" ? "Center" : "Left", face = (own.bold ? 1 : 0) | (own.italic ? 2 : 0);
          const xml = richRuns(own.text).map((r) => `<s font="3" size="${own.size ?? labelSize}" face="${(r.b ? 1 : 0) | (r.i ? 2 : 0) | (r.sub ? 32 : 0) | (r.sup ? 64 : 0) | face}"${r.c ? cidx(r.c) : cidx(a.color)}>${esc(r.t)}</s>`).join("");
          body += `>${group}<t p="${P(a.x + own.dx, a.y + own.dy)}" LabelJustification="${j}" LabelAlignment="${j}">${xml}</t></n>`;
        } else body += `>${group}<t p="${P(a.x - (right ? -0.2 : 0.2), a.y + 0.25)}" LabelJustification="${just}" LabelAlignment="${just}"><s font="3" size="${labelSize}" face="96"${cidx(a.color)}>${esc(lab)}</s>${a.oxid ? `<s font="3" size="${labelSize}" face="64"${cidx(a.color)}>${esc(a.oxid)}</s>` : ""}</t></n>`;
      } else body += "/>";
    }
    for (const b of doc.bonds) {
      if (!comp.includes(b.a)) continue;
      bid2.set(b.id, id);
      let attrs = `id="${id++}" B="${nid.get(b.a)}" E="${nid.get(b.b)}"`;
      if (b.disp === "dative") attrs += ` Order="dative"`;
      else if (b.disp === "hbond") attrs += ` Order="hydrogen"`;
      else if (b.order !== 1) attrs += ` Order="${b.order}"`;
      if (b.stereo === 1) attrs += b.disp === "hollow" ? ` Display="HollowWedgeBegin"` : ` Display="WedgeBegin"`;
      else if (b.stereo === 6) attrs += ` Display="WedgedHashBegin"`;
      else if (b.stereo === 4) attrs += ` Display="Wavy"`;
      else if (b.disp === "bold") attrs += ` Display="Bold"`;
      else if (b.disp === "dash") attrs += ` Display="Dash"`;
      else if (b.disp === "hash") attrs += ` Display="Hash"`;
      else if (b.disp === "dot") attrs += ` Display="Dot"`;
      if (b.disp2) attrs += ` Display2="${b.disp2 === "bold" ? "Bold" : b.disp2 === "hash" ? "Hash" : b.disp2 === "dot" ? "Dot" : "Dash"}"`;
      // our side 1 = right of a→b on the page (y down), as in ChemDraw
      if (b.order === 2 && b.dbl) attrs += ` DoublePosition="${b.dbl === 2 ? "Center" : b.dbl === 1 ? "Right" : "Left"}"`;
      attrs += cidx(b.color);
      if (b.highlight) attrs += cidx(b.highlight).replace("color", "highlightColor");
      body += `<b ${attrs}/>`;
    }
    for (const ar of doc.areas ?? []) {
      if (!ar.bonds.every((bid) => bid2.has(bid) && comp.includes(doc.bonds.find((b) => b.id === bid)!.a))) continue;
      const c = cidx(ar.color);
      if (c) body += `<ColoredMolecularArea id="${id++}" bgcolor="${c.replace(/\D/g, "")}" BasisObjects="${ar.bonds.map((bid) => bid2.get(bid)).join(" ")}"/>`;
    }
    body += `</fragment>`;
  }
  for (const t of doc.texts) {
    const size = t.size ?? capSize;
    const col = cidx(t.color);
    const fs = size / BL;
    const lines = t.text.split("\n").length;
    const just = t.align === "right" ? "Right" : t.align === "center" ? "Center" : t.align === "left" ? "Left" : "Center";
    const baseY = t.y + 0.35 * fs - ((lines - 1) * fs * (t.lineHeight ?? 1.2)) / 2;
    const extraFace = (t.bold ? 1 : 0) + (t.italic ? 2 : 0);
    const rotA = t.rotate ? ` RotationAngle="${Math.round(t.rotate * 65536)}"` : "";
    if (t.rich || t.bold || t.italic) {
      const runs = richRuns(t.text, !t.noAuto && t.rich !== false, !t.noAuto);
      const xml = runs.map((r) => `<s font="3" size="${size}" face="${(r.b ? 1 : 0) | (r.i ? 2 : 0) | (r.sub ? 32 : 0) | (r.sup ? 64 : 0) | extraFace}"${r.c ? cidx(r.c) : col}>${esc(r.t)}</s>`).join("");
      body += `<t id="${id++}" p="${P(t.x, baseY)}" Justification="${just}"${rotA}>${xml}</t>`;
    } else body += `<t id="${id++}" p="${P(t.x, baseY)}" Justification="${just}"${rotA}><s font="3" size="${size}" face="96"${col}>${esc(t.text)}</s></t>`;
  }
  for (const p of doc.pluses) {
    body += `<graphic id="${id++}" BoundingBox="${P(p.x - 0.2, p.y - 0.2)} ${P(p.x + 0.2, p.y + 0.2)}" GraphicType="Symbol" SymbolType="Plus"/>`;
  }
  for (const sh of doc.shapes ?? []) {
    const box = `BoundingBox="${P(sh.x1, sh.y1)} ${P(sh.x2, sh.y2)}"`;
    const col = cidx(sh.color);
    if (sh.kind === "line") body += `<graphic id="${id++}" ${box} GraphicType="Line"${sh.dashed ? ` LineType="Dashed"` : sh.bold ? ` LineType="Bold"` : ""}${col}/>`;
    else if (sh.kind === "rect") body += `<graphic id="${id++}" ${box} GraphicType="Rectangle" RectangleType="${[sh.rounded && "RoundEdge", sh.shadow && "Shadow", sh.filled && (sh.solid ? "Filled" : "Shaded"), sh.dashed && "Dashed", sh.bold && "Bold"].filter(Boolean).join(" ") || "Plain"}"${sh.rounded && sh.corner ? ` CornerRadius="${Math.round(sh.corner * BL * 256)}"` : ""}${col}/>`;
    else if (sh.kind === "oval") {
      const cx = (sh.x1 + sh.x2) / 2, cy = (sh.y1 + sh.y2) / 2;
      body += `<graphic id="${id++}" ${box} GraphicType="Oval" OvalType="${[sh.filled && (sh.solid ? "Filled" : "Shaded"), sh.dashed && "Dashed", sh.bold && "Bold"].filter(Boolean).join(" ") || "Plain"}" Center3D="${P(cx, cy)} 0" MajorAxisEnd3D="${P(sh.x2, cy)} 0" MinorAxisEnd3D="${P(cx, sh.y2)} 0"${col}/>`;
    } else if (sh.kind === "bracket") {
      const kind = sh.sub === "square" ? "Square" : sh.sub === "curly" ? "Curly" : "Round";
      body += `<graphic id="${id++}" ${box} GraphicType="Bracket" BracketType="${kind}${sh.pair === false ? "" : "Pair"}"${col}/>`;
    } else if (sh.kind === "symbol") {
      const map: Record<string, string> = { plus: "Plus", minus: "Minus", circleplus: "CirclePlus", circleminus: "CircleMinus", radical: "Radical", lonepair: "LonePair", dagger: "Dagger", ddagger: "DoubleDagger" };
      if (map[sh.sub ?? ""]) body += `<graphic id="${id++}" ${box} GraphicType="Symbol" SymbolType="${map[sh.sub ?? ""]}"${col}/>`;
    }
  }
  for (const f of doc.frames ?? []) {
    body += `<graphic id="${id++}" BoundingBox="${P(f.x2, f.y2)} ${P(f.x1, f.y1)}"${cidx(f.color)} GraphicType="Rectangle" RectangleType="RoundEdge Dashed" CornerRadius="10"/>`;
  }
  const headName = (h: string | undefined) => h === "full" ? "Full" : h === "half-left" ? "HalfLeft" : h === "half-right" ? "HalfRight" : "None";
  for (const r of doc.arrows) {
    let extra = `ArrowheadHead="Full" ArrowheadType="Solid"`;
    if (r.kind === "equilibrium") extra = `ArrowheadHead="HalfLeft" ArrowheadTail="HalfLeft" ArrowheadType="Solid" ArrowShaftSpacing="4"`;
    if (r.kind === "resonance") extra = `ArrowheadHead="Full" ArrowheadTail="Full" ArrowheadType="Solid"`;
    if (r.kind === "retro") extra = `ArrowheadHead="Full" ArrowheadType="Hollow" ArrowShaftSpacing="4"`;
    if (r.head !== undefined && r.kind !== "equilibrium" && r.kind !== "retro") {
      extra = `ArrowheadHead="${headName(r.head)}" ArrowheadTail="${headName(r.tail)}" ArrowheadType="${r.headType === "hollow" ? "Hollow" : r.headType === "angle" ? "Angle" : "Solid"}"`;
    }
    if (r.headLen) extra += ` HeadSize="${Math.round(r.headLen * 100)}"`;
    if (r.headCenter) extra += ` HeadCenterSize="${Math.round(r.headCenter * 100)}"`;
    if (r.headWidth) extra += ` HeadWidth="${Math.round(r.headWidth * 100)}"`;
    if (r.kind === "dashed" || r.line === "dashed") extra += ` LineType="Dashed"`;
    else if (r.line === "bold") extra += ` LineType="Bold"`;
    if (r.nogo) extra += ` NoGo="${r.nogo === "hash" ? "Hash" : "Cross"}"`;
    if (r.bend) {
      // arc: centre + angular size (through tail, head and the bulge point)
      const L = Math.hypot(r.x2 - r.x1, r.y2 - r.y1) || 1, half = L / 2, bend = r.bend;
      const R = (bend * bend + half * half) / (2 * Math.abs(bend));
      const px = -(r.y2 - r.y1) / L, py = (r.x2 - r.x1) / L, sg = Math.sign(bend);
      const cx = (r.x1 + r.x2) / 2 - px * sg * (R - Math.abs(bend)), cy = (r.y1 + r.y2) / 2 - py * sg * (R - Math.abs(bend));
      let ang = 2 * Math.asin(Math.min(1, half / R)) * 180 / Math.PI;
      if (Math.abs(bend) > R) ang = 360 - ang;
      extra += ` Center3D="${P(cx, cy)} 0" MajorAxisEnd3D="${P(cx + R, cy)} 0" MinorAxisEnd3D="${P(cx, cy + R)} 0" AngularSize="${ang.toFixed(1)}"`;
    }
    extra += cidx(r.color);
    const [hx, hy] = P(r.x2, r.y2).split(" "), [tx, ty] = P(r.x1, r.y1).split(" ");
    body += `<arrow id="${id++}" BoundingBox="${P(Math.min(r.x1, r.x2), Math.min(r.y1, r.y2))} ${P(Math.max(r.x1, r.x2), Math.max(r.y1, r.y2))}" FillType="None" ${extra} Head3D="${hx} ${hy} 0" Tail3D="${tx} ${ty} 0"/>`;
  }
  return { body };
}

// ------------------------------------------------------------------ Ketcher KET

export function isKet(s: string) { const t = s.trim(); return t.startsWith("{") && t.includes('"root"'); }

interface KetAtom { label?: string; type?: string; location?: number[]; charge?: number; isotope?: number; implicitHCount?: number; alias?: string; $refs?: unknown }
interface KetBond { type: number; atoms: number[]; stereo?: number }
interface KetMol { type: string; atoms?: KetAtom[]; bonds?: KetBond[] }
interface KetNode { $ref?: string; type?: string; location?: number[]; data?: { pos?: Array<{ x: number; y: number; z?: number }>; mode?: string; content?: string; position?: { x: number; y: number } } }
interface KetDoc { root?: { nodes: KetNode[] }; [key: string]: unknown }

export function parseKet(text: string): ChemDoc {
  const o = JSON.parse(text) as KetDoc;
  const doc = emptyDoc();
  const nodes: KetNode[] = o.root?.nodes ?? [];
  for (const n of nodes) {
    if (n.$ref) {
      const m = o[n.$ref] as KetMol | undefined;
      if (!m || m.type !== "molecule") continue;
      const ids: number[] = [];
      for (const a of m.atoms ?? []) {
        const loc = a.location ?? [0, 0, 0];
        const isLabel = a.type === "rg-label" || a.type === "atom-list" || !a.label;
        const at = addAtom(doc, isLabel ? "*" : a.label === "D" ? "H" : a.label ?? "C", loc[0], -loc[1], { charge: a.charge ?? 0 });
        if (isLabel) at.label = "R";
        if (a.isotope) at.isotope = a.isotope;
        if (a.implicitHCount !== undefined) at.hCount = a.implicitHCount;
        if (a.alias) { at.label = a.alias; at.el = "*"; const ex = lookupAbbreviation(a.alias); if (ex) at.expand = ex; }
        ids.push(at.id);
      }
      for (const b of m.bonds ?? []) {
        const st: BondStereo = b.stereo === 1 ? 1 : b.stereo === 6 ? 6 : b.stereo === 4 ? 4 : 0;
        const made = addBond(doc, ids[b.atoms[0]], ids[b.atoms[1]], b.type >= 1 && b.type <= 4 ? b.type : 1, st);
        if (made) setMdlLook(made, b.type);
      }
    } else if (n.type === "arrow") {
      const pos = n.data?.pos ?? [];
      if (pos.length >= 2) {
        const mode: string = n.data?.mode ?? "open-angle";
        const kind: ArrowKind = mode.includes("equilibrium") ? "equilibrium" : mode.includes("retrosynthetic") ? "retro" : mode.includes("both-ends") ? "resonance" : mode.includes("dashed") ? "dashed" : "forward";
        doc.arrows.push({ id: newId(doc), x1: pos[0].x, y1: -pos[0].y, x2: pos[1].x, y2: -pos[1].y, kind });
      }
    } else if (n.type === "plus") {
      const loc = n.location ?? [0, 0, 0];
      doc.pluses.push({ id: newId(doc), x: loc[0], y: -loc[1] });
    } else if (n.type === "text") {
      try {
        const c = JSON.parse(n.data?.content ?? "{}") as { blocks?: Array<{ text?: string }> };
        const t = (c.blocks ?? []).map((b) => b.text ?? "").join("\n");
        const p = n.data?.position ?? { x: 0, y: 0 };
        if (t) doc.texts.push({ id: newId(doc), x: p.x + t.length * 0.15, y: -p.y, text: t });
      } catch { /* */ }
    }
  }
  const arom = new Set<number>();
  for (const b of doc.bonds) if (b.order === 4) { arom.add(b.a); arom.add(b.b); }
  if (arom.size) kekulize(doc, buildGraph(doc), arom);
  normaliseScale(doc);
  return doc;
}

export function writeKet(src: ChemDoc): string {
  const doc = expandAbbreviations(src);
  const g = buildGraph(doc);
  const nodesOut: KetNode[] = [];
  const out: KetDoc = { root: { nodes: nodesOut } };
  components(doc, g).forEach((comp, i) => {
    const idx = new Map<number, number>();
    const atoms = comp.map((id, k) => {
      idx.set(id, k);
      const a = g.atomById.get(id)!;
      const o: KetAtom = { label: a.el === "*" ? "C" : a.el, location: [+a.x.toFixed(4), +(-a.y).toFixed(4), 0] };
      if (a.charge) o.charge = a.charge;
      if (a.isotope) o.isotope = a.isotope;
      // only for hydrogens that a reader could not guess (NaH)
      if (a.hCount !== undefined && a.el !== "*" && a.hCount !== hydrogenCount(g, { ...a, hCount: undefined })) o.implicitHCount = a.hCount;
      return o;
    });
    const bonds = doc.bonds.filter((b) => idx.has(b.a)).map((b) => {
      const o: KetBond = { type: mdlType(b), atoms: [idx.get(b.a) ?? 0, idx.get(b.b) ?? 0] };
      if (b.stereo) o.stereo = b.stereo;
      return o;
    });
    out[`mol${i}`] = { type: "molecule", atoms, bonds } satisfies KetMol;
    nodesOut.push({ $ref: `mol${i}` });
  });
  for (const r of doc.arrows) {
    const mode = r.kind === "equilibrium" ? "equilibrium-filled-half-bow" : r.kind === "retro" ? "retrosynthetic" : r.kind === "resonance" ? "filled-triangle-both-ends" : r.kind === "dashed" ? "dashed-open-angle" : "open-angle";
    nodesOut.push({ type: "arrow", data: { mode, pos: [{ x: r.x1, y: -r.y1, z: 0 }, { x: r.x2, y: -r.y2, z: 0 }] } });
  }
  for (const p of doc.pluses) nodesOut.push({ type: "plus", location: [p.x, -p.y, 0] });
  return JSON.stringify(out, null, 1);
}
