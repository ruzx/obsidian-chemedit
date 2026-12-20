// Lab pages embedded in notes:
//   ```chem-gallery   path: Chem/To_prepare        → structure gallery of a folder
//   ```eln-gallery    path: ELN/Project-X          → experiment cards (scheme, status, yield)
//   ```eln-board      path: ELN                  → status board (drag cards to change status), projects, to-dos
//   ```eln-gallery    view: Good yields           → the saved view of that name from the experiment list
//   ```chem-db        type: inventory  folder: …   → inventory / compounds / orders / equipment / protocols table
// Options can go in the block body or on the fence line.

import { MarkdownPostProcessorContext, MarkdownRenderChild } from "obsidian";
import type ChemEditPlugin from "./main";
import { LabCore, PageId, MODULES } from "./lab";
import { blockOptions, cleanFolder } from "./blockopts";
import { findView } from "../chem/views";

const KEYS = ["path", "folder", "type", "view", "layout", "status", "filter", "search", "limit", "title", "kind"]; // ketcher-sync: "layout" is the old ChemEdit (Ketcher) name of "view"
const TYPES: Record<string, PageId> = {
  inventory: "inventory", chemicals: "inventory", reagents: "inventory", compounds: "compounds", library: "compounds",
  orders: "orders", equipment: "equipment", instruments: "equipment", protocols: "protocols", sops: "protocols", sop: "protocols",
  analytics: "analytics", characterization: "analytics", characterisation: "analytics", experiments: "experiments", eln: "experiments", gallery: "gallery",
  board: "board", "status-board": "board", kanban: "board", dashboard: "board",
};

export class LabEmbedBlock extends MarkdownRenderChild {
  constructor(private plugin: ChemEditPlugin, el: HTMLElement, private src: string, private ctx: MarkdownPostProcessorContext, private kind: "chem-gallery" | "eln-gallery" | "eln-board" | "chem-db") { super(el); }

  onload() {
    const { opts } = blockOptions(this.src, this.containerEl, this.ctx, KEYS);
    const folderRaw = opts.path ?? opts.folder;
    let page: PageId = this.kind === "chem-gallery" ? "gallery" : this.kind === "eln-gallery" ? "experiments" : this.kind === "eln-board" ? "board" : "inventory";
    if (this.kind === "chem-db") {
      const t = (opts.type ?? "inventory").toLowerCase().trim();
      const p = TYPES[t];
      if (!p) {
        const e = this.containerEl.createDiv({ cls: "ce-nmr-err" });
        e.setText(`chem-db: unknown type “${t}”. Use one of: ${[...MODULES.map((m) => m.id), "experiments", "gallery"].join(", ")}.`);
        return;
      }
      page = p;
    }
    // `view:` is either a layout (cards, table) or the name of a saved view from the experiment list
    const saved = opts.view ? findView(((this.plugin.settings as unknown as { savedViews?: import("../chem/views").SavedView[] }).savedViews) ?? [], opts.view) : undefined;
    const view = saved ? "" : (opts.view ?? opts.layout ?? "").toLowerCase();
    const core = new LabCore(this.plugin, {
      page,
      folder: folderRaw !== undefined ? cleanFolder(folderRaw) : undefined,
      mode: view === "table" || view === "list" ? "table" : view === "cards" || view === "grid" ? "cards" : this.kind === "chem-db" && page !== "gallery" && page !== "experiments" ? "table" : undefined,
      filter: opts.status ?? opts.filter ?? opts.kind,
      query: opts.search,
      limit: parseInt(opts.limit ?? "") || (page === "gallery" ? 36 : undefined),
      title: opts.title,
      savedView: saved,
    });
    this.addChild(core);
    core.mount(this.containerEl.createDiv());
  }
}
