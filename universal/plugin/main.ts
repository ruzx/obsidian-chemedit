// Host interface for the vendored Universal modules (the "plugin" object they expect).
// In the Ketcher build the real plugin (srcA/main.ts) implements this; structure editing is routed to Ketcher.
import type { Plugin } from "obsidian";
import type { ChemDoc } from "../chem/model";

export interface EditorResult { doc: ChemDoc; smiles: string; molfile: string; native: string; hasText: boolean }
export interface EditorModalOptions { title?: string; saveLabel?: string; [k: string]: unknown }

export interface UniSettings {
  bondLength: number; colorAtoms: boolean; maxWidth: number; maxHeight: number; pngScale: number;
  elnFolder: string; elnPrefix: string; elnSections: string; elnMediaFolder: string; photoMaxPx: number;
  elnTemplate: "classic" | "electro" | "legacy"; userName: string; labFolders: Record<string, string>; charMetrics: string;
  elnFolderNotes: boolean; elnInboxFolder: string; elnInboxAuto: boolean; journalStyle: string; labFeaturesOpen?: boolean;
  plan: { skin: string; edges: string; density: string; formula: string; layout: string };
  lastSystem?: { phase: string; a: string; b: string; ratio: string; additive: string };
  simpleMode: boolean;
  inlineSmilesPrefix: string;
  model3dStyle: "ball" | "stick" | "space" | "wire"; model3dHydrogens: boolean; model3dHeight: number; model3dColours: "soft" | "cpk";
  optimize3d: boolean; xtbPath: string; xtbSolvent: string; files3d: "auto" | "never";
  [k: string]: unknown;
}

export default interface ChemEditPlugin extends Plugin {
  settings: UniSettings;
  /** where "Report a problem" sends issues */
  repoUrl?: string;
  saveSettings(): Promise<void>;
  openEditor(initial: string | ChemDoc | null, onSave: (r: EditorResult) => void | Promise<void>, o?: EditorModalOptions): void;
  svgFor(doc: ChemDoc, o?: { forFile?: boolean; withMeta?: boolean; maxHeight?: number; padding?: number }): string;
  saveExport(name: string, data: string | Blob): Promise<void>;
  resolveName(n: string): Promise<string | null>;
  newExperiment(folder?: string, data?: import("../chem/eln").ElnData): void;
  createExperiment(data: import("../chem/eln").ElnData, folder?: string, code?: string): Promise<import("obsidian").TFile>;
  openLab(page?: string, focus?: string): Promise<void>;
}
