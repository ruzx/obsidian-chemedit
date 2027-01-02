// Reading the structure files of the vault, also ChemDraw's binary .cdx, and finding a free name for a new one.
import { App, TFile, normalizePath } from "obsidian";
import type { ChemDoc } from "../chem/model";
import { parseAny, formatForExtension, serialize } from "../chem/index";
import { parseCdx } from "../chem/cdx";

const isCdxFile = (f: TFile) => f.extension.toLowerCase() === "cdx";

/** The drawing in a structure file. */
export async function readDrawing(app: App, file: TFile): Promise<ChemDoc> {
  return isCdxFile(file) ? parseCdx(await app.vault.readBinary(file)) : parseAny(await app.vault.read(file), formatForExtension(file.extension));
}
/** The same as text: a .cdx file as the CDXML it stands for. */
export async function readStructureText(app: App, file: TFile): Promise<string> {
  return isCdxFile(file) ? serialize(parseCdx(await app.vault.readBinary(file)), "cdxml") : app.vault.cachedRead(file);
}

/** A path that does not exist yet: "a.cdxml", "a 2.cdxml", … */
export function freePath(app: App, folder: string, stem: string, ext: string): string {
  const base = (folder && folder !== "/" ? folder.replace(/\/+$/, "") + "/" : "") + stem;
  let path = normalizePath(`${base}.${ext}`);
  for (let n = 2; app.vault.getAbstractFileByPath(path); n++) path = normalizePath(`${base} ${n}.${ext}`);
  return path;
}
