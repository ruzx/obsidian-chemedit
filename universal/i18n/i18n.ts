// Which language ChemEdit shows. The source is English; the build (i18n-plugin.mjs) puts t() around every text that goes
// on the screen, and t() looks the finished text up in <code>.json. A text without a translation stays English,
// and nothing here can throw: a wrong translation must never stop the plugin. Notes, files and data never pass through t().
import * as obsidian from "obsidian";
import { LANGUAGES } from "./languages";

type Table = { exact: Map<string, string>; patterns: { re: RegExp; head: string; to: string; size: number }[] };

let table: Table | null = null;
let code = "en";
const cache = new Map<string, string>();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Languages for the setting: { auto, en, zh … }, each written in its own language. */
export const languageChoices = (): Record<string, string> => ({ auto: "Automatic (as in Obsidian)", en: "English", ...Object.fromEntries(Object.entries(LANGUAGES).map(([k, v]) => [k, v.name])) });
export const currentLanguage = () => code;

/** Language code of Obsidian ("zh-TW" …): getLanguage() since 1.8, before that the language of its dates. */
export function obsidianLanguage(): string {
  try { const o = obsidian as unknown as { getLanguage?: () => string; moment?: { locale(): string } }; return o.getLanguage?.() || o.moment?.locale() || "en"; } catch { return "en"; }
}

/** choice = the setting ("auto", "en", "zh" …); obsidian = obsidianLanguage(). Unknown languages give English. */
export function setLanguage(choice: string | undefined, obsidian = "en"): string {
  const want = (!choice || choice === "auto" ? obsidian : choice).toLowerCase();
  code = LANGUAGES[want] ? want : LANGUAGES[want.split(/[-_]/)[0]] ? want.split(/[-_]/)[0] : "en";
  cache.clear();
  table = null;
  if (code !== "en") try { table = build(LANGUAGES[code].texts); } catch (e) { console.error("ChemEdit: language file", code, e); code = "en"; }
  return code;
}

function build(texts: Record<string, string>): Table {
  const exact = new Map<string, string>(), patterns: Table["patterns"] = [];
  for (const [en, to] of Object.entries(texts)) {
    if (typeof to !== "string" || !to) continue;
    if (!/\{\d\}/.test(en)) { exact.set(en.trim(), to); continue; }
    const fixed = en.replace(/\{\d\}/g, "");
    if (!/\p{L}{2}/u.test(fixed)) continue; // nothing but placeholders and signs: would match anything
    const parts = en.trim().split(/(\{\d\})/);
    patterns.push({ re: new RegExp("^" + parts.map((p) => (/^\{\d\}$/.test(p) ? `(?<p${p[1]}>[\\s\\S]*?)` : esc(p))).join("") + "$"), head: parts[0], to, size: fixed.length });
  }
  patterns.sort((a, b) => b.size - a.size); // the most specific pattern wins
  return { exact, patterns };
}

function find(s: string, deep: number): string | null {
  const hit = table!.exact.get(s);
  if (hit !== undefined) return hit;
  for (const p of table!.patterns) {
    if (p.head && !s.startsWith(p.head)) continue;
    const m = p.re.exec(s);
    if (m) return p.to.replace(/\{(\d)\}/g, (_, i) => { const v = m.groups?.["p" + i] ?? ""; return deep ? part(v, deep - 1) : v; });
  }
  return null;
}
const PARTS = [" · ", "\n", " — ", ", "];
/** Signs and counts around a known text: "⚠ Low stock", "+ Add item", "Planned 3", "m (auto) ▾"; or several known texts in a row. */
function pieces(s: string): string | null {
  const m = /^([^\p{L}({[]*)([\s\S]*?)(\s*[\d.,]+\s?%?|\s*[▾▸▴→…:]+)?$/u.exec(s);
  if (m && (m[1] || m[3])) { const f = find(m[2], 1); if (f !== null) return m[1] + f + (m[3] ?? ""); }
  for (const sep of PARTS) if (s.includes(sep)) {
    let known = 0;
    const out = s.split(sep).map((x) => { const v = x.trim(), f = v && (find(v, 1) ?? pieces(v)); if (f) { known++; return x.replace(v, () => f); } return x; });
    // a list with commas may be a sentence or data: every part must be known
    if (known && (sep !== ", " || known === out.length)) return out.join(sep);
  }
  return null;
}
/** A filled-in value is translated only when it is a known text itself (a status, a second sentence …). */
const part = (v: string, deep: number) => { const s = v.trim(); return s.length > 2 && /[A-Za-z]{2}/.test(s) ? v.replace(s, () => find(s, deep) ?? s) : v; };

/** The text in the chosen language; anything that is not a known text comes back unchanged. */
export function t<T>(value: T): T {
  if (!table || typeof value !== "string" || value.length > 2000) return value;
  const known = cache.get(value);
  if (known !== undefined) return known as unknown as T;
  let out: string = value;
  try { const s = value.trim(); if (s) { const f = find(s, 2) ?? pieces(s); if (f !== null) out = value.replace(s, () => f); } } catch { out = value; }
  if (cache.size > 5000) cache.clear();
  cache.set(value, out);
  return out as unknown as T;
}

/** A day in words, "Monday, 28 December 2026"; other languages in their own way. For the screen only. */
export function tDate(d: Date, english: string): string {
  if (!table) return english;
  try { return d.toLocaleDateString(code, { weekday: "long", year: "numeric", month: "long", day: "numeric" }); } catch { return english; }
}

/** Labels of a dropdown; the values that are stored stay as they are. */
export function tOptions<T extends Record<string, string>>(o: T): T {
  return table && o ? (Object.fromEntries(Object.entries(o).map(([k, v]) => [k, t(v)])) as T) : o;
}

/** Text between the tags and in tooltips of an HTML piece; drawings inside it are left alone. */
export function tHtml(html: string): string {
  if (!table || typeof html !== "string") return html;
  if (!html.includes("<")) return t(html);
  return html.split(/(<svg[\s\S]*?<\/svg>|<style[\s\S]*?<\/style>)/).map((piece, i) => (i % 2 ? piece : piece
    .replace(/(^|>)([^<>]+)(?=<|$)/g, (_, a: string, x: string) => a + t(x))
    .replace(/( (?:title|placeholder|aria-label)=")([^"<>]+)(?=")/g, (_, a: string, x: string) => a + t(x).replace(/"/g, "&quot;")))).join("");
}
