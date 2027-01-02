/**
 * The 3D view: a picture you can turn with the mouse, in a note, in a window of its own or in a file tab.
 *
 * The shape comes from a file with real coordinates (src/chem/coords3d.ts) or is worked out from a drawing
 * (src/chem/geom3d.ts); the picture comes from src/render/model3d.ts. Nothing here touches the drawing or the file.
 *
 * It is made to cost little: a shape is worked out when its place in the note comes near the screen, a picture is drawn
 * at most once per screen refresh, and nothing is drawn or kept in memory while it is out of sight.
 */

import { App, Menu, Modal, Notice, setIcon } from "obsidian";
import { ChemDoc } from "../chem/model";
import { isMetalEl } from "../chem/check";
import { build3D, Model3D, modelToXyz, modelToMolfile } from "../chem/geom3d";
import { FileModels } from "../chem/coords3d";
import { coordinates, align, forceFieldOf, keepsStereo, modelAt, optimize, sameShape, searchConformers, SearchResult, shape3D } from "../chem/conformers";
import { changedBonds, HARTREE, inSolvent, XTB_SOLVENTS, XtbJob, xtbProblem, XtbResult } from "../chem/xtb";
import { renderModel3D, Painter3D, Palette3D, Style3D, View3DOptions } from "../render/model3d";
import { setSvg } from "../render/dom";
import { errMsg } from "../chem/util";

export interface View3DState {
  style: Style3D;
  showH: boolean;
  labels: boolean;
  rotX: number;
  rotY: number;
  zoom: number;
  spin: boolean;
}

export const DEFAULT_3D_STATE: View3DState = { style: "ball", showH: true, labels: false, rotX: -14, rotY: 22, zoom: 1, spin: false };

const STYLES: Array<[Style3D, string]> = [
  ["ball", "Ball and stick"],
  ["stick", "Sticks"],
  ["space", "Space filling"],
  ["wire", "Wire"],
];

/** What to show: a drawing (its shape is estimated), a file with coordinates, or a model that is ready. */
export type Source3D = ChemDoc | FileModels | Model3D;
const isFile = (s: Source3D): s is FileModels => typeof (s as FileModels).get === "function";
const isModel = (s: Source3D): s is Model3D => typeof (s as Model3D).quality === "string";

export interface View3DSetup {
  width?: number;
  height?: number;
  dark?: boolean;
  toolbar?: boolean;
  palette?: Palette3D;
  state?: Partial<View3DState>;
  /** a window or a tab of its own: the wheel zooms at once. In a note it first scrolls, until the picture is clicked. */
  alone?: boolean;
  /** the same text gives the same shape: the key under which it is kept */
  cacheKey?: string;
  /** more buttons at the right end of the bar */
  buttons?: Array<{ icon: string; title: string; onClick: () => void }>;
  onMenu?: (m: Menu) => void;
  /** called once, when the picture first comes near the screen: where is it? Returns what to do when it goes away. */
  settle?: (view: Model3DView) => (() => void) | null;
  /** entries that save the shape as a file */
  save?: (m: Model3D, as: "xyz" | "mol" | "cdxml") => void;
  /** the SMILES of a shape that came from a file */
  smiles?: (m: Model3D) => string;
  /** save all shapes a search found, with a line about each */
  saveAll?: (list: Model3D[], about: string[]) => void;
  /** show the quick estimate for a drawing, without the force field */
  estimate?: boolean;
  /** GFN2-xTB, asked each time the menu opens */
  xtb?: () => XtbLink | null;
}

/** What the 3D view needs to offer GFN2-xTB. */
export interface XtbLink {
  sideBySide: number;
  /** ChemEdit's own GFN2-xTB, in vacuum */
  run(m: Model3D, job: XtbJob, signal: AbortSignal, tell?: (text: string) => void): Promise<XtbResult | string>;
  /** save the shape for the free program xtb, which knows solvents, and give the reader the command to run */
  handOver(m: Model3D, solvent: string): void;
}

/** The shapes a search found, in place of the one that was shown. */
interface Found { models: Model3D[]; about: string[]; head: string }
const SEARCH_SECONDS = 15;
const energyText = (kcal: number) => `${kcal.toFixed(1)} kcal/mol (${(kcal * 4.184).toFixed(1)} kJ/mol)`;

