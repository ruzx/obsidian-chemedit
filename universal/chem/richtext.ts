// Tiny rich-text model for labels: <sub>, <sup>, <b>, <i>, plus shortcuts
//   H_2O  CH_{3}  Fe^{3+}  OH^-          (LaTeX-like, single char or {group})
// and automatic subscripts in chemical formulas (H2SO4 → H₂SO₄, Cs2CO3, Pd(OAc)2).
// Rendered to DOM, SVG <tspan>s and ChemDraw CDXML <s> runs.

export interface Run { t: string; sub?: boolean; sup?: boolean; b?: boolean; i?: boolean; /** colour (#rrggbb) */ c?: string }

const FORMULA = /^(?:[A-Z][a-z]{0,2}\d*|\((?:[A-Z][a-z]{0,2}\d*)+\)\d*|·\d*(?:[A-Z][a-z]?\d*)+)+$/;
const ELEMENTS = new Set("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Th U D Ac Me Et Pr Bu Ph Bn Bz Ts Tf Ms Cy Tol".split(" "));

/** Is `tok` a formula such as H2SO4, Cs2CO3, Pd(OAc)2, NiBr2·glyme? (needs a digit; every symbol a real element) */
export function isFormula(tok: string): boolean {
  const core = tok.split("·")[0];
  if (!/\d/.test(core) || !FORMULA.test(core)) return false;
  const syms = core.match(/[A-Z][a-z]{0,2}/g) ?? [];
  if (!syms.length || !syms.every((s) => ELEMENTS.has(s))) return false;
  // one symbol + a number (P1, C3, S2, B12) is usually a label, not a formula — except real molecules
  if (/^[A-Z][a-z]?\d+$/.test(core)) return SIMPLE_MOLECULES.has(core);
  return true;
}
const SIMPLE_MOLECULES = new Set(["H2", "D2", "N2", "N3", "O2", "O3", "F2", "Cl2", "Br2", "I2", "I3", "P4", "S8", "C60"]);

/**
 * How plain text is formatted as chemistry:
 *  "auto" — formulas only (H2SO4, CH2Cl2, Ph2S+); labels such as P1 or 3a are left alone
 *  "on"   — ChemDraw "Formula" style: every number after a letter or ")" is a subscript, a final +/− a superscript
 *  "off"  — exactly as typed (tags and _/^ still work)
 */
export type FormulaMode = "auto" | "on" | "off";

function push(out: Run[], r: Run) {
  if (!r.t) return;
  const last = out[out.length - 1];
  if (last && !!last.sub === !!r.sub && !!last.sup === !!r.sup && !!last.b === !!r.b && !!last.i === !!r.i && last.c === r.c) last.t += r.t;
  else out.push(r);
}

/** Split formula tokens in plain text into normal/subscript runs. */
function autoFormula(text: string, style: Omit<Run, "t">, out: Run[], mode: FormulaMode = "auto") {
  for (const part of text.split(/(\s+|[,;/–—]|\+(?=\s)|→)/)) {
    if (!part) continue;
    // brackets belong to the formula when they balance — (CD3)2S+, Pd(OAc)2 — otherwise they are punctuation
    const t0 = part.replace(/[.:]+$/, "");
    const balanced = (t0.match(/\(/g) ?? []).length === (t0.match(/\)/g) ?? []).length && /^\(/.test(t0) && /\)\d*[A-Z]/.test(t0);
    const lead = balanced ? "" : /^[([]*/.exec(part)![0], trail = balanced ? part.slice(t0.length) : /[)\].:]*$/.exec(part.slice(lead.length))![0];
    let core = part.slice(lead.length, part.length - trail.length);
    // a charge at the end of a formula (Ph2S+, SO4 2−) becomes a superscript
    const chg = /(\d*[+−-])$/.exec(core)?.[1];
    if (chg && core.length > chg.length && /[A-Za-z)\]]$/.test(core.slice(0, -chg.length)) && (mode === "on" || isFormula(core.slice(0, -chg.length).replace(/$/, "1")) || isFormula(core.slice(0, -chg.length)))) core = core.slice(0, -chg.length);
    else if (chg) { /* not a charge */ }
    const isChg = !!chg && core !== part.slice(lead.length, part.length - trail.length);
    if (mode === "on" && core && /[A-Za-z)]\d/.test(core) && !/^\d/.test(core)) {
      push(out, { ...style, t: lead });
      // digits right after a letter, ')' or ']' are subscripts (checked by hand: no regex lookbehind, which iOS < 16.4 lacks)
      for (const m of core.matchAll(/(·\d+)|(\d+)|([^\d·]+|·)/g)) {
        if (m[1]) push(out, { ...style, t: m[1] });
        else if (m[2]) push(out, { ...style, t: m[2], sub: /[A-Za-z)\]]/.test(core.charAt((m.index ?? 0) - 1)) });
        else push(out, { ...style, t: m[3] });
      }
      if (isChg) push(out, { ...style, t: chg.replace("-", "−"), sup: true });
      push(out, { ...style, t: trail });
    } else if (core && (isFormula(core) || (isChg && /^[A-Z]/.test(core) && isFormula(core + "1")))) {
      push(out, { ...style, t: lead });
      // digits right after a letter or ')' are subscripts; a leading count after '·' (·2H2O) stays normal
      for (const m of core.matchAll(/(·\d+)|(\d+)|([^\d·]+|·)/g)) {
        if (m[1]) push(out, { ...style, t: m[1] });
        else if (m[2]) push(out, { ...style, t: m[2], sub: true });
        else push(out, { ...style, t: m[3] });
      }
      if (isChg) push(out, { ...style, t: chg.replace("-", "−"), sup: true });
      push(out, { ...style, t: trail });
    } else push(out, { ...style, t: part });
  }
}

