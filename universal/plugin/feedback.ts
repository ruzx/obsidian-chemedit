// "Report a problem or suggestion" — a small modal that prepares a GitHub issue (or copies the text).
// Also keeps a tiny in-memory ring buffer of the plugin's own console.error messages for the optional system info.

import * as OB from "obsidian";
import { App, Modal, Notice, Setting } from "obsidian";

const PLAT = OB.Platform as unknown as Record<string, boolean | undefined>;

const ERRORS: string[] = [];
const MAX_ERRORS = 8;

/** Remember a plugin error message (and write it to the console). */
export function logError(msg: string, err?: unknown) {
  const tail = err instanceof Error ? err.message : err !== undefined ? String(err) : "";
  ERRORS.push(`${new Date().toISOString().slice(11, 19)} ${msg}${tail ? ": " + tail : ""}`.slice(0, 300));
  if (ERRORS.length > MAX_ERRORS) ERRORS.shift();
  console.error("ChemEdit: " + msg, err ?? "");
}
export function recentErrors(): string[] { return [...ERRORS]; }
/** Also catch console.error calls made by the plugin itself (messages starting with "ChemEdit"). Returns an undo function. */
export function captureErrors(): () => void {
  const orig = console.error;
  const wrapped = (...a: unknown[]) => {
    const first = a[0];
    if (typeof first === "string" && first.startsWith("ChemEdit") && !ERRORS.includes(first)) {
      ERRORS.push(`${new Date().toISOString().slice(11, 19)} ${first}`.slice(0, 300));
      if (ERRORS.length > MAX_ERRORS) ERRORS.shift();
    }
    orig.apply(console, a);
  };
  console.error = wrapped;
  return () => { if (console.error === wrapped) console.error = orig; };
}

/** What the feedback modal needs from the plugin object (both versions provide it). */
export interface FeedbackHost { app: App; manifest: { id: string; version: string; name?: string }; settings: object; repoUrl?: string }
const DEFAULT_REPO = "https://github.com/ruzx/obsidian-chemedit";
const KINDS = { bug: "Bug", suggestion: "Suggestion", question: "Question" } as const;
type Kind = keyof typeof KINDS;

function systemInfo(p: FeedbackHost): string {
  const s = p.settings as Record<string, unknown>;
  const plat = [PLAT.isMobile ? "mobile" : "desktop", PLAT.isMacOS ? "macOS" : PLAT.isWin ? "Windows" : PLAT.isLinux ? "Linux" : "", PLAT.isIosApp ? "iOS" : PLAT.isAndroidApp ? "Android" : ""].filter(Boolean).join(", ");
  const keys = ["elnTemplate", "journalStyle", "newBlockFormat", "fileSave", "abbreviateInNotes", "colorAtoms", "bondLength", "labExpView"];
  const set = keys.filter((k) => s[k] !== undefined).map((k) => `${k}=${String(s[k])}`).join(", ");
  const errs = recentErrors();
  return [
    `Plugin: ${p.manifest.id} ${p.manifest.version}`,
    `Obsidian API: ${(OB as unknown as { apiVersion?: string }).apiVersion ?? "unknown"}`,
    `Platform: ${plat || "unknown"}`,
    set ? `Settings: ${set}` : "",
    errs.length ? "Recent ChemEdit errors:\n" + errs.map((e) => "  " + e).join("\n") : "Recent ChemEdit errors: none",
  ].filter(Boolean).join("\n");
}

export function buildReport(p: FeedbackHost, kind: Kind, text: string, withInfo: boolean): { title: string; body: string } {
  const first = text.trim().split(/\r?\n/)[0] ?? "";
  const title = `[${KINDS[kind]}] ${first.slice(0, 80) || "(no title)"}`;
  const body = text.trim() + (withInfo ? "\n\n---\n" + systemInfo(p) : "");
  return { title, body };
}

/** Prefilled “new issue” URL; the body is cut so that the whole URL stays below 7000 characters. */
export function issueUrl(repo: string, title: string, body: string): { url: string; truncated: boolean } {
  const base = `${repo.replace(/\/$/, "")}/issues/new?title=${encodeURIComponent(title)}&body=`;
  const max = 7000 - base.length;
  let b = body, truncated = false;
  const note = "\n\n[…truncated — full text was copied to the clipboard]";
  while (encodeURIComponent(b).length > max && b.length > 20) { b = b.slice(0, Math.floor(b.length * 0.9)); truncated = true; }
  if (truncated) { while (encodeURIComponent(b + note).length > max && b.length > 20) b = b.slice(0, b.length - 20); b += note; }
  return { url: base + encodeURIComponent(b), truncated };
}

export class FeedbackModal extends Modal {
  private kind: Kind = "bug";
  private text = "";
  private info = true;
  constructor(private plugin: FeedbackHost, private preset?: { kind?: Kind; text?: string }) {
    super(plugin.app);
    if (preset?.kind) this.kind = preset.kind;
    this.text = preset?.text ?? "";
  }
  onOpen() {
    this.modalEl.addClass("ce-fb-modal");
    this.titleEl.setText("Report a problem or suggestion");
    const c = this.contentEl;
    c.createDiv({ cls: "ce-lab-muted", text: "Your report opens as a prefilled GitHub issue (you can edit it there before sending) — or copy it and send it any other way." });
    new Setting(c).setName("Type").addDropdown((d) => d.addOptions(KINDS).setValue(this.kind).onChange((v) => { this.kind = v as Kind; }));
    const ta = c.createEl("textarea", { cls: "ce-fb-text", attr: { rows: "7", placeholder: "What happened, or what would you like? The first line becomes the title. For a bug: what you did, what you expected, what you saw." } });
    ta.value = this.text;
    ta.oninput = () => { this.text = ta.value; };
    new Setting(c).setName("Include system info").setDesc("Plugin and Obsidian version, platform, a few settings and recent ChemEdit errors (no note content, no vault names).")
      .addToggle((t) => t.setValue(this.info).onChange((v) => { this.info = v; prev.toggleClass("ce-hidden", !v); prev.setText(systemInfo(this.plugin)); }));
    const prev = c.createEl("pre", { cls: "ce-fb-info", text: systemInfo(this.plugin) });
    const row = new Setting(c);
    row.addButton((b) => b.setButtonText("Copy to clipboard").onClick(async () => { if (await this.copy()) new Notice("Report copied"); }));
    row.addButton((b) => b.setButtonText("Open GitHub issue").setCta().onClick(async () => {
      if (!this.text.trim()) { new Notice("Write a few words first"); return; }
      const { title, body } = buildReport(this.plugin, this.kind, this.text, this.info);
      const { url, truncated } = issueUrl(this.plugin.repoUrl || DEFAULT_REPO, title, body);
      if (truncated) await this.copy();
      window.open(url, "_blank");
      if (truncated) new Notice("The text was long — the full report is on your clipboard");
      this.close();
    }));
    window.setTimeout(() => ta.focus(), 30);
  }
  private async copy(): Promise<boolean> {
    if (!this.text.trim()) { new Notice("Write a few words first"); return false; }
    const { title, body } = buildReport(this.plugin, this.kind, this.text, this.info);
    try { await navigator.clipboard.writeText(`${title}\n\n${body}`); return true; } catch { new Notice("Could not access the clipboard"); return false; }
  }
  onClose() { this.contentEl.empty(); }
}

export function openFeedback(plugin: FeedbackHost, preset?: { kind?: Kind; text?: string }) { new FeedbackModal(plugin, preset).open(); }
