// A stock or compound list kept as one file: CSV / TSV, Excel or DataWarrior .dwar.
// Read once, then searched by text, structure, formula or mass. No Obsidian code here.
import { parseIdcode } from "./idcode";
import { fingerprint, hasSmarts, similarity } from "./smarts";
import { prepareSearch, matchPrepared, computeProperties, type SearchMol } from "./props";
import { docToSmiles } from "./index";
import { parseSmiles } from "./smiles";
import { layoutDoc } from "./layout";
import type { ChemDoc } from "./model";
import { SIMILAR, type LabQuery, type MatchKind, type StructMode } from "./search";
import { isCas, type Reagent } from "./reagents";
import { readDelimited, readXlsx } from "../attach/xlsx";

export interface StockRow {
  name: string; cas: string; barcode: string; amount: string; location: string; place: string; lot: string; mw: number | null;
  /** structure as in the file: SMILES, or a DataWarrior code with its coordinates */
  smiles: string; code: string; xy: string;
  cells: string[]; text: string;
}
export interface StockList { columns: string[]; rows: StockRow[]; places: string[]; structures: number }

export const STOCK_EXT = /\.(csv|tsv|txt|dwar|xlsx|xlsm)$/i;

/** A CAS number that Excel turned into a date: "1975-05-08" was 75-05-8. Both readings can be valid; the short one is
 *  far more common, because Excel itself adds the century to a two-digit year. */
export function repairCas(raw: string): string {
  const s = raw.trim();
  if (isCas(s)) return s;
  const m = /^(\d{4})-(\d{2})-0(\d)(?:[ T]00:00.*)?$/.exec(s) ?? flip(/^0(\d)[./](\d{2})[./](\d{4})$/.exec(s));
  if (!m) return s;
  const short = `${m[1].slice(2)}-${m[2]}-${m[3]}`, long = `${m[1]}-${m[2]}-${m[3]}`;
  return /^(19[3-9]|20[0-4])/.test(m[1]) && isCas(short) ? short : isCas(long) ? long : s;
}
const flip = (m: RegExpExecArray | null) => (m ? [m[0], m[3], m[2], m[1]] : null);

/** Text of a file that may come from an older Windows program. */
export function decodeText(data: ArrayBuffer): string {
  const u = new Uint8Array(data);
  if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder("utf-16le").decode(u);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(u).replace(/^\uFEFF/, ""); }
  catch { return new TextDecoder("windows-1252").decode(u); }
}

export async function readStock(name: string, data: ArrayBuffer): Promise<StockList> {
  if (/\.xls[xm]$/i.test(name)) return fromTable((await readXlsx(data, 200000))[0]?.rows ?? []);
  const text = decodeText(data);
  return /\.dwar$/i.test(name) || text.startsWith("<datawarrior-fileinfo>") ? readDwar(text) : fromTable(readDelimited(text));
}

