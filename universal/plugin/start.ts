import { App, MarkdownView, Modal, Notice, Platform, Plugin, Setting, normalizePath, setIcon, TFile, View } from "obsidian";

/**
 * First steps for somebody who has just installed the plugin. New vaults hide the left bar with the plugin icons,
 * so the main button is also in the header of every note, and a small window shows once what can be done.
 */
export interface StartHost extends Plugin {
  settings: { headerButton: boolean; simpleMode: boolean };
  drawNew(): void;
  setSimple(on: boolean): Promise<void>;
}
export interface StartAction { icon: string; title: string; text: string; run: () => void }

/** Is the left bar with the plugin icons on the screen? */
const barHidden = (): boolean => {
  const bar = activeDocument.querySelector<HTMLElement>(".workspace-ribbon.mod-primary, .workspace-ribbon.mod-left");
  return !Platform.isMobile && (!bar || bar.offsetWidth === 0 || bar.offsetHeight === 0);
};

/** "Draw a structure" in the header of every note; follows the setting. Call again after the setting changed. */
export function headerButtons(plugin: StartHost): () => void {
  const made = new Map<View, HTMLElement>();
  const update = () => {
    const open = new Set<View>();
    plugin.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (!(v instanceof MarkdownView)) return;
      open.add(v);
      if (!plugin.settings.headerButton || made.has(v)) return;
      made.set(v, v.addAction("hexagon", "Draw a structure", () => { plugin.app.workspace.setActiveLeaf(v.leaf, { focus: true }); plugin.drawNew(); }));
    });
    for (const [v, el] of made) if (!open.has(v) || !plugin.settings.headerButton) { el.remove(); made.delete(v); }
  };
  plugin.app.workspace.onLayoutReady(update);
  plugin.registerEvent(plugin.app.workspace.on("layout-change", update));
  plugin.register(() => { for (const el of made.values()) el.remove(); made.clear(); });
  return update;
}

/** A new note with this text, opened; for a drawing made while no note was open. */
export async function noteWith(app: App, text: string): Promise<TFile> {
  const dir = app.fileManager.getNewFileParent("").path;
  const at = (n: number) => normalizePath(`${dir === "/" ? "" : dir + "/"}Structure${n > 1 ? ` ${n}` : ""}.md`);
  let n = 1;
  while (app.vault.getAbstractFileByPath(at(n))) n++;
  const f = await app.vault.create(at(n), text);
  await app.workspace.getLeaf(false).openFile(f);
  return f;
}

export class StartModal extends Modal {
  constructor(private plugin: StartHost, private actions: StartAction[]) { super(plugin.app); }
  onOpen() {
    this.modalEl.addClass("chemedit-start");
    this.titleEl.setText("Start with ChemEdit");
    for (const a of this.actions) this.row(a);
    if (barHidden()) this.row({
      icon: "panel-left", title: "Show the left bar", text: "Obsidian hides the bar with the plugin icons in new vaults. This turns it on; you can turn it off in Settings → Interface.",
      run: () => {
        const c = (this.app as unknown as { commands?: { executeCommandById(id: string): boolean } }).commands;
        if (!c?.executeCommandById("app:toggle-ribbon")) new Notice("Turn it on in Settings → Interface → Show ribbon.");
      },
    });
    new Setting(this.contentEl).setName("Simple mode").setDesc("Shows only the everyday commands, menus, lab pages and settings. Turn it off to see everything. Your notes and data stay the same.")
      .addToggle((t) => t.setValue(this.plugin.settings.simpleMode).onChange((v) => { void this.plugin.setSimple(v); }));
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "In a note, the hexagon at the top right draws a structure too. All commands: press Ctrl/Cmd+P and type ChemEdit." });
  }
  private row(a: StartAction) {
    const b = this.contentEl.createEl("button", { cls: "chemedit-start-row" });
    setIcon(b.createSpan({ cls: "chemedit-start-icon" }), a.icon);
    const t = b.createSpan({ cls: "chemedit-start-text" });
    t.createSpan({ cls: "chemedit-start-title", text: a.title });
    t.createSpan({ cls: "chemedit-start-note", text: a.text });
    b.onclick = () => { this.close(); a.run(); };
  }
  onClose() { this.contentEl.empty(); }
}