/** The last shapes that were worked out, so that scrolling back or typing in a note does not work them out again. */
const shapes = new Map<string, Model3D>();
function shapeOf(doc: ChemDoc, key: string | undefined, estimate: boolean): Model3D {
  if (key) key = `${estimate ? "e" : "m"}${key}`;
  const old = key ? shapes.get(key) : undefined;
  if (old) { shapes.delete(key!); shapes.set(key!, old); return old; }
  const m = estimate ? build3D(doc) : shape3D(doc).model;
  if (key) { shapes.set(key, m); if (shapes.size > 40) shapes.delete(shapes.keys().next().value!); }
  return m;
}

/** A large structure is clearer, and quicker to turn, without balls. */
const LARGE = 600;
/** The longest side of a picture on a zoomed Canvas, in real pixels. */
const MAX_SIDE = 2400;
const SPIN_MS = 33; // about 30 pictures a second

let seq = 0;

/** A turnable picture inside `host`. Call `destroy()` when the note or the window goes away. */
export class Model3DView {
  readonly state: View3DState;
  /** the shape on screen; null until it has been worked out, or when that failed */
  model: Model3D | null = null;
  /** called once the first shape is there */
  onReady: ((m: Model3D) => void) | null = null;
  readonly box: HTMLElement;
  bar: HTMLElement | null = null;
  /** on an Obsidian Canvas: the wheel belongs to the Canvas */
  onCanvas = false;
  /** entries of the card that holds the picture */
  cardMenu: ((m: Menu) => void) | null = null;
  private settled = false;
  private unsettle: (() => void) | null = null;
  /** how large the Canvas shows one px */
  private scale = 1;
  private cv: HTMLCanvasElement;
  private painter: Painter3D | null = null;
  readonly note: HTMLElement;
  private styleBox: HTMLSelectElement | null = null;
  private page = 0;
  private found: Found | null = null;
  private searching = false;
  private halt = false;
  private pageText: HTMLElement | null = null;
  private frame: number | null = null;
  private timers = new Set<number>();
  private lastSpin = 0;
  /** the full picture takes too long to follow the mouse: lines while it moves, the full picture when it stops */
  private heavy = false;
  private settle: number | null = null;
  private full = false;
  private seen = false;
  private failed = false;
  private gone = false;
  private drag: { x: number; y: number } | null = null;
  private ro: ResizeObserver | null = null;
  private io: IntersectionObserver | null = null;
  private theme: MutationObserver | null = null;
  private fade = "";
  private dark = false;
  private width = 0;
  private id = `m3-${++seq}`;
  private win: typeof window;

  constructor(readonly host: HTMLElement, private source: Source3D, private opts: View3DSetup = {}) {
    this.state = { ...DEFAULT_3D_STATE, ...opts.state };
    this.win = host.ownerDocument.defaultView ?? window;
    this.host.addClass("ce-3d");
    if (opts.toolbar !== false) this.buildToolbar();
    this.box = this.host.createDiv({ cls: "ce-3d-canvas", attr: { tabindex: "0", role: "img", "aria-label": "3D structure: drag to turn" } });
    this.box.setCssStyles({ height: `${opts.height ?? 300}px` });
    if (opts.alone) this.box.addClass("is-alone");
    this.cv = this.box.createEl("canvas");
    this.note = this.host.createDiv({ cls: "ce-3d-note" });
    this.listen();
    this.look();
    this.watch();
  }

  // ---------------------------------------------------------------- when to work

  private watch() {
    const w = this.win;
    if (w.ResizeObserver) {
      this.ro = new w.ResizeObserver((list) => {
        const width = Math.round(list[list.length - 1].contentRect.width);
        if (width > 0 && width !== this.width) { this.width = width; this.draw(); }
      });
      this.ro.observe(this.box);
    }
    // the colours of the theme
    if (w.MutationObserver) {
      this.theme = new w.MutationObserver(() => { this.look(); this.draw(); });
      this.theme.observe(this.host.ownerDocument.body, { attributes: true, attributeFilter: ["class"] });
    }
    if (w.IntersectionObserver) {
      this.io = new w.IntersectionObserver((list) => this.show(list[list.length - 1].isIntersecting), { rootMargin: "300px" });
      this.io.observe(this.box);
    } else this.show(true);
    // a page that is being printed or saved as PDF is never "on screen", so it gets a still picture at once
    for (const ms of [0, 60, 300]) this.later(() => { if (!this.seen && this.host.closest(".print")) this.still(); }, ms);
  }

  private later(fn: () => void, ms: number) {
    const t = this.win.setTimeout(() => { this.timers.delete(t); if (!this.gone) fn(); }, ms);
    this.timers.add(t);
  }

