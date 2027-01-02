// Adapter between the Ketcher-based plugin (srcA/main.ts) and the vendored Universal modules (srcA/universal/plugin/*).
// The Universal modules expect a "plugin" object with settings, svgFor, openEditor, saveExport, … (see ./plugin/main.ts).
// Here those are provided on top of the Ketcher plugin: settings are mapped onto the existing Ketcher settings
// (so nothing has to be migrated), and structure editing opens the Ketcher editor.
import { Notice, TFile, normalizePath, type EventRef } from "obsidian";
import type ChemEditPlugin from "../main";
import { KetcherModal } from "../KetcherModal";
import { parseAny, docToSmiles, serialize, docToNative } from "./chem/index";
import { renderSVG, RenderOptions } from "./render/svg";
import { setJournalStyle } from "./chem/journals";
import { contractAbbreviations } from "./chem/abbrev";
import { resolveName as opsinName } from "./plugin/names";
import type { ChemDoc } from "./chem/model";
import type { Reagent } from "./chem/reagents";
import { getCompoundLibrary } from "../SharedEln";
import { showChemicalContextMenu } from "../SharedContextMenu";
import type { ElnData } from "./chem/eln";
import type UniPlugin from "./plugin/main";
import type { EditorResult, EditorModalOptions } from "./plugin/main";
import { PromptModal, experimentTemplate, createExperimentFile, nextExperimentCode } from "./plugin/eln";
import { isoDate, fileStamp } from "./plugin/dates";

/** Universal setting name → Ketcher setting name (same meaning, different key). */
const ALIAS: Record<string, string> = { elnFolder: "elnDirectory", elnMediaFolder: "mediaSavePath", journalStyle: "drawingStyle", nameLookup: "onlineLookup" };

/** Defaults for Universal settings that the Ketcher plugin has never had. */
export const UNI_DEFAULTS = {
  bondLength: 22, colorAtoms: true, maxWidth: 640, maxHeight: 420, photoMaxPx: 1600,
  elnTemplate: "classic", elnLockCompleted: true, userName: "", elnFolderNotes: false, elnInboxFolder: "ELN/Inbox", elnInboxAuto: true, elnPhotoOcr: true, elnShowFiles: true, elnProcedure: true, elnSimple: false, elnRecord: true, recordStamp: "", recordStampUrl: "", backupEvery: "off", backupFolder: "", stockLists: true, chemPaste: "auto",
  model3dStyle: "ball", model3dHydrogens: true, model3dHeight: 300, model3dColours: "soft", optimize3d: true, files3d: "auto",
  charMetrics: "hnmr, cnmr, hrms, ir, mp", calcFolder: "ChemEdit/Calculators",
  plan: { skin: "auto", edges: "curved", density: "comfortable", formula: "auto", layout: "LR" },
} as const;

/** Old Ketcher dashboards stored their folders in localStorage; carry them over once. */
export function migrateOldDashboardSettings(s: Record<string, unknown>): boolean {
  let changed = false;
  const lf = (s.labFolders ??= {}) as Record<string, string>;
  const ls = (k: string) => { try { return (window.localStorage.getItem(k) ?? "").trim().replace(/\/$/, ""); } catch { return ""; } };
  for (const [id, key] of [["inventory", "chem-inv-dir"], ["orders", "chem-orders-dir"], ["equipment", "chem-equip-dir"], ["protocols", "chem-protocols-dir"], ["analytics", "chem-char-dir"], ["gallery", "chem-gallery-dir"]] as const) {
    const v = ls(key);
    if (v && lf[id] === undefined) { lf[id] = v; changed = true; }
  }
  const eln = ls("chem-eln-dir");
  if (eln && !s.elnDirMigrated) { s.elnDirectory = eln; changed = true; }
  s.elnDirMigrated = true;
  const m = ls("chem-char-metrics");
  if (m && !s.charMetrics) { s.charMetrics = m; changed = true; }
  return changed;
}

function settingsView(real: Record<string, unknown>): UniPlugin["settings"] {
  return new Proxy(real, {
    get(t, k: string) {
      const a = ALIAS[k];
      if (a) { const v = t[a]; return typeof v === "string" ? v.replace(/\/+$/, "") : v; }
      if (k === "plan") return { ...UNI_DEFAULTS.plan, ...((t.plan as object) ?? {}) };
      if (k === "labFolders") return (t.labFolders ??= {});
      return t[k] ?? (UNI_DEFAULTS as Record<string, unknown>)[k];
    },
    set(t, k: string, v) { t[ALIAS[k] ?? k] = v; return true; },
  }) as unknown as UniPlugin["settings"];
}