/** DataWarrior's own format: tagged sections, then a tab-separated table, then more sections. */
export function readDwar(text: string): StockList {
  const lines = text.split(/\r?\n/), props = new Map<string, Map<string, string>>();
  let i = 0, column = "";
  for (; i < lines.length; i++) {
    const open = /^<(datawarrior[ -].+|column properties)>$/.exec(lines[i]);
    if (!open) { if (lines[i].trim()) break; continue; }
    for (i++; i < lines.length && lines[i] !== `</${open[1]}>`; i++) {
      const c = /^<columnName="(.*)">$/.exec(lines[i]), p = /^<columnProperty="([^\t]*)\t(.*)">$/.exec(lines[i]);
      if (c) { column = c[1]; props.set(column, new Map()); } else if (p) props.get(column)?.set(p[1], p[2]);
    }
  }
  const cell = (s: string) => s.replace(/<NL>/g, "\n").replace(/<TAB>/g, "\t").replace(/\|#\|\d+:[^;\n]*/g, "").trim();
  const head = (lines[i++] ?? "").split("\t").map((s) => s.trim()), rows: string[][] = [];
  for (; i < lines.length && !/^<(hitlist data|detail data|datawarrior .+)>$/.test(lines[i]); i++) if (lines[i].trim()) rows.push(lines[i].split("\t"));
  const type = (h: string) => props.get(h)?.get("specialType") ?? "";
  // the first structure column that is not a reaction
  const id = head.findIndex((h) => type(h) === "idcode"), owner = head[id];
  const xy = head.findIndex((h) => type(h) === "idcoordinates2D" && props.get(h)?.get("parent") === owner);
  const show = head.map((h, k) => k).filter((k) => !type(head[k]));
  return build(show.map((k) => head[k]), rows.map((r) => ({ cells: show.map((k) => cell(r[k] ?? "")), code: id < 0 ? "" : (r[id] ?? "").trim(), xy: xy < 0 ? "" : (r[xy] ?? "").trim() })));
}

function fromTable(rows: string[][]): StockList {
  const at = rows.findIndex((r) => r.filter((c) => (c ?? "").trim()).length > 1);
  if (at < 0) return { columns: [], rows: [], places: [], structures: 0 };
  return build(rows[at].map((h) => (h ?? "").trim()), rows.slice(at + 1).filter((r) => r.some((c) => (c ?? "").trim())).map((r) => ({ cells: r.map((c) => (c ?? "").trim()), code: "", xy: "" })));
}

function build(columns: string[], raw: Array<{ cells: string[]; code: string; xy: string }>): StockList {
  const low = columns.map((h) => h.toLowerCase().replace(/[_\s]+/g, " ").trim());
  const col = (...names: string[]) => { for (const n of names) { const k = low.indexOf(n); if (k >= 0) return k; } for (const n of names) if (n.length > 3) { const k = low.findIndex((h) => h.startsWith(n)); if (k >= 0) return k; } return -1; };
  const C = {
    name: col("product", "name", "compound", "chemical", "substance", "compound name", "chemical name", "molecule name", "iupac name", "title"), cas: col("cas", "cas number", "cas no", "cas no."), mw: col("mol weight", "mw", "molecular weight", "molweight", "molar mass"),
    qty: col("quantity", "amount"), unit: col("unit"), building: col("building"), room: col("room", "lab"), storage: col("storage", "location", "shelf", "cabinet"), smiles: col("smiles", "structure smiles"),
    barcode: col("barcode", "bottle id", "container id", "id"), lot: col("batch", "lot"),
  };
  if (C.name < 0) C.name = columns.findIndex((_, k) => k !== C.smiles && k !== C.cas && k !== C.barcode && raw.slice(0, 30).some((r) => /[a-z]{3}/i.test(r.cells[k] ?? "")));
  const rows = raw.map(({ cells, code, xy }): StockRow => {
    const get = (k: number) => (k < 0 ? "" : cells[k] ?? "");
    const mw = parseFloat(get(C.mw).replace(",", "."));
    const place = get(C.room) || get(C.building);
    const cas = repairCas(get(C.cas));
    const name = get(C.name).replace(/<br\s*\/?>/gi, " ").replace(/\s+/g, " ").replace(/\s*\((mass|volume|massa)\)\s*$/i, "").trim() || cas || get(C.barcode);
    return {
      name, cas, place, barcode: get(C.barcode), lot: get(C.lot), mw: mw > 0 ? mw : null,
      amount: [get(C.qty).replace(",", "."), get(C.qty) ? get(C.unit) : ""].filter(Boolean).join(" "),
      location: [...new Set([get(C.room), get(C.storage)].filter(Boolean))].join(" / "),
      smiles: get(C.smiles).replace(/\s*\|.*\|\s*$/, "").trim(), code, xy, cells, text: "",
    };
  });
  // the SMILES itself is not searched as text, "CO" would find everything
  for (const r of rows) r.text = `${r.name} ${r.cas} ${r.cells.filter((_, k) => k !== C.smiles).join(" ")}`.toLowerCase();
  const places = [...new Set(rows.map((r) => r.place).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { columns, rows, places, structures: rows.filter((r) => r.smiles || r.code).length };
}

// ------------------------------------------------------------ structures: every molecule is read once, when first needed

interface Mol { search: SearchMol; formula: string; mw: number; exact: number; canon?: string }
const mols = new Map<string, Mol | null>();
const keyOf = (r: StockRow) => r.smiles || r.code;

function molOf(r: StockRow): Mol | null {
  const k = keyOf(r);
  if (!k) return null;
  let m = mols.get(k);
  if (m === undefined) {
    try {
      const doc = r.smiles ? parseSmiles(r.smiles).doc : parseIdcode(r.code, r.xy), p = computeProperties(doc);
      m = p ? { search: prepareSearch(doc), formula: p.formula, mw: p.mw, exact: p.exactMass } : null;
    } catch { m = null; }
    if (mols.size > 60000) mols.clear();
    mols.set(k, m);
  }
  return m;
}

/** The drawing of a row, or null when it has no readable structure. */
export function stockDoc(r: StockRow): ChemDoc | null {
  try {
    if (!r.smiles) return r.code ? parseIdcode(r.code, r.xy) : null;
    const { doc, roles } = parseSmiles(r.smiles);
    layoutDoc(doc, { roles });
    return doc;
  } catch { return null; }
}
export function stockSmiles(r: StockRow): string {
  if (r.smiles) return r.smiles;
  try { const d = stockDoc(r); return d ? docToSmiles(d) : ""; } catch { return ""; }
}
export function stockProps(r: StockRow): { formula: string; mw: number } | null { return molOf(r); }

export interface StockHits { rows: StockRow[]; kind: MatchKind | null; compounds: number; unreadable: number }

/** Search a list. Works in short pieces so that typing and scrolling stay smooth; `stop` ends an outdated search. */
export async function searchStock(list: StockList, q: LabQuery, mode: StructMode, opts: { place?: string; stop?: () => boolean; /** lets the screen catch up */ pause?: () => Promise<void> } = {}): Promise<StockHits | null> {
  const query = q.struct ? prepareSearch(q.struct) : null, chem = !!(query || q.pattern || q.formula || q.mass);
  const print = query && mode === "similar" ? fingerprint(query) : null, like = (r: StockRow) => { const m = molOf(r); return m && print ? similarity(fingerprint(m.search), print) : 0; };
  const answer = new Map<string, boolean>(), byText: StockRow[] = [], byMol: StockRow[] = [];
  let kind: MatchKind | null = null, unreadable = 0, t0 = Date.now();
  const words = q.words;
  for (const r of list.rows) {
    if (opts.stop?.()) return null;
    if (opts.place && r.place !== opts.place) continue;
    if (words.length && (!query || q.structTyped) && words.every((w) => r.text.includes(w))) { byText.push(r); continue; }
    if (!chem) { if (!words.length) byText.push(r); continue; }
    const k = keyOf(r);
    if (!k) continue;
    let yes = answer.get(k);
    if (yes === undefined) {
      const m = molOf(r);
      if (!m) { yes = false; unreadable++; }
      else if (print) yes = like(r) >= SIMILAR;
      else if (q.pattern) yes = hasSmarts(m.search, q.pattern);
      else if (query) yes = mode === "exact" ? sameMol(m, query, q, r) : matchPrepared(m.search, query);
      else if (q.formula) yes = m.formula.replace(/[+-]\d*$|\d*[+-]$/, "") === q.formula;
      else yes = Math.abs(m.mw - q.mass!.value) <= q.mass!.tol || Math.abs(m.exact - q.mass!.value) <= q.mass!.tol;
      answer.set(k, yes);
      if (Date.now() - t0 > 12) { await opts.pause?.(); t0 = Date.now(); }
    }
    if (yes) { byMol.push(r); kind = query ? mode : q.pattern ? "pattern" : q.formula ? "formula" : "mass"; }
  }
  // the smallest molecules first: they are closest to what was drawn
  if (print) { const at = new Map(byMol.map((r) => [r, like(r)])); byMol.sort((a, b) => at.get(b)! - at.get(a)! || a.name.localeCompare(b.name)); }
  else if (query) byMol.sort((a, b) => (molOf(a)?.search.doc.atoms.length ?? 0) - (molOf(b)?.search.doc.atoms.length ?? 0) || a.name.localeCompare(b.name));
  const rows = [...byMol, ...byText];
  return { rows, kind, compounds: new Set(rows.map((r) => keyOf(r) || r.cas || r.name)).size, unreadable };
}

function sameMol(m: Mol, query: SearchMol, q: LabQuery, r: StockRow): boolean {
  if (m.search.doc.atoms.length !== query.doc.atoms.length || !matchPrepared(m.search, query)) return false;
  if (m.canon === undefined) { try { const d = stockDoc(r); m.canon = d ? docToSmiles(d) : ""; } catch { m.canon = ""; } }
  return m.canon !== "" && m.canon === q.structSmiles;
}

/** For the suggestions while typing: one entry per compound, with its bottles. */
export function stockReagents(list: StockList): Reagent[] {
  const by = new Map<string, { r: StockRow; n: number; at: Set<string> }>();
  for (const r of list.rows) {
    if (!r.name) continue;
    const k = `${r.cas || keyOf(r)}|${r.name.toLowerCase()}`, was = by.get(k);
    if (was) { was.n++; if (r.location) was.at.add(r.location); }
    else by.set(k, { r, n: 1, at: new Set(r.location ? [r.location] : []) });
  }
  return [...by.values()].map(({ r, n, at }) => {
    const [first, ...more] = at;
    const out: Reagent = { name: r.name, src: "Inventory", cas: isCas(r.cas) ? r.cas : undefined, extra: [n > 1 ? `${n} bottles` : r.amount, first ? first + (more.length ? ` and ${more.length} more` : "") : ""].filter(Boolean).join(" · ") };
    if (r.smiles) out.smiles = r.smiles;
    // reading a DataWarrior structure takes a moment: only when the row is picked
    else if (r.code) Object.defineProperty(out, "smiles", { enumerable: true, get: () => stockSmiles(r) || undefined });
    if (!keyOf(r) && r.mw) out.mw = r.mw;
    if (n === 1 && r.lot) out.lot = r.lot;
    return out;
  });
}
