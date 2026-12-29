import type { Command } from "obsidian";
import { t } from "../i18n/i18n";

/**
 * Simple mode: only the everyday commands, menu entries, lab pages and settings are shown. Nothing else changes: every
 * block in a note is drawn, and all data stays. New users start with it; who had ChemEdit before keeps everything.
 */
export interface SimpleHost { settings: { simpleMode: boolean } }

/** Commands of simple mode, for both plugins. */
const COMMANDS = new Set([
  "open-start", "simple-mode", "insert-structure", "insert-new-molecule", "insert-inline-structure", "insert-inline-molecule",
  "edit-structure-at-cursor", "edit-inline-molecule-at-cursor", "paste-structure", "new-experiment", "open-lab", "open-eln-dashboard",
  "open-lab-inventory", "lab-photo", "recover-drawing", "report-problem",
]);

/** Settings of simple mode, by their English name. */
const SETTINGS = [
  "Simple mode", "How to draw", "Language", "Drawing style", "Position of drawings", "Dark drawing window", "Online name lookup", "Online lookup",
  "Experiments folder", "Experiment code prefix", "Default experiment prefix", "Your name", "Back up experiments", "Report a problem or suggestion",
];

/** Pages of the lab in simple mode. */
const PAGES = new Set(["overview", "experiments", "compounds", "inventory", "calculators"]);

export const settingShown = (p: SimpleHost, name: string): boolean => !p.settings.simpleMode || SETTINGS.some((s) => s === name || t(s) === name);
export const pageShown = (p: SimpleHost, id: string, open: string): boolean => p.settings.simpleMode !== true || id === open || PAGES.has(id);

/** The command, but not offered while simple mode is on (unless it is an everyday one). Works at once, without a restart. */
export function simpleCommand(p: SimpleHost, c: Command): Command {
  if (COMMANDS.has(c.id) || c.id.startsWith("run-script-")) return c;
  const off = () => p.settings.simpleMode;
  const out: Command = { ...c };
  if (c.editorCheckCallback) { const f = c.editorCheckCallback; out.editorCheckCallback = (checking, ed, ctx) => (off() ? false : f(checking, ed, ctx)); }
  else if (c.editorCallback) { const f = c.editorCallback; delete out.editorCallback; out.editorCheckCallback = (checking, ed, ctx) => { if (off()) return false; if (!checking) void f(ed, ctx); return true; }; }
  if (c.checkCallback) { const f = c.checkCallback; out.checkCallback = (checking) => (off() ? false : f(checking)); }
  else if (c.callback) { const f = c.callback; delete out.callback; out.checkCallback = (checking) => { if (off()) return false; if (!checking) void f(); return true; }; }
  return out;
}