export function createUniHost(plugin: ChemEditPlugin): UniPlugin {
  const real = plugin.settings as unknown as Record<string, unknown>;
  const host = {
    app: plugin.app,
    manifest: plugin.manifest,
    repoUrl: "https://github.com/ruzx/obsidian-chemedit",
    get settings() { return settingsView(plugin.settings as unknown as Record<string, unknown>); },
    saveSettings: () => plugin.saveSettings(),
    registerEvent: (e: EventRef) => plugin.registerEvent(e),
    register: (cb: () => void) => plugin.register(cb),

    svgFor(doc: ChemDoc, o: { forFile?: boolean; withMeta?: boolean; maxHeight?: number; padding?: number } = {}): string {
      const s = plugin.settings;
      setJournalStyle(s.drawingStyle);
      const shown = (() => { try { return contractAbbreviations(doc); } catch { return doc; } })();
      const opts: RenderOptions = {
        bondLength: UNI_DEFAULTS.bondLength, colorAtoms: true,
        color: o.forFile ? "#000000" : "currentColor",
        maxWidth: o.forFile ? undefined : UNI_DEFAULTS.maxWidth,
        maxHeight: o.maxHeight ?? (o.forFile ? undefined : UNI_DEFAULTS.maxHeight),
        padding: o.padding ?? 6,
      };
      return renderSVG(o.forFile ? doc : shown, opts);
    },

    /** Structure editing → the Ketcher editor. */
    openEditor(initial: string | ChemDoc | null, onSave: (r: EditorResult) => void | Promise<void>, o: EditorModalOptions = {}) {
      let data = "", fmt = "ket";
      if (typeof initial === "string") { data = initial; fmt = "ket"; }
      else if (initial) { try { data = serialize(initial, "ket"); } catch { data = ""; } }
      new KetcherModal(plugin, data, "ket", (out, isFile) => {
        if (isFile || !out) return;
        try {
          const doc = parseAny(out, "ket");
          void onSave({ doc, smiles: docToSmiles(doc), molfile: serialize(doc, "mol"), native: docToNative(doc), hasText: doc.texts.length > 0 });
        } catch (e) { new Notice("Could not read the drawn structure: " + (e instanceof Error ? e.message : String(e))); }
      }, { title: o.title, saveLabel: o.saveLabel }).open();
      void fmt;
    },

    async saveExport(name: string, data: string | Blob) {
      const folder = normalizePath(plugin.settings.mediaSavePath || "/");
      if (folder !== "/" && !plugin.app.vault.getAbstractFileByPath(folder)) await plugin.app.vault.createFolder(folder).catch(() => {});
      const ext = name.split(".").pop();
      const path = normalizePath(`${folder === "/" ? "" : folder + "/"}${name.replace(/\.[^.]+$/, "")}_${fileStamp()}.${ext}`);
      if (typeof data === "string") await plugin.app.vault.create(path, data);
      else await plugin.app.vault.createBinary(path, await data.arrayBuffer());
      new Notice(`Saved ${path}`);
    },

    resolveName: (n: string) => opsinName(n),
    /** right-click on a structure in the ELN table */
    structureMenu: (e: MouseEvent, smiles: string) => showChemicalContextMenu(plugin, e, smiles),
    /** the "Compound library file" of the settings, suggested while typing a reagent */
    extraReagents: async (): Promise<Reagent[]> => (await getCompoundLibrary(plugin)).map((c) => ({ name: c.name, smiles: c.smiles, src: "Library" as const, extra: "library file" })),

    newExperiment(folder?: string, data: ElnData = { reactants: [], products: [] }) {
      const dir = folder ?? (host.settings.elnFolder);
      const suggestion = nextExperimentCode(plugin.app, dir, plugin.settings.elnPrefix || "EXP");
      new PromptModal(plugin.app, "New experiment", "Experiment code", suggestion, async (code) => {
        const f = await host.createExperiment(data, dir, code);
        await plugin.app.workspace.getLeaf(false).openFile(f);
        new Notice(`Created ${f.basename}`);
      }).open();
    },

    async createExperiment(data: ElnData, folder?: string, code?: string): Promise<TFile> {
      const dir = folder ?? (host.settings.elnFolder);
      const c = code ?? nextExperimentCode(plugin.app, dir, plugin.settings.elnPrefix || "EXP");
      const sections = (plugin.settings.elnSections || "").split(",").map((x) => x.trim()).filter(Boolean);
      return createExperimentFile(plugin.app, dir, c, experimentTemplate(c, isoDate(), data, sections, host.settings.elnSimple ? "simple" : host.settings.elnTemplate));
    },

    openLab: (page?: string, focus?: string) => plugin.openLab((page ?? "overview") as never, focus),
  };
  void real;
  return host as unknown as UniPlugin;
}
