// Final record of an experiment: one PDF with everything in readable form, the original note and files attached inside,
// and its SHA-256 checksum kept in the note. Optionally a trusted time stamp (RFC 3161) for that checksum.
import { Modal, Notice, Setting, TFile, normalizePath } from "obsidian";
import type ChemEditPlugin from "./main";
import { calculateEln, fmtEq, fmtMass, fmtMmol, fmtVol, type ElnData } from "../chem/eln";
import { explainEln } from "../chem/explain";
import { plain, resolve } from "../chem/procedure";
import { isLocked, lock, log } from "../chem/elnlock";
import { PdfDoc, type PdfFile, type Picture } from "../chem/pdf";
import { sha256, stampRequest, stampTime } from "../chem/timestamp";
import { formatForExtension, parseAny } from "../chem/index";
import { parseCdx } from "../chem/cdx";
import { attachKind } from "../attach/view";
import { parseAttachBlock, splitEmbed } from "../attach/inbox";
import { mediaFolderFor, noteInLog, parseElnYaml, readEln, schemeDoc } from "./eln";
import { filesIn, ownFolder } from "./folderfiles";
import { loadImage, saveBinary } from "./labbook";
import { ensureFolder } from "./photocode";
import { isoDate, nowHM } from "./dates";
import { errMsg, str } from "../chem/util";
import { logError } from "./feedback";
import { askOnline } from "./net";

