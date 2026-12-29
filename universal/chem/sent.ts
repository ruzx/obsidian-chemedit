// What an online request carries, in words: for the list "What was sent online". No network code here.
export interface Sent {
  at: number;
  /** the service, e.g. pubchem.ncbi.nlm.nih.gov */
  host: string;
  why: string;
  /** the name, structure or checksum that left this device */
  what: string;
  /** "browser" = a page that was opened in the browser */
  how: "request" | "browser";
  /** HTTP status, 0 = no answer */
  status?: number;
}

const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, "%20")); } catch { return s; } };
const WHY: Array<[RegExp, string]> = [
  [/pug_view.*GHS/i, "Hazard symbols"], [/synonyms/i, "CAS number"], [/IUPACName|\/Title\//i, "Name of a structure"],
  [/\/cids\//i, "PubChem number"], [/MolecularWeight|\/mw$|\/formula$/i, "Formula and mass"], [/SMILES|\.smi$|\/smiles$/i, "Structure for a name"],
];

export function describeRequest(url: string, o: { body?: unknown; contentType?: string; browser?: boolean } = {}): Omit<Sent, "at" | "status"> {
  const how = o.browser ? "browser" : "request";
  let u: URL;
  try { u = new URL(url); } catch { return { host: "", why: "Other", what: url, how }; }
  const host = u.hostname;
  if (o.contentType === "application/timestamp-query") return { host, why: "Time stamp", what: "Checksum of the PDF (SHA-256)", how };
  const p = u.pathname.split("/").filter(Boolean), after = (k: string) => { const i = p.indexOf(k); return i >= 0 && p[i + 1] ? dec(p[i + 1]) : ""; };
  let what = "";
  const body = typeof o.body === "string" ? o.body : "";
  if (body) what = dec(body.replace(/^\w+=/, ""));
  else if (/pubchem/.test(host) && !o.browser) what = after("name") || after("cid") || after("compound") && (p.includes("smiles") ? dec(p[p.indexOf("smiles") + 1] ?? "") : after("compound"));
  else if (/opsin/.test(host)) what = after("opsin").replace(/\.smi$/, "");
  else if (/cactus/.test(host)) what = after("structure");
  // anything else is shown as it is: nothing may be left out
  if (!what) what = dec(u.pathname + u.search + u.hash);
  return { host, why: o.browser ? "Page opened in the browser" : WHY.find(([re]) => re.test(u.pathname + u.search))?.[1] ?? "Other", what, how };
}

/** The list as text, one line for each request (tab-separated). */
export const sentText = (l: Sent[]) => ["Time\tService\tPurpose\tSent\tAnswer", ...l.map((s) => [new Date(s.at).toISOString(), s.host, s.why, s.what, s.how === "browser" ? "" : s.status || "none"].join("\t"))].join("\n");
