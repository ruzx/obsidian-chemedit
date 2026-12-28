// Reading structures and images from the clipboard: ChemDraw (native CDX or MDLCT via the desktop
// app's clipboard), Molfile / SMILES / CDXML / KET text, and images.

import { App, Platform, TFile } from "obsidian";
import { ChemDoc, isEmpty } from "../chem/model";
import { parseAny, detectFormat } from "../chem/index";
import { parseCdx, isCdx, mdlctToMolfile } from "../chem/cdx";

export interface ClipContent {
  /** a parsed structure / scheme */
  doc?: ChemDoc;
  /** where the structure came from */
  source?: "ChemDraw" | "Molfile" | "text";
  /** an image (PNG/JPEG…) */
  image?: { data: ArrayBuffer; ext: string };
  /** plain text that is not chemistry */
  text?: string;
  /** clipboard formats seen (for diagnostics) */
  formats: string[];
}

interface ElectronClipboard { availableFormats(): string[]; readBuffer(f: string): Uint8Array; readImage(): { isEmpty(): boolean; toPNG(): Uint8Array }; readText(): string }

/** The Electron clipboard (desktop app only; it can read ChemDraw's native formats, which the web clipboard hides). */
function electronClipboard(): ElectronClipboard | null {
  if (!Platform.isDesktopApp) return null;
  try {
    const req = (window as unknown as { require?: (m: string) => unknown }).require;
    const e = req?.("electron") as { clipboard?: ElectronClipboard } | undefined;
    return e?.clipboard ?? null;
  } catch { return null; }
}

const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

export type ChemPaste = "auto" | "cdxml" | "smiles" | "mol" | "svg" | "ask" | "off";
export const CHEM_PASTE: Record<ChemPaste, string> = {
  auto: "Automatic (molecule: SMILES, scheme: CDXML)", cdxml: "CDXML (keeps the drawing)", smiles: "SMILES", mol: "Molfile", svg: "SVG picture file", ask: "Ask every time", off: "Do nothing special (picture)",
};

/** Is a ChemDraw drawing on the clipboard? Answers at once, as a paste event cannot wait. */
export function hasChemDraw(): boolean {
  const ec = electronClipboard();
  if (!ec) return false;
  const size = (f: string) => { try { return ec.readBuffer(f).length; } catch { return 0; } };
  return ["ChemDraw Interchange Format", "MDLCT", ...(safe(() => ec.availableFormats()) ?? []).filter((f) => /cdx|chemdraw|mdlct/i.test(f) && !/image|pdf|png|tiff/i.test(f))].some((f) => size(f) > 0);
}

