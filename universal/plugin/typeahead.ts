// A list of matches under a text box: type, then click or use the arrow keys and Enter.
import { Notice } from "obsidian";
import type ChemEditPlugin from "./main";
import type { Role } from "../chem/eln";
import { COMMON_SOLVENTS, Reagent, findReagents, usedReagents } from "../chem/reagents";
import { sharedSynthesis } from "./synthmap";
import { listCompounds } from "./lab";
import { stockSuggestions } from "./stockview";
import { logError } from "./feedback";

/** Everything that can be suggested. `plugin.extraReagents` lets a host add its own list. */
export async function allReagents(plugin: ChemEditPlugin): Promise<Reagent[]> {
  const own: Reagent[] = listCompounds(plugin).filter((c) => c.name).map((c) => ({ name: c.name, src: c.src === "Inventory" ? "Inventory" : "Library", smiles: c.smiles || undefined, cas: c.cas, lot: c.lot, mw: c.mw, extra: c.extra }));
  const part = async (get: () => Promise<Reagent[]> | undefined) => { try { return (await get()) ?? []; } catch (e) { logError("reagent list", e); return []; } };
  const host = plugin as ChemEditPlugin & { extraReagents?: () => Promise<Reagent[]> };
  const [stock, extra, used] = await Promise.all([part(() => stockSuggestions(plugin)), part(() => host.extraReagents?.()), part(async () => usedReagents((await sharedSynthesis(plugin)).exps))]);
  return [...own, ...stock, ...extra, ...used, ...COMMON_SOLVENTS];
}

export interface Typeahead {
  /** true when the key was used by the list */
  key(e: KeyboardEvent): boolean;
  close(): void;
  list: Promise<Reagent[]>;
}

export function reagentTypeahead(plugin: ChemEditPlugin, inp: HTMLInputElement, role: () => Role, onPick: (r: Reagent) => void): Typeahead {
  const list = allReagents(plugin);
  const body = inp.ownerDocument.body, win = inp.ownerDocument.defaultView ?? window;
  let pop: HTMLElement | null = null, hits: Reagent[] = [], at = -1, closed = false;
  const place = () => {
    if (!pop) return;
    if (!inp.isConnected) { close(); return; }
    const r = inp.getBoundingClientRect(), below = win.innerHeight - r.bottom;
    const h = pop.offsetHeight, up = below < h + 8 && r.top > below;
    pop.setCssStyles({ left: `${Math.max(4, Math.min(r.left, win.innerWidth - pop.offsetWidth - 4))}px`, top: `${up ? Math.max(4, r.top - h - 4) : r.bottom + 4}px` });
  };
  const close = () => {
    pop?.remove(); pop = null; at = -1;
    inp.setAttribute("aria-expanded", "false");
    win.removeEventListener("scroll", place, true); win.removeEventListener("resize", place);
  };
  const mark = (i: number) => {
    at = i;
    Array.from(pop?.children ?? []).forEach((c, k) => { c.classList.toggle("is-selected", k === i); c.setAttribute("aria-selected", String(k === i)); if (k === i) c.scrollIntoView({ block: "nearest" }); });
  };
  const pick = (r: Reagent) => { closed = true; close(); onPick(r); };
  const show = async () => {
    const all = await list;
    if (closed || !inp.isConnected || inp.ownerDocument.activeElement !== inp) return;
    hits = findReagents(all, inp.value, role());
    close();
    if (!hits.length) return;
    pop = body.createDiv({ cls: "ce-eln-suggest", attr: { role: "listbox" } });
    for (const h of hits) {
      const o = pop.createDiv({ cls: "ce-eln-sugg", attr: { role: "option" } });
      const top = o.createDiv({ cls: "ce-eln-suggtop" });
      top.createSpan({ cls: "ce-eln-suggname", text: h.name });
      top.createSpan({ cls: "ce-eln-suggsrc", text: h.src });
      const sub = [h.cas && !(h.extra ?? "").includes(h.cas) ? "CAS " + h.cas : "", h.extra].filter(Boolean).join(" · ");
      if (sub) o.createDiv({ cls: "ce-eln-suggsub", text: sub });
      // keep the focus in the box, otherwise its blur would close the edit first
      o.addEventListener("mousedown", (e) => e.preventDefault());
      o.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); pick(h); });
    }
    inp.setAttribute("aria-expanded", "true");
    place();
    win.addEventListener("scroll", place, true); win.addEventListener("resize", place);
  };
  inp.setAttribute("role", "combobox"); inp.setAttribute("autocomplete", "off"); inp.setAttribute("aria-expanded", "false");
  inp.addEventListener("input", () => { closed = false; void show(); });
  // after a row is added the empty box gets the focus back: the list then waits for a click, a letter or the down arrow
  inp.addEventListener("focus", () => { closed = false; if (inp.value) void show(); });
  inp.addEventListener("click", () => { closed = false; void show(); });
  inp.addEventListener("blur", close);
  if (inp.ownerDocument.activeElement === inp) void show();
  return {
    list, close,
    key(e) {
      if (!pop && e.key === "ArrowDown") { e.preventDefault(); closed = false; void show(); return true; }
      if (!pop) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const n = hits.length, step = e.key === "ArrowDown" ? 1 : -1; mark(at < 0 ? (step > 0 ? 0 : n - 1) : (at + step + n) % n); return true; }
      if (e.key === "Enter" && at >= 0) { e.preventDefault(); pick(hits[at]); return true; }
      if (e.key === "Escape") { e.preventDefault(); closed = true; close(); return true; }
      return false;
    },
  };
}

/** Run a lookup and say so; the row is added with what is known when it fails. */
export async function withNotice<T>(text: string, run: () => Promise<T>): Promise<T> {
  const n = new Notice(text, 0);
  try { return await run(); } finally { n.hide(); }
}
