// Supporting Information (SI) draft from experiment notes: one entry per product with the procedure from the lab
// book, the isolated amount and yield, and the characterisation data in ACS style. Plain Markdown, so it can be a
// note (Obsidian / ChemEdit) and be copied into Word. Shared by the Obsidian plugin and the desktop app.
import { calculateEln, characterizationTemplate, type ElnCalc, type ElnData } from "./eln";
import { draft, plain, productSentence, resolve } from "./procedure";
import { str } from "./util";

export interface SiExperiment { code: string; data: ElnData; body: string }
export interface SiOptions { title?: string; author?: string; date?: string }

/** Text of a "## Heading" section whose title matches, up to the next heading of the same or higher level. */
export function sectionText(body: string, title: RegExp): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let level = 0;
  const out: string[] = [];
  for (const l of lines) {
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) {
      if (level && h[1].length <= level) break;
      if (!level && title.test(h[2])) { level = h[1].length; continue; }
    }
    if (level) out.push(l);
  }
  return out.join("\n").trim();
}

/** Lab-book text as procedure prose: no date stamps, times, photos, embeds or code blocks. */
export function procedureProse(text: string): string {
  const keep: string[] = [];
  let inFence = false;
  for (const raw of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; continue; }
    if (inFence) continue;
    let l = raw.trim();
    if (!l) continue;
    if (/^\*\*\d{1,2}\.\d{1,2}\.\d{4}.*\*\*$/.test(l)) continue;            // **18.12.2026 (Fri)**
    if (/^!\[\[|^!\[/.test(l)) continue;                                     // images and embeds
    if (/^\*(Photo|TLC)\b/i.test(l)) continue;                               // photo captions
    l = l.replace(/^(\d+\.|[-*+])\s+/, "")                                   // list markers
      .replace(/\s*\((?:Start|End):?\s*\d{1,2}:\d{2}\)/gi, "")               // (Start: 09:30)
      .replace(/\s*\(\d{1,2}:\d{2}\)/g, "")                                  // (14:05)
      .replace(/^\*Observation[^*]*\*:?\s*/i, "")
      .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1")
      .replace(/<[^>]+>/g, "")
      .trim();
    if (l) keep.push(/[.!?]$/.test(l) ? l : l + ".");
  }
  return keep.join(" ");
}

/** Characterisation lines that hold data (¹H NMR … δ 7.26 …), not empty templates. */
function dataLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const l = raw.replace(/^\s*[-*+]\s+/, "").trim();
    if (!/(NMR|HRMS|MS\b|IR\b|m\.?p\.?|R\s*f|Rf|\[α\]|EA|Anal\.|HPLC|GC)/i.test(l)) continue;
    const after = l.replace(/^.*?(δ|m\/z:|found|cm⁻¹|cm-1|°C|=)\s*/i, "");
    if (!after || after === l && /δ\s*$/.test(l) || /found\s*$/i.test(l) || /δ\s*$/.test(l)) continue;
    out.push(l);
  }
  return out;
}

const WORKUP = /\b(extract|chromatograph|filter|filtrat|crystalli|concentrat|evaporat|purif|removed under|quench)/i;
/** Procedure of one experiment: the one kept with the table, else the lab book, else a draft from the table. */
function procedureOf(e: SiExperiment, calc: ElnCalc): { text: string; product: boolean } {
  const work = procedureProse(sectionText(e.body, /work-?up|purification/i));
  const saved = str(e.data.procedure).trim(), notes = saved ? "" : procedureProse(sectionText(e.body, /experimental|procedure/i));
  if (notes) return { text: [notes, work].filter(Boolean).join(" "), product: false };
  const t = saved || (calc.refMmol !== null ? draft(e.data, calc) : "");
  if (!t) return { text: work, product: false };
  const at = productSentence(t, calc), show = (s: string) => plain(resolve(s, e.data, calc)).trim();
  const before = show(at < 0 ? t : t.slice(0, at)), add = work && !WORKUP.test(before) ? work : "";
  return { text: [before, add, at < 0 ? "" : show(t.slice(at))].filter(Boolean).join(" "), product: at >= 0 };
}

const fmt = (v: number | null, d: number) => (v === null || !isFinite(v) ? "" : v.toFixed(d));

/** The SI draft as Markdown. Products without a structure or amount are still listed, with gaps marked [ ]. */
export function buildSupportingInfo(exps: SiExperiment[], opts: SiOptions = {}): string {
  const out: string[] = [];
  out.push(`# ${opts.title ?? "Supporting Information"}`, "");
  if (opts.author || opts.date) out.push([opts.author, opts.date].filter(Boolean).join(" · "), "");
  out.push("## General information", "",
    "[ ] Reagents and solvents (suppliers, purification), reaction set-up, TLC and column chromatography, instruments " +
    "(NMR field and solvent referencing, HRMS ionisation), and how yields were determined.", "");
  // overview table
  out.push("## Overview", "", "| Experiment | Compound | Isolated | Yield |", "|---|---|---|---|");
  const entries: string[] = [];
  for (const e of exps) {
    const calc = calculateEln(e.data);
    calc.products.forEach((p, i) => {
      const name = String(p.src.name || `Product ${i + 1}`);
      out.push(`| ${e.code} | ${name} | ${p.isoMass !== null ? fmt(p.isoMass, 1) + " mg" : "–"} | ${p.yieldPct !== null ? fmt(p.yieldPct, 0) + "%" : "–"} |`);
      const block: string[] = [];
      block.push(`### ${name} (${e.code})`, "");
      if (p.src.smiles) block.push("```smiles", String(p.src.smiles), "```", "");
      const { text, product } = procedureOf(e, calc);
      block.push(text || "[ ] Procedure.", "");
      const amount = [p.isoMass !== null ? `${fmt(p.isoMass, 1)} mg` : "", p.isoMmol !== null ? `${fmt(p.isoMmol, 3)} mmol` : "", p.yieldPct !== null ? `${fmt(p.yieldPct, 0)}%` : ""].filter(Boolean).join(", ");
      if (!product) block.push(`${name} was obtained as [ ] (${amount || "[ ] mg, [ ] mmol, [ ]%"}).`, "");
      const analytical = sectionText(e.body, /analytical|characteri/i);
      let data = dataLines(analytical);
      if (!data.length && p.src.smiles) data = characterizationTemplate(String(p.src.smiles)).split("\n").filter(Boolean).map((l) => l + " [ ]");
      if (calc.products.length > 1 && data.length) block.push(`*(characterisation data as recorded for ${e.code})*`, "");
      for (const l of data) block.push(l, "");
      const files = [...e.body.matchAll(/!\[\[([^\]|]+)/g), ...e.body.matchAll(/^file:\s*(.+)$/gm)].map((m) => m[1].trim())
        .filter((f) => /\.(jdx|dx|pdf|png|jpe?g|mnova|zip|fid)$/i.test(f) && !/photo|tlc/i.test(f));
      if (files.length) block.push(`Spectra: ${[...new Set(files)].join(", ")}`, "");
      entries.push(block.join("\n"));
    });
  }
  out.push("", "## Experimental procedures and characterisation data", "", ...entries);
  out.push("", "*Draft generated from the lab notebook. Fill in the [ ] gaps and check every number before submission.*", "");
  return out.join("\n");
}