/** Try to read text as chemistry; null if it is ordinary text. */
export function chemFromText(t: string): ChemDoc | null {
  const s = t.trim();
  if (!s) return null;
  const f = detectFormat(s);
  // a single word could be a SMILES ("CCO") — but not ordinary words ("Note"); require a SMILES-ish character or a short element string
  if (f === "smiles" && (/\s/.test(s) || !/[\d=#()[\]@+\-/\\]|^(?:[BCNOSPFI]|Cl|Br){1,4}$/.test(s))) return null;
  try { const d = parseAny(s, f); return isEmpty(d) ? null : d; } catch { return null; }
}

/**
 * Read the clipboard. Pass the paste event when there is one (images and text come from it);
 * on desktop, ChemDraw's CDX / MDLCT formats are read through Electron.
 */
export async function readClip(ev?: ClipboardEvent | null): Promise<ClipContent> {
  const out: ClipContent = { formats: [] };
  const ec = electronClipboard();
  if (ec) {
    let fmts: string[] = [];
    try { fmts = ec.availableFormats(); } catch { /* */ }
    out.formats.push(...fmts);
    // ChemDraw's native format first (lossless: reactions, text, abbreviations), then the Molfile flavour
    const order = [...fmts.filter((f) => /cdx|chemdraw|interchange/i.test(f) && !/image|pdf|tiff|png|emf|wmf/i.test(f)), ...fmts.filter((f) => /mdlct|mdl|molfile|x-mdl/i.test(f))];
    // Windows exposes custom formats only by name: try ChemDraw's well-known names too
    for (const name of ["ChemDraw Interchange Format", "MDLCT", "MDL_Molfile"]) if (!order.includes(name)) order.push(name);
    for (const f of order) {
      let buf: Uint8Array | null = null;
      try { buf = ec.readBuffer(f); } catch { buf = null; }
      if (!buf || !buf.length) continue;
      try {
        if (isCdx(buf)) { out.doc = parseCdx(buf); out.source = "ChemDraw"; break; }
        const txt = /mdlct/i.test(f) ? mdlctToMolfile(buf) : new TextDecoder().decode(buf);
        const d = chemFromText(txt);
        if (d) { out.doc = d; out.source = "Molfile"; break; }
      } catch { /* try the next flavour */ }
    }
  }
  const dt = ev?.clipboardData ?? null;
  if (dt) out.formats.push(...Array.from(dt.types).filter((t) => !out.formats.includes(t)));
  if (!out.doc) {
    let text = dt?.getData("text/plain") ?? (ec ? safe(() => ec.readText()) : "") ?? "";
    if (!dt && !ec && navigator.clipboard?.readText) text = await navigator.clipboard.readText().catch(() => "");
    const d = text ? chemFromText(text) : null;
    if (d) { out.doc = d; out.source = "text"; }
    else if (text.trim()) out.text = text.trim();
  }
  if (!out.doc) {
    // images: from the paste event, the desktop clipboard, or the async clipboard API
    const file = dt ? Array.from(dt.files).find((f) => f.type.startsWith("image/")) : undefined;
    if (file) out.image = { data: await file.arrayBuffer(), ext: file.type.split("/")[1].replace("jpeg", "jpg").replace("svg+xml", "svg") };
    else if (ec) {
      const img = safe(() => ec.readImage());
      if (img && !img.isEmpty()) out.image = { data: ab(img.toPNG()), ext: "png" };
    } else if (!ev && navigator.clipboard?.read) {
      try {
        for (const it of await navigator.clipboard.read()) {
          const t = it.types.find((x) => x.startsWith("image/"));
          if (t) { out.image = { data: await (await it.getType(t)).arrayBuffer(), ext: t.split("/")[1].replace("jpeg", "jpg") }; break; }
        }
      } catch { /* permission denied */ }
    }
    if (out.image) delete out.text;
  }
  return out;
}

function safe<T>(f: () => T): T | null { try { return f(); } catch { return null; } }

/** Save bytes or text as an attachment next to `sourcePath` (Obsidian's attachment settings decide where). */
export async function saveAttachment(app: App, name: string, data: ArrayBuffer | string, sourcePath: string): Promise<TFile> {
  const path = await app.fileManager.getAvailablePathForAttachment(name, sourcePath);
  return typeof data === "string" ? app.vault.create(path, data) : app.vault.createBinary(path, data);
}

export const stamp = () => {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** Save every flavour on the desktop clipboard into a vault folder (to diagnose a ChemDraw paste). */
export async function dumpClipboard(app: App): Promise<string[]> {
  const ec = electronClipboard();
  if (!ec) return [];
  const folder = "ChemEdit clipboard " + stamp();
  await app.vault.createFolder(folder).catch(() => { /* exists */ });
  const out: string[] = [];
  let fmts: string[] = [];
  try { fmts = ec.availableFormats(); } catch { /* */ }
  for (const name of ["ChemDraw Interchange Format", "MDLCT", ...fmts]) {
    if (out.some((o) => o.endsWith(name))) continue;
    let buf: Uint8Array | null = null;
    try { buf = ec.readBuffer(name); } catch { buf = null; }
    if (!buf?.length) continue;
    const ext = isCdx(buf) ? "cdx" : "bin";
    await app.vault.createBinary(`${folder}/${name.replace(/[\\/:*?"<>|]/g, "_")}.${ext}`, ab(buf));
    out.push(name);
  }
  return out;
}