  private show(on: boolean) {
    if (this.gone || on === this.seen) return;
    this.seen = on;
    if (on && !this.settled) { this.settled = true; this.unsettle = this.opts.settle?.(this) ?? null; }
    if (on) { this.look(); if (this.model) this.draw(); else this.later(() => this.load(), 0); }
    else this.painter?.release();
  }

  /** Get the shape of the current page. */
  private load() {
    if (this.model || this.failed) return;
    const first = !this.painter;
    try {
      const s = this.source;
      this.model = this.found ? this.found.models[this.page] : isFile(s) ? s.get(this.page) : isModel(s) ? s : shapeOf(s, this.opts.cacheKey, !!this.opts.estimate);
    } catch (e) {
      this.failed = true;
      this.note.setText(`⚠ ${errMsg(e)}`);
      return;
    }
    const m = this.model;
    if (first && m.atoms.length > LARGE && this.state.style === "ball") { this.state.style = "stick"; if (this.styleBox) this.styleBox.value = "stick"; }
    this.painter = new Painter3D(this.cv, m);
    if (this.found) { this.note.setText(`${this.found.about[this.page]}. ${this.found.head}`); this.draw(); return; }
    const notes = m.quality === "rough" && m.issues.length ? [`Rough shape: ${m.issues[0]}`] : m.notes ?? [];
    this.note.setText(notes.join(" "));
    if (first) this.onReady?.(m);
    this.draw();
  }

  /** Another record, frame or model of the same file. */
  private turnPage(by: number) {
    const count = this.pages();
    if (count < 2 || this.searching) return;
    this.page = (this.page + by + count) % count;
    this.again();
  }
  private pages() { return this.found ? this.found.models.length : isFile(this.source) ? this.source.count : 1; }

  /** Show the current page once more, from its source. */
  private again() {
    this.model = null; this.failed = false;
    this.note.setText("");
    const count = this.pages();
    this.pager?.toggleClass("ce-hidden", count < 2);
    this.pageText?.setText(`${this.page + 1} / ${count}`);
    this.pageNames?.();
    this.load();
  }

  // ---------------------------------------------------------------- the force field

  /** The shape on screen, taken down to the nearest energy minimum. */
  private relaxNow() {
    const now = this.model;
    if (!now || this.searching) return;
    const why = forceFieldOf(now);
    if (typeof why === "string") { new Notice(why, 8000); return; }
    const r = optimize(now);
    if (!r) { new Notice("This shape could not be optimized: a stereocentre would have turned over.", 8000); return; }
    const a = coordinates(now), b = coordinates(r.model);
    let far = 0, n = 0;
    now.atoms.forEach((t, i) => { if (t.el === "H") return; n++; for (let c = 0; c < 3; c++) far += (a[3 * i + c] - b[3 * i + c]) ** 2; });
    this.found = { models: [r.model], about: ["Optimized with MMFF94"], head: `The heavy atoms moved by ${Math.sqrt(far / (n || 1)).toFixed(2)} Å on average.` };
    this.page = 0;
    this.again();
  }