/** Parse a label into runs. */
/** `shortcuts`: also read _x / ^x (off for ChemDraw text, where "_" and "^" are literal). */
export function richRuns(src: string, auto: boolean | FormulaMode = true, shortcuts = true): Run[] {
  const mode: FormulaMode = auto === true ? "auto" : auto === false ? "off" : auto;
  const out: Run[] = [];
  const st = { sub: 0, sup: 0, b: 0, i: 0 };
  const colors: string[] = [];
  const style = (): Omit<Run, "t"> => ({ ...(st.sub ? { sub: true } : {}), ...(st.sup ? { sup: true } : {}), ...(st.b ? { b: true } : {}), ...(st.i ? { i: true } : {}), ...(colors.length ? { c: colors[colors.length - 1] } : {}) });
  const text = (t: string) => { if (mode !== "off" && !st.sub && !st.sup) autoFormula(t, style(), out, mode); else push(out, { ...style(), t }); };
  const re = shortcuts ? /<\/?(sub|sup|b|i|strong|em)\s*>|([_^])(\{[^}]*\}|[^\s{])|<font\s+color="(#[0-9a-fA-F]{3,8})"\s*>|<\/font\s*>/gi : /<\/?(sub|sup|b|i|strong|em)\s*>|()()<font\s+color="(#[0-9a-fA-F]{3,8})"\s*>|<\/font\s*>/gi;
  let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > last) text(src.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[4]) colors.push(m[4]);
    else if (/^<\/font/i.test(m[0])) colors.pop();
    else if (m[1]) {
      const k = m[1].toLowerCase(), key = k === "strong" ? "b" : k === "em" ? "i" : (k as "sub" | "sup" | "b" | "i");
      st[key] = Math.max(0, st[key] + (m[0][1] === "/" ? -1 : 1));
    } else {
      const v = m[3].startsWith("{") ? m[3].slice(1, -1) : m[3];
      push(out, { ...style(), t: v, [m[2] === "_" ? "sub" : "sup"]: true });
    }
  }
  if (last < src.length) text(src.slice(last));
  return out;
}

export const plainOf = (runs: Run[]) => runs.map((r) => r.t).join("");
const escXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** SVG <tspan> markup for a <text> element. */
export function runsToSvg(runs: Run[]): string {
  let shifted = 0;
  return runs.map((r) => {
    const a: string[] = [];
    const want = r.sub ? 1 : r.sup ? -1 : 0;
    if (want !== shifted) { a.push(`dy="${(want - shifted) * 0.32}em"`); shifted = want; }
    if (r.sub || r.sup) a.push(`font-size="72%"`);
    if (r.b) a.push(`font-weight="bold"`);
    if (r.i) a.push(`font-style="italic"`);
    if (r.c) a.push(`fill="${escXml(r.c)}"`);
    return `<tspan ${a.join(" ")}>${escXml(r.t)}</tspan>`;
  }).join("") + (shifted ? `<tspan dy="${-shifted * 0.32}em"></tspan>` : "");
}

/** ChemDraw CDXML <s> runs (face bits: 1 bold, 2 italic, 32 subscript, 64 superscript). */
export function runsToCdxml(runs: Run[], font = 3, size = 10): string {
  return runs.map((r) => `<s font="${font}" size="${size}" face="${(r.b ? 1 : 0) + (r.i ? 2 : 0) + (r.sub ? 32 : 0) + (r.sup ? 64 : 0)}">${escXml(r.t)}</s>`).join("");
}

/** Append runs as DOM nodes (sub/sup/b/i elements). */
export function appendRuns(el: HTMLElement, runs: Run[]) {
  const doc = el.ownerDocument;
  for (const r of runs) {
    let node: Node = doc.createTextNode(r.t);
    for (const [k, tag] of [["i", "i"], ["b", "b"], ["sup", "sup"], ["sub", "sub"]] as const) {
      if (!r[k]) continue;
      const e = doc.createElementNS("http://www.w3.org/1999/xhtml", tag);
      e.appendChild(node); node = e;
    }
    if (r.c) { const e = doc.createElementNS("http://www.w3.org/1999/xhtml", "span"); e.style.setProperty("color", r.c); e.appendChild(node); node = e; }
    el.appendChild(node);
  }
}
