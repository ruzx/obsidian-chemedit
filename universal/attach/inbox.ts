// Filing files by the experiment code in their name ("EXP-450_1H.jdx", "IMG EXP450 tlc.jpg" → EXP-450),
// and the Markdown that shows an attached file in an experiment note.
import { attachKind } from "./view";

const esc = (s: string) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

/** Experiment numbers named in a file name, e.g. [450] for "EXP-450_1H.jdx" with prefix EXP. */
export function codeNumbersIn(name: string, prefix: string): number[] {
  const re = new RegExp(`(?:^|[^a-z0-9])${esc(prefix)}[-_ ]?0*(\\d+)(?![0-9])`, "gi");
  const out: number[] = [];
  for (const m of name.matchAll(re)) out.push(parseInt(m[1]));
  return out;
}

/** The experiment a file belongs to: the first code in its name that matches an experiment (by number). */
export function matchExperiment<T extends { code: string }>(name: string, prefix: string, exps: T[]): T | null {
  const nums = codeNumbersIn(name, prefix);
  if (!nums.length) return null;
  // "EXP-450" itself first, then a note or folder with a title behind the code ("EXP-450 Suzuki")
  for (const tail of ["$", "[ _]"]) {
    const re = new RegExp(`^${esc(prefix)}[-_ ]?0*(\\d+)${tail}`, "i");
    for (const n of nums) {
      const hit = exps.find((e) => { const m = re.exec(e.code.trim()); return !!m && parseInt(m[1]) === n; });
      if (hit) return hit;
    }
  }
  return null;
}

/** Highest experiment number among these names; 0 when there is none. */
export function lastNumber(names: string[], prefix: string): number {
  const re = new RegExp(`^${esc(prefix)}[-_ ]?(\\d+)`, "i");
  return names.reduce((m, x) => Math.max(m, parseInt(re.exec(x)?.[1] ?? "0")), 0);
}

/** A code written like the existing ones: RS253 next to RS252, EXP-007 next to EXP-006. */
export function formatCode(n: number, prefix: string, names: string[]): string {
  const re = new RegExp(`^(${esc(prefix)})([-_ ]?)(\\d+)(?=$|[ _])`, "i");
  const all = names.map((x) => re.exec(x)).filter((m): m is RegExpExecArray => !!m).sort((a, b) => parseInt(b[3]) - parseInt(a[3]));
  if (!all.length) return `${prefix}${/[-_ ]$/.test(prefix) ? "" : "-"}${String(n).padStart(3, "0")}`;
  const padded = all.find((m) => m[3].startsWith("0"));
  return `${all[0][1]}${all[0][2]}${String(n).padStart(padded ? padded[3].length : 0, "0")}`;
}

/** Markdown for an attached file: images as ![[…]], spectra / tables / PDFs as a chem-attach block, other files as a link. */
export function attachMarkdown(name: string, caption = ""): string {
  const k = attachKind(name);
  if (k === "image") return `![[${name}]]` + (caption ? `\n*${caption}*` : "");
  if (k === "file") return `[[${name}]]` + (caption ? ` ${caption}` : "");
  return "```chem-attach\nfile: " + name + (caption ? "\ncaption: " + caption : "") + "\n```";
}

/** Obsidian's size suffix: "400x300", "400" (width only) or "x300" (height only). Returns {} when there is none. */
export function parseEmbedSize(s: string | null | undefined): { width?: number; height?: number } {
  const m = /^\s*(\d+)?\s*(?:[x×]\s*(\d+))?\s*$/i.exec(s ?? "");
  if (!m || (!m[1] && !m[2])) return {};
  const w = m[1] ? parseInt(m[1], 10) : undefined, h = m[2] ? parseInt(m[2], 10) : undefined;
  return { ...(w ? { width: w } : {}), ...(h ? { height: h } : {}) };
}

/** Split "name.jdx|400x300" into the file name and its size. */
export function splitEmbed(link: string): { file: string; width?: number; height?: number } {
  const clean = link.replace(/^!?\[\[|\]\]$/g, "");
  const i = clean.indexOf("|");
  return i < 0 ? { file: clean.trim() } : { file: clean.slice(0, i).trim(), ...parseEmbedSize(clean.slice(i + 1)) };
}

/** Read the options of a chem-attach block ("file: x.jdx", "caption: …", "height: 300", "width: 400", "size: 400x300"). */
export function parseAttachBlock(src: string): { file: string; caption: string; height?: number; width?: number } {
  const o: Record<string, string> = {};
  for (const line of src.split(/\r?\n/)) { const m = /^\s*([a-z]+)\s*:\s*(.*)$/i.exec(line); if (m) o[m[1].toLowerCase()] = m[2].trim(); }
  const first = (o.file ?? o.path ?? src.trim().split(/\r?\n/)[0] ?? "");
  const link = splitEmbed(first);
  const size = parseEmbedSize(o.size);
  const h = parseInt(o.height ?? ""), w = parseInt(o.width ?? "");
  return { file: link.file, caption: o.caption ?? "", height: isFinite(h) ? h : size.height ?? link.height, width: isFinite(w) ? w : size.width ?? link.width };
}
