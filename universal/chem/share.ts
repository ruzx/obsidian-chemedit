// "Share link": an experiment inside a web address. The data sits behind the "#", which browsers do not send to the server.
// Links made by ChemEdit 1.x (only reactants and products) are read too, and the 1.x page can read these.

import { ElnCalc, ElnCompound, ElnData, Role, calculateEln } from "./eln";
import { escapeText, plain, resolve } from "./procedure";
import { str } from "./util";

export const SHARE_PAGE = "https://ruzx.github.io/elnviewer.html";
const CONDITIONS = ["temperature", "duration", "atmosphere", "solvent", "conditions"] as const;
const TEXTS = ["code", "title", "date", "status", ...CONDITIONS] as const;
const AMOUNTS = ["volume", "density", "molarity", "purity"] as const;

const round = (v: number | null) => (v === null || !isFinite(v) ? null : +v.toPrecision(6));

export function shareLink(d: ElnData, calc: ElnCalc = calculateEln(d)): string {
  const id = () => Math.random().toString(36).slice(2, 9);
  const more = (c: ElnCompound) => { const o: Record<string, number> = {}; for (const k of AMOUNTS) { const v = Number(c[k]); if (v > 0) o[k] = v; } return o; };
  const out: Record<string, unknown> = {
    reactants: calc.rows.map((r) => ({ id: id(), smiles: r.src.smiles ?? "", name: r.src.name || r.formula || "Compound", mw: round(r.mw) ?? 0, eq: r.eq, mmol: round(r.mmol), mass: round(r.mass), mass_isolated: null, yield: null, theory_mmol: null, ...more(r.src), role: r.role, ...(r.limiting ? { limiting: true } : {}) })),
    products: calc.products.map((p) => ({ id: id(), smiles: p.src.smiles ?? "", name: p.src.name || p.formula || "Compound", mw: round(p.mw) ?? 0, eq: Number(p.src.eq) || 1, mmol: null, mass: null, mass_isolated: round(p.isoMass), yield: p.yieldPct === null ? null : +p.yieldPct.toFixed(1), theory_mmol: round(p.theoryMmol) })),
  };
  for (const k of TEXTS) { const v = str(d[k]).trim(); if (v) out[k] = v; }
  if (d.procedure) out.procedure = plain(resolve(d.procedure, d, calc));
  const bytes = new TextEncoder().encode(JSON.stringify(out));
  let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  return `${SHARE_PAGE}#eln=${btoa(bin)}`;
}

/** The experiment in a link. Everything in it is written by somebody else, so only known fields of the right kind are taken. */
export function readShared(hash: string): ElnData {
  let code = /#eln=([^&]+)/.exec(hash)?.[1] ?? "";
  if (/%[0-9a-f]{2}/i.test(code)) code = decodeURIComponent(code);
  code = code.replace(/-/g, "+").replace(/_/g, "/").replace(/ /g, "+").replace(/=+$/, "");
  if (!code) throw new Error("There is no experiment in this link.");
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(code), (c) => c.charCodeAt(0)))) as Record<string, unknown>; }
  catch { throw new Error("This link is not complete. Some programs cut long links; ask for it again as a text file or in quotes."); }
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 200) as unknown[] : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
  const n = (v: unknown) => { const x = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return isFinite(x) && x > 0 ? x : undefined; };
  const text = (v: unknown, max = 300) => (typeof v === "string" || typeof v === "number" ? String(v).slice(0, max) : "");
  const role = (v: unknown): Role => (v === "reagent" || v === "catalyst" || v === "solvent" ? v : "reactant");
  const compound = (c: Record<string, unknown>): ElnCompound => {
    const o: ElnCompound = { name: text(c.name) };
    if (c.smiles) o.smiles = text(c.smiles, 4000);
    for (const k of ["eq", "mw", ...AMOUNTS] as const) { const v = n(c[k]); if (v !== undefined) o[k] = v; }
    return o;
  };
  const d: ElnData = {};
  for (const k of TEXTS) { const v = text(raw[k]).trim(); if (v) d[k] = v; }
  const all = list(raw.reactants), lim = Math.max(0, all.findIndex((c) => c.limiting === true));
  d.reactants = all.map((c, i) => {
    const o: ElnCompound = { ...compound(c), role: role(c.role) };
    if (i === lim && o.role !== "solvent") { const mass = n(c.mass), mmol = n(c.mmol); if (mmol) o.mmol = mmol; else if (mass) o.mass = mass; o.is_limiting = true; }
    return o;
  });
  d.products = list(raw.products).map((c) => { const o = compound(c), m = n(c.mass_isolated); if (m) o.mass_isolated = m; else if (n(c.yield)) o.yield = n(c.yield); return o; });
  const p = text(raw.procedure, 20000).trim(); if (p) d.procedure = escapeText(p);
  return d;
}

/** An experiment block to paste into a note. Its status starts again at Planned. */
export function sharedNote(d: ElnData): string {
  const q = (v: unknown) => (typeof v === "number" ? String(v) : JSON.stringify(v));
  const L = ["```eln"];
  for (const k of TEXTS) if (k !== "code" && k !== "date" && k !== "status" && d[k]) L.push(`${k}: ${q(d[k])}`);
  L.push("status: Planned");
  const add = (key: string, list: ElnCompound[]) => {
    if (!list.length) return;
    L.push(`${key}:`);
    for (const c of list) Object.entries(c).filter(([, v]) => v !== undefined && v !== "").forEach(([k, v], i) => L.push(`${i ? "    " : "  - "}${k}: ${typeof v === "boolean" ? String(v) : q(v)}`));
  };
  add("reactants", d.reactants ?? []); add("products", d.products ?? []);
  if (d.procedure) L.push(`procedure: ${q(d.procedure)}`);
  return L.join("\n") + "\n```\n";
}