const MAX_INSIDE = 60e6; // bytes of attached originals; larger ones are listed with their checksum only
export const TYPES: Record<string, string> = { md: "text/markdown", pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", csv: "text/csv", txt: "text/plain", jdx: "chemical/x-jcamp-dx", cdxml: "chemical/x-cdxml", zip: "application/zip" };
const STRUCT = /\.(mol|sdf|rxn|cdxml|cdx|ket|cml|mol2|smi|chemedit)$/i;
const low = (f: string) => f.replace(/\d/g, (x) => "₀₁₂₃₄₅₆₇₈₉"[+x]);
const size = (n: number) => (n < 1e3 ? `${n} B` : n < 1e6 ? `${(n / 1e3).toFixed(1)} kB` : `${(n / 1e6).toFixed(1)} MB`);

function canvasPicture(c: HTMLCanvasElement, photo: boolean): Picture {
  if (photo) { const b = atob(c.toDataURL("image/jpeg", 0.86).split(",")[1]); return { w: c.width, h: c.height, kind: "jpeg", data: Uint8Array.from(b, (x) => x.charCodeAt(0)) }; }
  const px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data, rgb = new Uint8Array(c.width * c.height * 3);
  for (let i = 0, j = 0; i < px.length; i += 4) { rgb[j++] = px[i]; rgb[j++] = px[i + 1]; rgb[j++] = px[i + 2]; }
  return { w: c.width, h: c.height, kind: "rgb", data: rgb };
}
async function picture(src: Blob, max: number, photo: boolean, scale = 1): Promise<Picture> {
  const img = await loadImage(src), k = Math.min(scale, max / Math.max(img.naturalWidth, img.naturalHeight, 1)), c = createEl("canvas");
  c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
  const g = c.getContext("2d", { willReadFrequently: !photo })!;
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return canvasPicture(c, photo);
}
/** Words in scripts that the PDF fonts do not have. */
function wordPicture(word: string, bold: boolean): Picture | null {
  const c = createEl("canvas"), g = c.getContext("2d", { willReadFrequently: true });
  if (!g) return null;
  const font = `${bold ? "bold " : ""}38px Arial, "Noto Sans", sans-serif`;
  g.font = font;
  c.width = Math.max(2, Math.ceil(g.measureText(word).width) + 2); c.height = 48;
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#000000"; g.font = font; g.textBaseline = "alphabetic"; g.fillText(word, 1, 36);
  return canvasPicture(c, false);
}

export interface FinalRecord { bytes: Uint8Array; files: Array<{ name: string; size: number; hash: string; inside: boolean }>; noteHash: string }

/** The PDF itself. `missing` collects what could not be shown. */
export async function buildRecord(plugin: ChemEditPlugin, file: TFile): Promise<FinalRecord> {
  const app = plugin.app, text = await app.vault.read(file), m = /^([ \t]*(?:`{3,}|~{3,}))eln[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/m.exec(text);
  if (!m) throw new Error("This note has no experiment table");
  const d: ElnData = parseElnYaml(m[2]), calc = calculateEln(d), code = str(d.code) || file.basename;
  const noteHash = await sha256(text), now = new Date();
  const pdf = new PdfDoc(wordPicture);
  const drawing = async (doc: ReturnType<typeof parseAny>, w: number, h: number, center = false) => {
    const svg = plugin.svgFor(doc, { forFile: true }).replace(/currentColor/g, "#000000"), k = 4;
    const wh = /width="([\d.]+)"\s+height="([\d.]+)"/.exec(svg), big = wh ? svg.replace(wh[0], `width="${+wh[1] * k}" height="${+wh[2] * k}"`) : svg;
    const p = await picture(new Blob([big], { type: "image/svg+xml" }), 2400, false);
    pdf.image(p, Math.min(w, wh ? +wh[1] * 0.75 : w), h, center);
  };

  pdf.heading(`${code}${d.title ? " · " + str(d.title) : ""}`, 1);
  const user = plugin.settings.userName;
  pdf.text([["Project", d.project], ["Date", d.date], ["Status", d.status ?? "Planned"], ["Author", user]].filter(([, v]) => v).map(([k, v]) => `${k}: ${str(v)}`).join("   ·   "), { grey: 0.25 });
  pdf.text(`Final record made on ${isoDate()} ${nowHM()} (UTC${now.getTimezoneOffset() <= 0 ? "+" : "-"}${Math.abs(now.getTimezoneOffset() / 60)}) with ${plugin.manifest.name} ${plugin.manifest.version}. The original note and files are attached inside this PDF.`, { size: 8, grey: 0.35, after: 8 });

  const sch = schemeDoc(d);
  if (sch) try { await drawing(sch, pdf.width, 170, true); } catch (e) { logError("record scheme", e); }
  const cond = [["Solvent", d.solvent], ["Temperature", d.temperature], ["Time", d.duration], ["Atmosphere", d.atmosphere], ["Scale", calc.refMmol !== null ? fmtMmol(calc.refMmol) : ""], ["Concentration", calc.concentration !== null ? `${calc.concentration.toFixed(3)} M` : ""]].filter(([, v]) => v);
  if (cond.length) pdf.text(cond.map(([k, v]) => `${k}: ${str(v)}`).join("   ·   "));

  pdf.heading("Reagents");
  pdf.table(["Role", "Compound", "CAS / lot", "MW", "equiv", "n", "m", "V"], calc.rows.map((r) => [r.role + (r.limiting ? " (limiting)" : ""), [str(r.src.name) || "–", low(r.formula)].filter(Boolean).join("\n"), [str(r.src.cas), r.src.lot ? "lot " + str(r.src.lot) : "", r.src.purity ? `${str(r.src.purity)}%` : ""].filter(Boolean).join("\n"), r.mw?.toFixed(2) ?? "", r.role === "solvent" ? "" : fmtEq(r), r.mmol === null ? "" : fmtMmol(r.mmol), r.mass === null ? "" : fmtMass(r.mass), r.volume === null ? "" : fmtVol(r.volume)]), [1.5, 3.4, 1.7, 1, 0.8, 1.3, 1.2, 1.2]);
  if (calc.products.length) {
    pdf.heading("Products");
    pdf.table(["Compound", "MW", "Theory", "Isolated", "Yield"], calc.products.map((p) => [[str(p.src.name) || "–", low(p.formula)].filter(Boolean).join("\n"), p.mw?.toFixed(2) ?? "", [p.theoryMmol === null ? "" : fmtMmol(p.theoryMmol), p.theoryMass === null ? "" : fmtMass(p.theoryMass)].filter(Boolean).join(", "), [p.isoMmol === null ? "" : fmtMmol(p.isoMmol), p.isoMass === null ? "" : fmtMass(p.isoMass)].filter(Boolean).join(", "), p.yieldPct === null ? "" : `${p.yieldPct.toFixed(1)}%`]), [3, 1, 2, 2, 1]);
  }
  const how = explainEln(d, calc);
  if (how.length) {
    pdf.heading("How the numbers were calculated", 3);
    pdf.table(["", "Formula", "Numbers", "Result"], how.flatMap((g) => g.steps.map((x, i) => [[i ? "" : g.title, x.what].filter(Boolean).join("\n"), x.rule, x.numbers, x.result + (x.ok ? "" : " (differs from the table)")])), [1.8, 2.4, 3.4, 1.1], 7);
  }
  const smiles = [...calc.rows.filter((r) => r.role !== "solvent"), ...calc.products].map((r) => r.src).filter((c) => c.smiles);
  if (smiles.length) { pdf.heading("Structures as SMILES", 3); for (const c of smiles) pdf.text(`${str(c.name) || "–"}: ${str(c.smiles)}`, { size: 7.5, after: 1 }); }
  if (str(d.procedure).trim()) { pdf.heading("Procedure"); pdf.text(plain(resolve(str(d.procedure), d, calc)).trim()); }

  // ---- the rest of the note
  const linked = new Map<string, TFile>();
  const find = (link: string) => { const f = app.metadataCache.getFirstLinkpathDest(splitEmbed(link).file.split("#")[0], file.path); if (f) linked.set(f.path, f); return f; };
  const show = async (f: TFile, depth: number) => {
    try {
      if (f.extension === "svg") { pdf.image(await picture(new Blob([await app.vault.readBinary(f)], { type: "image/svg+xml" }), 2000, false, 3), pdf.width, 260); return; }
      if (attachKind(f.name) === "image") { pdf.image(await picture(new Blob([await app.vault.readBinary(f)]), 1500, true), pdf.width * 0.72, 300); pdf.text(f.name, { size: 7.5, grey: 0.35 }); return; }
      if (STRUCT.test(f.name)) { await drawing(f.extension.toLowerCase() === "cdx" ? parseCdx(await app.vault.readBinary(f)) : parseAny(await app.vault.read(f), formatForExtension(f.extension)), pdf.width * 0.7, 200); return; }
      if (f.extension === "md" && depth < 2) { await body(await app.vault.cachedRead(f), depth + 1); return; }
      pdf.text(`Attached: ${f.name}`, { style: "i" });
    } catch (e) { pdf.text(`${f.name} could not be shown here (${errMsg(e)}). The file is attached.`, { style: "i" }); }
  };
  const clean = (s: string) => s.replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/!?\[\[([^\]]+)\]\]/g, "$1").replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, "$1 ($2)").replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[\s(])[*_]([^*_]+)[*_](?=[\s).,;:]|$)/g, "$1$2").replace(/<\/?(?:sub|sup|b|i|u|br|small|span|mark)[^>]*>/gi, "").replace(/`([^`]+)`/g, "$1");
  const body = async (src: string, depth: number) => {
    const L = src.replace(/\r/g, "").replace(/^---\n[\s\S]*?\n---(?=\n|$)/, "").split("\n");
    for (let i = 0; i < L.length; i++) {
      const l = L[i], fence = /^\s*(?:>\s*)*(`{3,}|~{3,})\s*([\w-]*)/.exec(l);
      if (fence) {
        let j = i + 1; while (j < L.length && !L[j].replace(/^\s*(?:>\s*)*/, "").startsWith(fence[1])) j++;
        const code = L.slice(i + 1, j).join("\n"), lang = fence[2].toLowerCase(); i = j;
        if (lang === "eln") continue;
        if (["smiles", "mol", "chemedit", "cdxml", "ket", "rxn"].includes(lang)) { try { await drawing(parseAny(code.replace(/^\s*(name|width|height|caption):.*$/gm, "").trim()), pdf.width * 0.6, 180); continue; } catch { /* shown as text */ } }
        if (lang === "chem-attach") { const a = parseAttachBlock(code), f = find(a.file); if (f) await show(f, depth); else pdf.text(`Attached file not found: ${a.file}`, { style: "i" }); if (a.caption) pdf.text(a.caption, { size: 8.5 }); continue; }
        if (code.trim()) pdf.text(`[${lang || "code"}]\n${code}`, { size: 7.5, indent: 10, grey: 0.25 });
        continue;
      }
      const h = /^(#{1,6})\s+(.*)$/.exec(l);
      if (h) { pdf.heading(clean(h[2]), Math.min(3, h[1].length + depth)); continue; }
      if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] ?? "")) {
        const cells = (x: string) => x.trim().replace(/^\||\|$/g, "").replace(/\\\|/g, "\uE000").split("|").map((c) => clean(c.replace(/\uE000/g, "|").trim()));
        const head = cells(l), rows: string[][] = []; i += 2;
        while (i < L.length && /^\s*\|/.test(L[i])) rows.push(cells(L[i++])); i--;
        pdf.table(head, rows.map((r) => head.map((_, k) => r[k] ?? "")), head.map(() => 1)); continue;
      }
      const embeds = [...l.matchAll(/!\[\[([^\]]+)\]\]/g)], rest = l.replace(/!\[\[[^\]]+\]\]/g, "").trim();
      if (rest) { const li = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(l); if (li && !embeds.length) pdf.text(`${/\d/.test(li[2]) ? li[2] : "•"} ${clean(li[3])}`, { indent: 8 + Math.min(40, li[1].length * 4), after: 1 }); else pdf.text(clean(rest.replace(/^>\s?/, "")), { style: /^\*[^*].*[^*]\*$/.test(rest) ? "i" : "n" }); }
      else if (!embeds.length) pdf.space(3);
      for (const e of embeds) { const f = find(e[1]); if (f) await show(f, depth); else pdf.text(`File not found: ${e[1]}`, { style: "i" }); }
      // a linked (not embedded) file belongs to the record, a linked note does not
      for (const e of l.replace(/!\[\[[^\]]+\]\]/g, "").matchAll(/\[\[([^\]]+)\]\]/g)) { const f = find(e[1]); if (f?.extension === "md") linked.delete(f.path); }
    }
  };
  const after = text.slice(m.index + m[0].length), before = text.slice(0, m.index);
  await body(before, 0); await body(after, 0);

  // ---- originals: the note, the files it shows and everything else in the experiment's folder
  const dir = ownFolder(file), done = earlier(d);
  for (const f of dir ? filesIn(dir, file) : []) linked.set(f.path, f);
  const inside: PdfFile[] = [{ name: file.name, data: new TextEncoder().encode(text), type: "text/markdown", note: "Original note" }];
  const files: FinalRecord["files"] = [{ name: file.name, size: inside[0].data.length, hash: noteHash, inside: true }];
  let sum = 0;
  for (const f of [...linked.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (done.has(f.name) || f.extension === "tsr" || f.extension === "eln" || f.path === file.path) continue;
    const data = new Uint8Array(await app.vault.readBinary(f)), fits = sum + data.length <= MAX_INSIDE;
    let name = f.name; for (let n = 2; files.some((x) => x.name === name); n++) name = `${f.basename} (${n}).${f.extension}`;
    if (fits) { sum += data.length; inside.push({ name, data, type: TYPES[f.extension.toLowerCase()] ?? "application/octet-stream" }); }
    files.push({ name, size: data.length, hash: await sha256(data), inside: fits });
  }
  pdf.heading("Files and checksums");
  pdf.table(["File", "Size", "SHA-256", "In this PDF"], files.map((f) => [f.name, size(f.size), f.hash, f.inside ? "yes" : "no, too large"]), [2.4, 0.8, 5, 0.9], 7);
  const changes = Array.isArray(d.changes) ? (d.changes as unknown[]).map(str) : [];
  if (changes.length) { pdf.heading("Change log"); for (const c of changes) pdf.text(c, { size: 8, after: 1 }); }
  pdf.sign([`Author${user ? ": " + user : ""} (date, signature)`, "Witness, read and understood (name, date, signature)"]);
  return { bytes: await pdf.bytes({ title: `${code} final record`, author: user || undefined, footer: `${code} · note SHA-256 ${noteHash.slice(0, 32)}…`, files: inside, date: now }), files, noteHash };
}

interface Logged { name: string; hash: string; stamp?: string }
const LINE = /final record: (.+?\.pdf), SHA-256 ([0-9a-f]{64})(?:, time stamp (.+?\.tsr))?/;
const logged = (d: ElnData): Logged[] => (Array.isArray(d.changes) ? (d.changes as unknown[]).map(str) : []).flatMap((c) => { const m = LINE.exec(c); return m ? [{ name: m[1], hash: m[2], stamp: m[3] }] : []; });
const earlier = (d: ElnData) => new Set(logged(d).flatMap((r) => [r.name, r.stamp ?? ""]));

/** Ask the time stamp service. It gets the checksum and nothing else. */
async function askStamp(url: string, hash: string): Promise<{ answer: Uint8Array; time: Date }> {
  const q = stampRequest(hash, crypto.getRandomValues(new Uint8Array(8)));
  const r = await askOnline({ url, method: "POST", contentType: "application/timestamp-query", body: q.buffer as ArrayBuffer, headers: { Accept: "application/timestamp-reply" }, throw: false });
  if (r.status !== 200) throw new Error(`the service answered ${r.status}`);
  const answer = new Uint8Array(r.arrayBuffer);
  return { answer, time: stampTime(answer, hash) };
}

const text = (v: unknown) => typeof v === "string" ? v : "";
const stampUrl = (plugin: ChemEditPlugin): string => text((plugin.settings.recordStamp === "own" ? plugin.settings.recordStampUrl : plugin.settings.recordStamp) ?? "");
export const where = (plugin: ChemEditPlugin, file: TFile) => ownFolder(file)?.path ?? mediaFolderFor(file, plugin.settings.elnMediaFolder);

/** Build, save, stamp and log. A record is never overwritten. */
export async function makeRecord(plugin: ChemEditPlugin, file: TFile, o: { lock: boolean; stamp: boolean }): Promise<TFile> {
  const app = plugin.app, when = `${isoDate()} ${nowHM()}`;
  if (o.lock) await noteInLog(app, file, (d) => { if (!isLocked(d)) lock(d, when); });
  const r = await buildRecord(plugin, file), hash = await sha256(r.bytes), dir = where(plugin, file);
  if (dir) await ensureFolder(app, dir);
  const base = `${file.basename} final record ${isoDate()}`.replace(/[\\/:*?"<>|#^[\]]/g, "-");
  const pdf = await saveBinary(app, dir, `${base}.pdf`, new Blob([r.bytes as Uint8Array<ArrayBuffer>], { type: "application/pdf" }));
  let stamp = "";
  if (o.stamp && stampUrl(plugin)) {
    try {
      const s = await askStamp(stampUrl(plugin), hash);
      const f = await app.vault.createBinary(normalizePath(`${pdf.path}.tsr`), s.answer.buffer.slice(s.answer.byteOffset, s.answer.byteOffset + s.answer.byteLength) as ArrayBuffer);
      stamp = `, time stamp ${f.name} (${s.time.toISOString().slice(0, 19).replace("T", " ")} UTC)`;
    } catch (e) { new Notice(`The record is saved, but there is no time stamp: ${errMsg(e)}`, 10000); }
  }
  await noteInLog(app, file, (d) => log(d, when, `final record: ${pdf.name}, SHA-256 ${hash}${stamp}`));
  return pdf;
}

export class RecordModal extends Modal {
  constructor(private plugin: ChemEditPlugin, private file: TFile) { super(plugin.app); }
  onOpen() { void this.draw(); }
  private async draw() {
    const c = this.contentEl, url = stampUrl(this.plugin), d = await readEln(this.app, this.file);
    this.titleEl.setText(`Final record of ${this.file.basename}`);
    c.empty();
    if (!d) { c.createEl("p", { text: "This note has no experiment table." }); return; }
    c.createEl("p", { text: "Makes one PDF with the scheme, tables, text and pictures. The original note and files are attached inside it. Its checksum is written into the note, so any later change to the PDF can be found." });
    let locked = !isLocked(d), stamp = !!url;
    if (locked) new Setting(c).setName("Lock the experiment").setDesc("Analytical data and the conclusion can still be added; make a new record after that.").addToggle((t) => t.setValue(true).onChange((v) => { locked = v; }));
    if (url) new Setting(c).setName("Trusted time stamp").setDesc(`Sends only the checksum to ${url.replace(/^https?:\/\//, "")}. The answer proves that this PDF existed at that time.`).addToggle((t) => t.setValue(true).onChange((v) => { stamp = v; }));
    else if (this.plugin.settings.recordStamp !== undefined) c.createEl("p", { cls: "ce-lab-muted", text: "A trusted time stamp can be switched on in the settings." });
    c.createEl("p", { cls: "ce-lab-muted", text: "For a patent or a dispute, also sign the PDF: with your institution's digital signature, or on paper with a witness. The last page has the lines for it." });
    const old = logged(d);
    const row = c.createDiv({ cls: "chemedit-modal-buttons ce-modal-row-end" });
    if (old.length) row.createEl("button", { text: `Check ${old.length === 1 ? "the earlier record" : `${old.length} earlier records`}` }).onclick = () => { void checkRecords(this.plugin, this.file).then((t) => { new Notice(t, 12000); }); };
    const ok = row.createEl("button", { text: "Make final record", cls: "mod-cta" });
    ok.onclick = async () => {
      ok.disabled = true; ok.setText("Working…");
      try {
        const f = await makeRecord(this.plugin, this.file, { lock: locked, stamp });
        this.close(); new Notice(`Saved ${f.name}`);
        await this.app.workspace.getLeaf("tab").openFile(f);
      } catch (e) { logError("final record", e); ok.disabled = false; ok.setText("Make final record"); new Notice(`Could not make the record: ${errMsg(e)}`, 10000); }
    };
  }
  onClose() { this.contentEl.empty(); }
}

/** Compare the saved records with the checksums in the note. */
export async function checkRecords(plugin: ChemEditPlugin, file: TFile): Promise<string> {
  const app = plugin.app, d = await readEln(app, file), all = d ? logged(d) : [];
  if (!all.length) return "This experiment has no final record yet.";
  const out: string[] = [];
  for (const r of all) {
    const f = app.metadataCache.getFirstLinkpathDest(r.name, file.path);
    if (!f) { out.push(`${r.name}: file not found`); continue; }
    if ((await sha256(new Uint8Array(await app.vault.readBinary(f)))) !== r.hash) { out.push(`${r.name}: CHANGED since it was made`); continue; }
    let t = "unchanged";
    if (r.stamp) {
      const s = app.metadataCache.getFirstLinkpathDest(r.stamp, file.path);
      try { t += s ? `, time stamp of ${stampTime(new Uint8Array(await app.vault.readBinary(s)), r.hash).toISOString().slice(0, 16).replace("T", " ")} UTC belongs to it` : ", time stamp file not found"; } catch (e) { t += `, time stamp: ${errMsg(e)}`; }
    }
    out.push(`${r.name}: ${t}`);
  }
  return out.join("\n");
}