  /** Look for the shape with the lowest energy, in short slices so that the window stays alive. */
  private async search(seconds: number) {
    const now = this.model;
    if (!now || this.searching) return;
    const f = forceFieldOf(now);
    if (typeof f === "string") { new Notice(f, 8000); return; }
    this.searching = true; this.halt = false;
    this.note.empty();
    const text = this.note.createSpan({ text: "Looking for the best shape …" }), stop = this.note.createEl("button", { cls: "ce-3d-stop", text: "Stop" });
    stop.onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.halt = true; };
    const start = coordinates(now), t0 = performance.now();
    let late = false, shown = 0, r: SearchResult | null = null, bad = "";
    const run = searchConformers(f.mol, f.ff, start, { stop: () => this.halt || (late = performance.now() - t0 > seconds * 1000) });
    try {
      while (!r) {
        const t = performance.now();
        while (performance.now() - t < 12) {
          const s = run.next();
          if (s.done) { r = s.value; break; }
          if (s.value && t - shown > 150) { shown = t; text.setText(`Looking for the best shape: ${s.value.tried} tries, ${s.value.kept} ${s.value.kept === 1 ? "shape" : "shapes"} so far …`); }
        }
        if (!r) await new Promise((ok) => this.win.setTimeout(ok, 0));
        if (this.gone) return;
      }
    } catch (e) { bad = errMsg(e); }
    this.searching = false;
    if (!r) { this.note.setText(`⚠ ${bad}`); return; }
    const res = r, first = align(res.list[0].x, start);
    const models = res.list.map((c, i) => ({ ...modelAt(now, i ? align(c.x, first) : first), given: false, quality: "ok" as const, issues: [], energy: c.energy }));
    const about = res.list.map((c, i) => i ? `Shape ${i + 1}: ${energyText(c.rel)} above the lowest, ${c.share < 0.01 ? "under 1" : "about " + Math.round(c.share * 100)} % at 25 °C` : res.list.length > 1 ? `Lowest energy found, about ${Math.round(c.share * 100)} % at 25 °C` : res.moves ? "Only one shape within 6 kcal/mol" : "This molecule has only one shape");
    const head = [
      now.given && res.start > 0.05 ? `The shape in the file, relaxed, is ${energyText(res.start)} above the lowest.` : "",
      !res.settled && res.moves ? (this.halt ? "Stopped early: there may be lower ones." : late ? `Stopped after ${seconds} s: there may be lower ones (menu: Search longer).` : "There may be lower ones (menu: Search longer).") : "",
      "MMFF94, in vacuum.",
    ].filter(Boolean).join(" ");
    this.found = { models, about, head };
    this.page = 0;
    this.again();
  }

  // ---------------------------------------------------------------- xtb

  /** xtb on the shape on screen, or on all shapes of a search; the result is ranked. */
  private async xtb(link: XtbLink, job: XtbJob, all: boolean) {
    const now = this.model;
    if (!now || this.searching) return;
    const why = xtbProblem(now);
    if (why) { new Notice(why, 8000); return; }
    if (all && (this.found?.models.length ?? 0) < 2 && typeof forceFieldOf(now) !== "string") { await this.search(SEARCH_SECONDS); if (this.gone || this.halt) return; }
    const from = all && this.found ? this.found.models : [this.model ?? now], onto = coordinates(from[0]);
    const where = inSolvent("none"), what = job === "free" ? "free energy" : "energy";
    const stopper = new AbortController();
    this.searching = true; this.stopXtb = () => stopper.abort();
    this.note.empty();
    const say = (k: number, now = "") => `GFN2-xTB ${where}: ${from.length > 1 ? `${k} of ${from.length} shapes ready` : now || "calculating"} …`;
    const text = this.note.createSpan({ text: say(0) }), stop = this.note.createEl("button", { cls: "ce-3d-stop", text: "Stop" });
    stop.onclick = (e) => { e.preventDefault(); e.stopPropagation(); stopper.abort(); };
    const good: Array<{ m: Model3D; r: XtbResult; e: number }> = [], changed: string[] = [];
    let next = 0, ready = 0, bad = "";
    const worker = async () => {
      while (next < from.length && !stopper.signal.aborted) {
        const m = from[next++], r = await link.run(m, job, stopper.signal, from.length > 1 ? undefined : (now) => { if (!this.gone) text.setText(say(0, now)); });
        ready++;
        if (!this.gone) text.setText(say(ready));
        if (typeof r === "string") { bad = bad || r; continue; }
        const diff = changedBonds(m, r.x);
        if (!diff.length && !keepsStereo(m, r.x)) diff.push("a stereocentre turned over");
        if (diff.length) { changed.push(diff.slice(0, 2).join(", ")); if (from.length > 1) continue; }
        good.push({ m, r, e: r.free ?? r.energy });
      }
    };
    await Promise.all(Array.from({ length: Math.min(link.sideBySide, from.length) }, worker));
    this.searching = false; this.stopXtb = null;
    if (this.gone) return;
    if (!good.length) { this.again(); this.note.setText(stopper.signal.aborted ? "The calculation was stopped." : changed.length ? `⚠ The bonds changed: ${changed[0]}.` : `⚠ ${bad}`); return; }
    good.sort((a, b) => a.e - b.e);
    const list = good.filter((g, i) => !good.slice(0, i).some((k) => Math.abs(k.e - g.e) < 0.1 && sameShape(g.m, k.r.x, g.r.x)));
    const low = list[0].e, weight = list.map((g) => Math.exp(-(g.e - low) / (0.0019872 * 298.15))), sum = weight.reduce((a, b) => a + b, 0);
    const facts = (r: XtbResult) => [r.gap !== undefined ? `HOMO–LUMO gap ${r.gap.toFixed(1)} eV` : "", r.dipole !== undefined ? `dipole ${r.dipole.toFixed(1)} D` : "", r.imaginary ? "not a true minimum (imaginary frequency)" : ""].filter(Boolean).join(", ");
    const about = list.map((g, i) => {
      const share = 100 * weight[i] / sum, part = share < 1 ? "under 1" : `about ${Math.round(share)}`, more = facts(g.r);
      return (list.length === 1 ? (from.length > 1 ? "All shapes end in this one" : `Optimized with GFN2-xTB, ${what} ${(g.e / HARTREE).toFixed(5)} Hartree`) : i ? `Shape ${i + 1}: ${energyText(g.e - low)} above the lowest, ${part} % at 25 °C` : `Lowest ${what}, ${part} % at 25 °C`) + (more ? `; ${more}` : "");
    });
    const head = [`GFN2-xTB ${where}.`,
      changed.length ? (from.length > 1 ? `${changed.length} ${changed.length === 1 ? "shape" : "shapes"} left out, because the bonds changed (${changed[0]}).` : `⚠ The bonds changed: ${changed[0]}. The picture still shows the drawn bonds.`) : "",
      stopper.signal.aborted ? "Stopped early: not all shapes are ranked." : bad ? `Some shapes failed: ${bad}` : ""].filter(Boolean).join(" ");
    const metal = !now.given && now.atoms.some((a, i) => isMetalEl(a) && now.bonds.filter((b) => b.a === i || b.b === i).length > 3);
    const first = align(list[0].r.x, onto), method = `GFN2-xTB ${where}${job === "free" ? ", free energy" : ""}`;
    this.found = { models: list.map((g, i) => ({ ...modelAt(g.m, i ? align(g.r.x, first) : first), given: false, quality: "ok" as const, issues: [], energy: g.e, method })), about, head: metal ? `${head} Check cis and trans at the metal: the start shape does not know them.` : head };
    this.page = 0;
    this.again();
  }
  private stopXtb: (() => void) | null = null;

  private xtbMenu(m: Menu) {
    const link = this.opts.xtb?.();
    if (!link || !this.model || this.searching) return;
    const model = this.model, where = inSolvent("none"), free = typeof forceFieldOf(this.model) !== "string" || (this.found?.models.length ?? 0) > 1;
    m.addItem((i) => i.setTitle(`GFN2-xTB: optimize ${where}`).setIcon("atom").onClick(() => { void this.xtb(link, "opt", false); }));
    if (free) {
      m.addItem((i) => i.setTitle(`GFN2-xTB: rank all shapes ${where}`).setIcon("list-ordered").onClick(() => { void this.xtb(link, "opt", true); }));
      m.addItem((i) => i.setTitle("GFN2-xTB: rank by free energy (slower)").setIcon("list-ordered").onClick(() => { void this.xtb(link, "free", true); }));
    } else m.addItem((i) => i.setTitle("GFN2-xTB: free energy (slower)").setIcon("list-ordered").onClick(() => { void this.xtb(link, "free", false); }));
    m.addItem((i) => i.setTitle("GFN2-xTB in a solvent: file for the program xtb").setIcon("droplet").onClick((e) => {
      const list = new Menu();
      for (const [id, name] of Object.entries(XTB_SOLVENTS)) if (id !== "none") list.addItem((k) => k.setTitle(name).onClick(() => link.handOver(model, id)));
      const r = this.box.getBoundingClientRect();
      list.showAtPosition(e && "clientX" in e && e.clientX ? { x: e.clientX, y: e.clientY } : { x: r.left + 20, y: r.top + 20 });
    }));
    m.addSeparator();
  }

  private pager: HTMLElement | null = null;
  private pageNames: (() => void) | null = null;

  // ---------------------------------------------------------------- mouse, touch and keys

  private listen() {
    const el = this.box;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      this.startTurn(e.clientX, e.clientY);
      el.focus({ preventScroll: true });
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => this.moveTurn(e.clientX, e.clientY));
    const end = () => this.endTurn();
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    // Live Preview would put the cursor into the text behind the picture
    el.addEventListener("mousedown", (e) => e.stopPropagation());
    el.addEventListener("wheel", (e) => {
      if (this.onCanvas) return;
      if (!this.opts.alone && !e.ctrlKey && !e.metaKey && el.ownerDocument.activeElement !== el) return; // the note scrolls
      e.preventDefault();
      this.zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 20 : e.deltaY)) * 0.002));
    }, { passive: false });
    el.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); this.reset(); });
    el.addEventListener("keydown", (e) => {
      const step: Record<string, [number, number]> = { ArrowLeft: [0, -8], ArrowRight: [0, 8], ArrowUp: [-8, 0], ArrowDown: [8, 0] };
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (step[e.key]) { this.state.rotX += step[e.key][0]; this.state.rotY += step[e.key][1]; this.draw(); }
      else if (e.key === "+" || e.key === "=") this.zoomBy(1.12);
      else if (e.key === "-") this.zoomBy(1 / 1.12);
      else if (e.key === "Escape" && !this.opts.alone) el.blur();
      else return;
      e.preventDefault(); e.stopPropagation();
    });
  }

  startTurn(x: number, y: number) { this.drag = { x, y }; this.stopSpin(); }
  moveTurn(x: number, y: number) {
    if (!this.drag) return;
    this.state.rotY += (x - this.drag.x) * 0.55;
    this.state.rotX += (y - this.drag.y) * 0.55;
    this.drag = { x, y };
    this.draw();
  }
  endTurn() { this.drag = null; if (this.heavy) this.draw(); }

  /** Another height than the one it was made with: the card of a Canvas was resized. */
  setHeight(height: number) {
    if (height === this.opts.height) return;
    this.opts = { ...this.opts, height };
    this.box.setCssStyles({ height: `${height}px` });
    this.draw();
  }

  /** The Canvas was zoomed: as many real pixels as the screen shows, and not more. */
  setScale(scale: number) {
    const s = Math.max(0.25, Math.min(6, scale));
    if (Math.abs(s / this.scale - 1) < 0.12) return;
    this.scale = s;
    this.draw();
  }

  zoomBy(f: number) { this.state.zoom = Math.max(0.35, Math.min(12, this.state.zoom * f)); this.draw(); }

  private reset() { this.state.rotX = DEFAULT_3D_STATE.rotX; this.state.rotY = DEFAULT_3D_STATE.rotY; this.state.zoom = 1; this.draw(); }

  private spinButton: (() => void) | null = null;
  private stopSpin() { if (this.state.spin) { this.state.spin = false; this.spinButton?.(); this.draw(); } }

  // ---------------------------------------------------------------- the bar

  private buildToolbar() {
    const bar = this.bar = this.host.createDiv({ cls: "ce-3d-bar" });
    const sel = this.styleBox = bar.createEl("select", { cls: "dropdown ce-3d-style" });
    for (const [v, name] of STYLES) sel.createEl("option", { value: v, text: name });
    sel.value = this.state.style;
    sel.onchange = () => { this.state.style = sel.value as Style3D; this.draw(); };
    const button = (icon: string, title: string, fn: (e: MouseEvent) => void, into: HTMLElement = bar) => this.button(into, icon, title, fn);
    const toggle = (icon: string, title: string, get: () => boolean, set: (v: boolean) => void) => {
      const b = button(icon, title, () => { set(!get()); paint(); this.draw(); });
      const paint = () => b.toggleClass("is-active", get());
      paint();
      return paint;
    };
    toggle("droplet", "Show hydrogens", () => this.state.showH, (v) => { this.state.showH = v; });
    toggle("tag", "Show element symbols", () => this.state.labels, (v) => { this.state.labels = v; });
    this.spinButton = toggle("rotate-cw", "Turn by itself", () => this.state.spin, (v) => { this.state.spin = v; });
    button("mountain", "Find the best shape (MMFF94)", () => { void this.search(SEARCH_SECONDS); });
    const pager = this.pager = bar.createSpan({ cls: "ce-3d-pager" });
    const back = button("chevron-left", "Previous structure in this file", () => this.turnPage(-1), pager);
    this.pageText = pager.createSpan({ cls: "ce-3d-page", text: `1 / ${this.pages()}` });
    const on = button("chevron-right", "Next structure in this file", () => this.turnPage(1), pager);
    this.pageNames = () => { back.setAttribute("aria-label", this.found ? "Previous shape" : "Previous structure in this file"); on.setAttribute("aria-label", this.found ? "Next shape" : "Next structure in this file"); };
    pager.toggleClass("ce-hidden", this.pages() < 2);
    for (const b of this.opts.buttons ?? []) button(b.icon, b.title, b.onClick);
    button("more-horizontal", "More", (e) => {
      const m = new Menu();
      this.fillMenu(m);
      this.opts.onMenu?.(m);
      this.cardMenu?.(m);
      m.showAtMouseEvent(e);
    });
  }

  private button(into: HTMLElement, icon: string, title: string, fn: (e: MouseEvent) => void) {
    const b = into.createEl("button", { cls: "clickable-icon", attr: { "aria-label": title } });
    setIcon(b, icon);
    b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fn(e); };
    return b;
  }
  /** One more button in the bar, before the "…" menu. */
  addButton(icon: string, title: string, fn: () => void) {
    if (!this.bar) return;
    const last = this.bar.lastElementChild;
    const b = this.button(this.bar, icon, title, fn);
    if (last) this.bar.insertBefore(b, last);
  }

  /** Copy and save entries — the same list in the note and in the window. */
  fillMenu(m: Menu) {
    const copy = (what: (m: Model3D) => string, msg: string) => async () => { if (!this.model) return; await navigator.clipboard.writeText(what(this.model)); new Notice(msg); };
    const title = this.model?.given ? "Coordinates from a file (ChemEdit)" : this.model?.energy !== undefined ? `ChemEdit, optimized with ${this.model.method ?? "MMFF94"}, ${this.model.energy.toFixed(3)} kcal/mol` : undefined;
    if (this.model && !this.searching) {
      m.addItem((i) => i.setTitle("Find the best shape").setIcon("mountain").onClick(() => { void this.search(SEARCH_SECONDS); }));
      if (this.found) m.addItem((i) => i.setTitle("Search longer (1 minute)").setIcon("timer").onClick(() => { void this.search(60); }));
      if (this.model.energy === undefined) m.addItem((i) => i.setTitle("Optimize this shape").setIcon("chevrons-down").onClick(() => this.relaxNow()));
      if (this.found) m.addItem((i) => i.setTitle("Back to the first shape").setIcon("undo-2").onClick(() => { this.found = null; this.page = 0; this.again(); }));
      m.addSeparator();
      this.xtbMenu(m);
    }
    m.addItem((i) => i.setTitle("Copy picture (SVG)").setIcon("image").onClick(copy(() => this.svg(), "3D picture copied as SVG")));
    m.addItem((i) => i.setTitle("Copy XYZ coordinates").setIcon("copy").onClick(copy((x) => modelToXyz(x, title), "XYZ copied")));
    // a V2000 Molfile has three digits for the number of atoms
    if ((this.model?.atoms.length ?? 0) < 1000) m.addItem((i) => i.setTitle("Copy 3D Molfile").setIcon("file-text").onClick(copy((x) => modelToMolfile(x, undefined, title), "3D Molfile copied")));
    const { save, smiles } = this.opts, now = this.model;
    if (now?.given && smiles && now.atoms.length <= 300) m.addItem((i) => i.setTitle("Copy SMILES").setIcon("copy").onClick(async () => {
      try { await navigator.clipboard.writeText(smiles(now)); new Notice("SMILES copied"); } catch (e) { new Notice(errMsg(e)); }
    }));
    if (save && now) {
      m.addSeparator();
      m.addItem((i) => i.setTitle("Save as .xyz file").setIcon("save").onClick(() => save(now, "xyz")));
      if (now.atoms.length < 1000) m.addItem((i) => i.setTitle("Save as 3D .mol file").setIcon("save").onClick(() => save(now, "mol")));
      const all = this.found, { saveAll } = this.opts;
      if (all && all.models.length > 1 && saveAll) m.addItem((i) => i.setTitle("Save all shapes (.xyz)").setIcon("save-all").onClick(() => saveAll(all.models, all.about)));
      if (now.given && now.atoms.length <= 300) m.addItem((i) => i.setTitle("Save as a drawing (.cdxml)").setIcon("hexagon").onClick(() => save(now, "cdxml")));
    }
    m.addSeparator();
    m.addItem((i) => i.setTitle("Straighten (reset the turn)").setIcon("rotate-ccw").onClick(() => this.reset()));
  }

  // ---------------------------------------------------------------- drawing

  /** The colours behind the picture, read once and again when the theme changes. */
  private look() {
    const body = this.host.ownerDocument.body;
    this.dark = this.opts.dark ?? body.hasClass("theme-dark");
    const c = /(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(this.win.getComputedStyle(this.box).backgroundColor);
    const hex = c && !/rgba\(.*,\s*0\)/.test(c.input) ? "#" + [c[1], c[2], c[3]].map((v) => parseInt(v).toString(16).padStart(2, "0")).join("") : "";
    this.fade = hex || (this.dark ? "#1e1e1e" : "#ffffff");
  }

  private options(width: number, height: number): View3DOptions {
    const s = this.state;
    return { style: s.style, width, height, rotX: s.rotX, rotY: s.rotY, zoom: s.zoom, showH: s.showH, labels: s.labels, dark: this.dark, fade: this.fade, palette: this.opts.palette, background: null, idPrefix: this.id };
  }

  /** The picture as an SVG string (for copying, saving or exporting). */
  svg(width?: number, height?: number): string {
    if (!this.model) return "";
    return renderModel3D(this.model, this.options(width ?? this.opts.width ?? (this.width || 520), height ?? this.opts.height ?? 300));
  }

  /** Ask for a new picture. However often this is called, there is one for each screen refresh at most. */
  draw() {
    if (this.frame !== null || this.gone || !this.seen || !this.model) return;
    this.frame = this.win.requestAnimationFrame((now) => this.paint(now));
  }

  private paint(now: number) {
    this.frame = null;
    if (!this.seen || !this.painter || !this.model || this.gone) return;
    if (this.state.spin) {
      const dt = now - this.lastSpin;
      if (dt < SPIN_MS - 4) { this.draw(); return; }
      this.state.rotY += Math.min(dt, 100) * 0.018;
      this.lastSpin = now;
    }
    const width = this.opts.width ?? (this.width || Math.round(this.box.clientWidth));
    if (width > 0) {
      const o = this.options(width, this.opts.height ?? 300), ratio = Math.min(Math.min(2, this.win.devicePixelRatio || 1) * this.scale, Math.max(1, MAX_SIDE / Math.max(width, this.opts.height ?? 300)));
      if (this.settle !== null) { this.win.clearTimeout(this.settle); this.timers.delete(this.settle); this.settle = null; }
      const moving = (this.drag !== null && !this.full) || this.state.spin;
      this.full = false;
      if (this.heavy && moving) {
        this.painter.quick(o, ratio);
        if (!this.state.spin) { this.settle = this.win.setTimeout(() => { this.settle = null; this.full = true; this.draw(); }, 160); this.timers.add(this.settle); }
      } else {
        const t = performance.now();
        this.painter.draw(o, ratio);
        if (this.model.atoms.length > LARGE) this.heavy = performance.now() - t > 14;
      }
    }
    if (this.state.spin) this.draw();
  }

  /** A still SVG instead of the canvas: for printing. */
  private still() {
    this.load();
    if (!this.model) return;
    setSvg(this.box, this.svg());
    this.io?.disconnect();
  }

  destroy() {
    this.gone = true; this.halt = true; this.stopXtb?.();
    this.unsettle?.(); this.unsettle = null;
    if (this.frame !== null) this.win.cancelAnimationFrame(this.frame);
    for (const t of this.timers) this.win.clearTimeout(t);
    this.timers.clear();
    this.ro?.disconnect(); this.io?.disconnect(); this.theme?.disconnect();
    this.painter?.release();
    this.ro = null; this.io = null; this.theme = null; this.painter = null; this.model = null;
  }
}

