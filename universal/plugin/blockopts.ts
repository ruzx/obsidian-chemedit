// Shared helpers for code-block options.
// Options may be written in the block body (`path: Folder`) or on the fence line
// (```` ```chem-gallery path: Folder/ ````) — both are accepted.

import type { MarkdownPostProcessorContext, App } from "obsidian";
import { Notice, TFile, parseYaml } from "obsidian";
import { isRecord } from "../chem/util";
import { Block, blockId, blocksOf, locate, replaceBlock } from "../chem/block";
import { reseal } from "../chem/elnlock";

const KEY = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/;

export interface BlockOpts { opts: Record<string, string>; rest: string[] }

/** Split a block into `key: value` options and the remaining (non-option) lines. Only keys in `known` are options. */
export function blockOptions(src: string, el: HTMLElement | null, ctx: MarkdownPostProcessorContext | null, known: string[]): BlockOpts {
  const opts: Record<string, string> = {};
  const isKnown = (k: string) => known.includes(k.toLowerCase());
  // fence line
  try {
    const info = el && ctx ? ctx.getSectionInfo(el) : null;
    const fence = info?.text.split("\n")[info.lineStart] ?? "";
    const tail = fence.replace(/^\s*(`{3,}|~{3,})\s*[\w-]+\s*/, "");
    for (const m of tail.matchAll(/([A-Za-z_][\w-]*)\s*:\s*("[^"]*"|[^\s]+(?:\s+(?![A-Za-z_][\w-]*\s*:)[^\s]+)*)/g)) if (isKnown(m[1])) opts[m[1].toLowerCase()] = m[2].replace(/^"|"$/g, "").trim();
  } catch { /* reading-view without section info */ }
  const rest: string[] = [];
  for (const line of src.split(/\r?\n/)) {
    const m = KEY.exec(line.trim());
    if (m && isKnown(m[1]) && !/->|→|=>/.test(line)) opts[m[1].toLowerCase()] = m[2].replace(/^"|"$/g, "").trim();
    else rest.push(line);
  }
  return { opts, rest };
}

export const cleanFolder = (f: string | undefined) => (f ?? "").trim().replace(/^\[\[|\]\]$/g, "").replace(/^\/+|\/+$/g, "");

// what each drawn block last wrote, so that a second click works before Obsidian has drawn the block again
const written = new WeakMap<HTMLElement, string>();

export function changedNotice() { new Notice("The note changed at the same time, so nothing was written. Please try again."); }

/** Change the code block that produced `el`. It is found by its content; false when it is no longer there, and then nothing is written. */
export async function changeBlock(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, source: string | undefined, change: (b: Block) => { open?: string; body?: string; after?: string }): Promise<boolean> {
  const info = ctx.getSectionInfo(el), f = app.vault.getAbstractFileByPath(ctx.sourcePath);
  if (!info || !(f instanceof TFile)) return false;
  let ok = false;
  await app.vault.process(f, (txt) => {
    const b = locate(txt, info, source, written.get(el));
    if (!b) return txt;
    const to = change(b);
    const out = reseal(replaceBlock(txt, b, to), txt), mine = blocksOf(out).find((x) => x.start === b.start);
    written.set(el, blockId(mine ?? { open: to.open ?? b.open, body: to.body ?? b.body }));
    ok = true;
    return out;
  });
  return ok;
}

/** Set / replace `key: value` lines inside the code block that produced `el`. */
export function writeBlockOptions(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, set: Record<string, string | null>) {
  return changeBlock(app, el, ctx, undefined, (b) => {
    const body = b.body === "" ? [] : b.body.split("\n");
    for (const [k, v] of Object.entries(set)) {
      const i = body.findIndex((l) => new RegExp(`^\\s*${k}\\s*:`, "i").test(l));
      if (v === null) { if (i >= 0) body.splice(i, 1); }
      else if (i >= 0) body[i] = `${k}: ${v}`;
      else body.push(`${k}: ${v}`);
    }
    return { body: body.join("\n") };
  });
}

/** Insert text after the code block that produced `el`. */
export function insertAfterBlock(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, text: string) {
  return changeBlock(app, el, ctx, undefined, () => ({ after: text }));
}

/** Replace the whole body of the code block that produced `el` (keeps the fence lines). */
export function writeBlockBody(app: App, el: HTMLElement, ctx: MarkdownPostProcessorContext, body: string) {
  return changeBlock(app, el, ctx, undefined, () => ({ body }));
}

/** parseYaml that always returns a plain object (never throws). */
export function yamlRecord(src: string): Record<string, unknown> {
  try { const v: unknown = parseYaml(src); return isRecord(v) ? v : {}; } catch { return {}; }
}

/**
 * Replace the body of the code block that starts at `lineStart` in `sourcePath` (used by views that are not
 * inside the note, e.g. full screen). The block's end is its own closing fence, so the body may grow or shrink.
 */
export async function writeBlockBodyAt(app: App, sourcePath: string, lineStart: number, body: string): Promise<boolean> {
  const f = app.vault.getAbstractFileByPath(sourcePath);
  if (!(f instanceof TFile)) return false;
  let ok = false;
  await app.vault.process(f, (txt) => {
    const eol = txt.includes("\r\n") ? "\r\n" : "\n";
    const L = txt.split(/\r?\n/);
    const open = /^(\s*(?:>\s*)*)(`{3,}|~{3,})/.exec(L[lineStart] ?? "");
    if (!open) return txt;
    const prefix = open[1], fence = open[2];
    let end = -1;
    for (let i = lineStart + 1; i < L.length; i++) {
      const t = L[i].slice(prefix.length).trim();
      if (t.startsWith(fence[0].repeat(fence.length)) && /^(`{3,}|~{3,})\s*$/.test(t)) { end = i; break; }
    }
    if (end < 0) return txt;
    L.splice(lineStart + 1, end - lineStart - 1, ...body.split("\n").map((l) => prefix + l));
    ok = true;
    return L.join(eol);
  });
  return ok;
}
