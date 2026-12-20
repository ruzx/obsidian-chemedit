// Read-only .xlsx / .csv reader for tables embedded in experiment notes. Own code, no libraries:
// an .xlsx file is a ZIP of XML parts; entries are "stored" or "deflated" (inflated with the browser's
// DecompressionStream). Values are the cached results Excel saved, so formulas show their last value.

export interface Sheet { name: string; rows: string[][] }

// ---------------------------------------------------------------- zip
interface ZipEntry { name: string; method: number; offset: number; csize: number }

function zipEntries(buf: ArrayBuffer): ZipEntry[] {
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65558); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a ZIP/xlsx file");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  const dec = new TextDecoder();
  for (let k = 0; k < count && p + 46 <= buf.byteLength; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    out.push({ name: dec.decode(new Uint8Array(buf, p + 46, nlen)), method, offset, csize });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

async function zipRead(buf: ArrayBuffer, e: ZipEntry): Promise<string> {
  const dv = new DataView(buf);
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = new Uint8Array(buf, start, e.csize);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error("Unsupported compression in xlsx");
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([data]).stream().pipeThrough(ds);
  return new Response(stream).text();
}

// ---------------------------------------------------------------- xlsx
const xml = (s: string) => new DOMParser().parseFromString(s, "application/xml");
const kids = (el: Element | Document, tag: string) => Array.from(el.getElementsByTagName(tag));
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };

/** Built-in number formats that are dates/times (ids 14–22, 45–47) */
const DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function excelDate(v: number, withTime: boolean): string {
  const d = new Date(Math.round((v - 25569) * 864e5));
  const iso = d.toISOString();
  return withTime && v % 1 ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
}
function fmtNumber(v: number): string {
  if (!isFinite(v)) return String(v);
  if (Number.isInteger(v)) return String(v);
  return String(parseFloat(v.toPrecision(10)));
}

export async function readXlsx(buf: ArrayBuffer, maxRows = 2000): Promise<Sheet[]> {
  const entries = zipEntries(buf);
  const get = async (name: string) => { const e = entries.find((x) => x.name === name); return e ? zipRead(buf, e) : null; };
  const shared: string[] = [];
  const ss = await get("xl/sharedStrings.xml");
  if (ss) for (const si of kids(xml(ss), "si")) shared.push(kids(si, "t").map((t) => t.textContent ?? "").join(""));
  // styles → which style indexes are dates
  const dateStyles = new Set<number>();
  const st = await get("xl/styles.xml");
  if (st) {
    const doc = xml(st);
    const custom = new Map<number, string>();
    for (const nf of kids(doc, "numFmt")) custom.set(+(nf.getAttribute("numFmtId") ?? 0), nf.getAttribute("formatCode") ?? "");
    const xfs = doc.getElementsByTagName("cellXfs")[0];
    if (xfs) kids(xfs, "xf").forEach((xf, i) => {
      const id = +(xf.getAttribute("numFmtId") ?? 0);
      const code = custom.get(id) ?? "";
      if (DATE_FMT.has(id) || (/[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, "")) && !/0\.?0*E/i.test(code))) dateStyles.add(i);
    });
  }
  // sheet names and files
  const wb = xml((await get("xl/workbook.xml")) ?? "<workbook/>");
  const rels = xml((await get("xl/_rels/workbook.xml.rels")) ?? "<Relationships/>");
  const target = new Map<string, string>();
  for (const r of kids(rels, "Relationship")) target.set(r.getAttribute("Id") ?? "", (r.getAttribute("Target") ?? "").replace(/^\/?(xl\/)?/, "xl/"));
  const sheets: Sheet[] = [];
  const list = kids(wb, "sheet");
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    const rid = s.getAttribute("r:id") ?? s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? "";
    const path = target.get(rid) ?? `xl/worksheets/sheet${i + 1}.xml`;
    const text = await get(path);
    if (!text) continue;
    const rows: string[][] = [];
    for (const row of kids(xml(text), "row")) {
      const r = +(row.getAttribute("r") ?? rows.length + 1) - 1;
      if (r >= maxRows) break;
      const cells: string[] = [];
      for (const c of kids(row, "c")) {
        const ref = c.getAttribute("r");
        const ci = ref ? colIndex(ref) : cells.length;
        const t = c.getAttribute("t");
        const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
        let out = v;
        if (t === "s") out = shared[+v] ?? "";
        else if (t === "inlineStr") out = kids(c, "t").map((x) => x.textContent ?? "").join("");
        else if (t === "b") out = v === "1" ? "TRUE" : "FALSE";
        else if (t === "str" || t === "e") out = v;
        else if (v !== "") {
          const n = parseFloat(v);
          out = dateStyles.has(+(c.getAttribute("s") ?? -1)) ? excelDate(n, true) : fmtNumber(n);
        }
        cells[ci] = out;
      }
      rows[r] = Array.from(cells, (x) => x ?? "");
    }
    sheets.push({ name: s.getAttribute("name") ?? `Sheet${i + 1}`, rows: Array.from(rows, (x) => x ?? []) });
  }
  return sheets;
}

/** CSV / TSV / semicolon-separated text into rows (quotes handled). */
export function readDelimited(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = first.includes("\t") ? "\t" : (first.split(";").length > first.split(",").length ? ";" : ",");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Rows as tab-separated text (pastes into Excel as cells). */
export const toTsv = (rows: string[][]) => rows.map((r) => r.map((c) => (c ?? "").replace(/[\t\n]/g, " ")).join("\t")).join("\n");