/** Why there is no better shape than the estimate. */
function why(m: Model3D): string { const f = forceFieldOf(m); return typeof f === "string" ? f : ""; }

/** The 3D view in a window of its own. */
export class Structure3DModal extends Modal {
  private view: Model3DView | null = null;
  // NB: a Modal already owns `doc` and `win` at run time, so our own fields must be called something else
  constructor(app: App, private structure: Source3D, private look: Pick<View3DSetup, "palette" | "state" | "save" | "smiles" | "saveAll" | "estimate"> = {}, private heading = "3D preview") { super(app); }

  onOpen() {
    this.titleEl.setText(this.heading);
    this.modalEl.addClass("ce-3d-modal");
    this.view = new Model3DView(this.contentEl.createDiv(), this.structure, { height: 420, alone: true, ...this.look });
    const foot = this.contentEl.createDiv({ cls: "ce-3d-foot ce-lab-muted" });
    this.view.onReady = (m) => foot.setText(m.given
      ? `${m.atoms.length} atoms, coordinates from the file.`
      : m.energy !== undefined ? `${m.atoms.length} atoms, hydrogens included. Shape optimized with the MMFF94 force field: a good shape, maybe not the best one.`
        : `${m.atoms.length} atoms, hydrogens included. Estimated shape, good enough to look at — not a calculated structure. ${why(m)}`);
  }

  onClose() {
    this.view?.destroy();
    this.contentEl.empty();
  }
}
