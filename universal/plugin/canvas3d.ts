/**
 * 3D on the Obsidian Canvas: a card that holds one ```chem3d block, one ![[file|3d]] link or a 3D file becomes a picture
 * that fills the card and turns with the mouse.
 *
 * Obsidian lays a cover over every card, so that a drag moves it. A card that is selected alone gives its picture the
 * mouse instead; its top bar still moves it, and so does every card that is not selected. The Canvas is scaled with CSS,
 * so the picture is drawn again when the zoom has settled: sharp close by, cheap from far away.
 * Nothing here changes a card unless the reader asks for it.
 */
import { App, ItemView, Menu, Notice, TFile } from "obsidian";
import type ChemEditPlugin from "./main";
import { ChemDoc, isEmpty } from "../chem/model";
import { parseAny } from "../chem/index";
import { bodyOf, readCard, setOptions, writeCard } from "../chem/card3d";
import { fileModels, kind3D } from "../chem/coords3d";
import { errMsg } from "../chem/util";
import type { Model3DView } from "./view3d";
import { canvasOf, CanvasApi, CanvasNode } from "./bridges/types";
import { extractDataFromSvg } from "./svgmeta";
import { readDrawing } from "./vaultread";
import { placeOnCanvas } from "./canvasplace";

const EMBED = /^!\[\[([^\]\n|#]+)[^\]\n]*\]\]$/;

// ---------------------------------------------------------------- finding the card around a picture

interface Place { canvas: CanvasApi; node: CanvasNode; el: HTMLElement }

function placeOf(app: App, inside: HTMLElement): Place | null {
  const el = inside.closest<HTMLElement>(".canvas-node");
  if (!el) return null;
  for (const leaf of app.workspace.getLeavesOfType("canvas")) {
    const canvas = canvasOf(leaf.view);
    for (const node of canvas?.nodes?.values() ?? []) if (node.nodeEl === el) return { canvas: canvas as CanvasApi, node, el };
  }
  return null;
}

/** Is the picture all there is in this card? In a note on the Canvas it stays one part of the note. */
function fills(node: CanvasNode): boolean {
  if (typeof node.text === "string") return readCard(node.text)?.lang === "chem3d" || EMBED.test(node.text.trim());
  return node.file instanceof TFile && !["md", "canvas"].includes(node.file.extension.toLowerCase());
}

// ---------------------------------------------------------------- the zoom of the Canvas

/** One watcher for each Canvas, however many 3D cards it has. It tells them the scale when the zoom has settled. */
class Zoom {
  private static all = new WeakMap<CanvasApi, Zoom>();
  private cards = new Map<Model3DView, HTMLElement>();
  private mo: MutationObserver | null = null;
  private timer: number | null = null;
  static of(canvas: CanvasApi) { let z = Zoom.all.get(canvas); if (!z) Zoom.all.set(canvas, z = new Zoom(canvas)); return z; }
  private constructor(private canvas: CanvasApi) {}

  add(view: Model3DView, el: HTMLElement) {
    this.cards.set(view, el);
    if (!this.mo) {
      const moving = this.canvas.canvasEl ?? el.parentElement;
      if (moving) {
        this.mo = new MutationObserver(() => this.later());
        this.mo.observe(moving, { attributes: true, attributeFilter: ["style"] });
      }
    }
    view.setScale(this.scale());
  }
  remove(view: Model3DView) {
    this.cards.delete(view);
    if (this.cards.size) return;
    this.mo?.disconnect(); this.mo = null;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }
  private later() {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { this.timer = null; const s = this.scale(); for (const v of this.cards.keys()) v.setScale(s); }, 180);
  }
  /** Measured, not asked: how large a card is on screen. */
  scale(): number {
    for (const el of this.cards.values()) if (el.isConnected && el.offsetWidth) return el.getBoundingClientRect().width / el.offsetWidth;
    return 1;
  }
}

// ---------------------------------------------------------------- the card

/** Called by the 3D view when it first comes near the screen; returns what to do when it goes away. */
export function settleOnCanvas(plugin: ChemEditPlugin, view: Model3DView): (() => void) | null {
  const at = placeOf(plugin.app, view.host);
  if (!at) return null;
  const { canvas, node, el } = at, zoom = Zoom.of(canvas), stop = new AbortController();
  view.onCanvas = true;
  zoom.add(view, el);
  const leave = () => { stop.abort(); zoom.remove(view); };
  if (!fills(node)) return leave;

  const content = node.contentEl ?? view.host.closest<HTMLElement>(".canvas-node-content") ?? el;
  const cover = node.contentBlockerEl ?? el.querySelector<HTMLElement>(".canvas-node-content-blocker");
  el.addClass("ce-3d-card");
  view.host.addClass("is-card");
  view.addButton("zoom-in", "Larger", () => view.zoomBy(1.2));
  view.addButton("zoom-out", "Smaller", () => view.zoomBy(1 / 1.2));
  view.cardMenu = (m) => cardMenu(plugin, canvas, node, m, view);

  // the picture takes the whole card, whatever Obsidian or a theme puts around it
  let left = 0, top = 0;
  const fit = () => {
    const w = content.clientWidth, h = content.clientHeight, r = content.getBoundingClientRect();
    if (!w || !h || !r.width) return;
    const k = content.offsetWidth ? r.width / content.offsetWidth : 1, mine = view.host.getBoundingClientRect();
    left += (r.left - mine.left) / k + content.clientLeft; top += (r.top - mine.top) / k + content.clientTop;
    view.host.setCssStyles({ left: `${left}px`, top: `${top}px`, width: `${w}px` });
    view.setHeight(h);
  };
  fit();
  const win = el.ownerDocument.defaultView;
  const ro = win?.ResizeObserver ? new win.ResizeObserver(() => fit()) : null;
  ro?.observe(content);

  const alone = () => canvas.selection.size === 1 && canvas.selection.has(node) && !(typeof node.text === "string" && node.isEditing);
  const refresh = () => { const on = alone(); if (el.hasClass("ce-3d-on") !== on) el.toggleClass("ce-3d-on", on); if (!on) through(false); };
  const through = (on: boolean) => cover?.toggleClass("ce-3d-through", on);
  // Obsidian marks the selected card with a class; its name is not ours to know
  const mo = new MutationObserver(refresh);
  mo.observe(el, { attributes: true, attributeFilter: ["class"] });
  refresh();

  const within = (b: Element, e: MouseEvent) => { const r = b.getBoundingClientRect(); return r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; };
  const controlAt = (e: MouseEvent) => Array.from(view.host.querySelectorAll<HTMLElement>("button, select")).find((b) => within(b, e));
  const onPicture = (e: MouseEvent) => within(view.box, e) && !within(view.bar ?? view.note, e);
  const o = { capture: true, signal: stop.signal };
  let swallow = false, turning: number | null = null, press: HTMLElement | null = null;

  el.addEventListener("pointerdown", (e) => {
    swallow = false; press = null;
    refresh();
    if (!alone() || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || canvas.isHoldingSpace) return;
    const control = controlAt(e);
    if (control) {
      e.stopPropagation();
      // a finger comes without a move before it, so the cover was still in the way
      if (!control.contains(e.target as Node)) { e.preventDefault(); press = control; }
      return;
    }
    if (!onPicture(e)) return;
    e.preventDefault(); e.stopPropagation();
    swallow = true; turning = e.pointerId;
    view.startTurn(e.clientX, e.clientY);
    try { el.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
  }, o);
  el.addEventListener("pointermove", (e) => {
    if (turning === e.pointerId) { e.stopPropagation(); view.moveTurn(e.clientX, e.clientY); return; }
    if (e.buttons) return;
    refresh();
    through(alone() && !!controlAt(e));
  }, o);
  const end = (e: PointerEvent) => {
    if (turning === e.pointerId) { turning = null; e.stopPropagation(); view.endTurn(); return; }
    const b = press; press = null;
    if (e.type !== "pointerup" || !b || controlAt(e) !== b) return;
    e.stopPropagation();
    const list = b.matches("select") ? b.closest("select") : null;
    if (list) { try { list.showPicker(); } catch { b.focus(); } }
    else b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
    swallow = true;
  };
  el.addEventListener("pointerup", end, o);
  el.addEventListener("pointercancel", end, o);
  el.addEventListener("click", (e) => { if (swallow && e.isTrusted) { e.preventDefault(); e.stopPropagation(); } refresh(); }, o);
  // a click on a button must not open the card for editing
  view.bar?.addEventListener("click", (e) => { if ((e.target as Element).closest("button, select")) e.stopPropagation(); }, { signal: stop.signal });
  el.addEventListener("dblclick", (e) => {
    if (!alone() || !within(view.box, e)) return;
    e.preventDefault(); e.stopPropagation();
    if (typeof node.text !== "string" || controlAt(e)) return; // a file card: the Canvas toolbar opens it
    const link = EMBED.exec(node.text.trim());
    if (link) void plugin.app.workspace.openLinkText(link[1], "", "tab");
    else editCard(plugin, canvas, node);
  }, o);

  return () => {
    leave(); mo.disconnect(); ro?.disconnect(); through(false);
    el.removeClass("ce-3d-card", "ce-3d-on");
  };
}

/** Write a card's text. False when this version of Obsidian does it in another way. */
function setText(canvas: CanvasApi, node: CanvasNode, text: string): boolean {
  if (canvas.readonly || typeof node.getData !== "function" || typeof node.setData !== "function") return false;
  node.setData({ ...node.getData(), text });
  if (node.text !== text) node.setText?.(text);
  if (node.text !== text) return false;
  canvas.requestSave();
  return true;
}

async function write(canvas: CanvasApi, node: CanvasNode, before: string, text: string, done: string) {
  // the card may have been changed or deleted while the editor was open
  if (node.text === before && !(canvas.nodes && ![...canvas.nodes.values()].includes(node)) && setText(canvas, node, text)) { new Notice(done); return; }
  await navigator.clipboard.writeText(text);
  new Notice("The card could not be changed, so nothing was written. The new text was copied to the clipboard.", 8000);
}

function editCard(plugin: ChemEditPlugin, canvas: CanvasApi, node: CanvasNode) {
  const before = node.text ?? "", card = readCard(before);
  if (!card) return;
  let doc: ChemDoc;
  try {
    if (fileModels(card.body.trim())) { new Notice("This card holds 3D coordinates. A drawing would replace them, so it is only shown.", 8000); return; }
    doc = parseAny(card.body.trim());
  } catch (e) { new Notice(errMsg(e), 8000); return; }
  plugin.openEditor(doc, (r) => {
    if (isEmpty(r.doc)) { new Notice("The drawing is empty, so the card was not changed."); return; }
    void write(canvas, node, before, writeCard(card.options, bodyOf(r.doc)), "Structure updated");
  }, { title: "Edit structure" });
}

/** What can be done with a 3D card: in its own "…" menu and in the right-click menu of the Canvas. */
function cardMenu(plugin: ChemEditPlugin, canvas: CanvasApi, node: CanvasNode, m: Menu, view?: Model3DView) {
  const before = node.text ?? "", card = typeof node.text === "string" ? readCard(node.text) : null;
  if (card?.lang !== "chem3d" || canvas.readonly) return;
  m.addSeparator();
  m.addItem((i) => i.setTitle("Edit structure").setIcon("pencil").onClick(() => editCard(plugin, canvas, node)));
  if (view) m.addItem((i) => i.setTitle("Keep this view in the card").setIcon("pin").onClick(() => {
    const s = view.state, yes = (v: boolean) => (v ? "yes" : "no"), round = (v: number) => String(Math.round(v) % 360);
    void write(canvas, node, before, writeCard(setOptions(card.options, { style: s.style, hydrogens: yes(s.showH), labels: yes(s.labels), turn: `${round(s.rotX)} ${round(s.rotY)}`, zoom: s.zoom.toFixed(2) }), card.body), "The card opens like this from now on");
  }));
}

// ---------------------------------------------------------------- making a 3D card

const FILES = ["svg", "mol", "chemedit", "smi", "sdf", "cdxml", "cdx", "ket", "cml", "xyz", "mol2", "pdb", "cif", "mmcif", "ent"];
const LANGS: Record<string, "smiles" | "mol" | "chemedit" | "cdxml" | "ket"> = { smiles: "smiles", smi: "smiles", mol: "mol", molfile: "mol", chemedit: "chemedit", cdxml: "cdxml", ket: "ket" };
const is3D = (node: CanvasNode) => (typeof node.text === "string" ? readCard(node.text)?.lang === "chem3d" : !!node.nodeEl?.hasClass("ce-3d-card"));

/** The text of a 3D card for what another card shows. Throws a message for the reader. */
async function text3D(plugin: ChemEditPlugin, node: CanvasNode): Promise<string> {
  let doc: ChemDoc | null = null;
  const file = node.file;
  if (file instanceof TFile) {
    const ext = file.extension.toLowerCase();
    if (!FILES.includes(ext)) throw new Error(`${file.name} holds no structure.`);
    if (ext === "svg") {
      const data = extractDataFromSvg(await plugin.app.vault.cachedRead(file));
      if (!data) throw new Error(`${file.name} holds no structure.`);
      doc = parseAny(data.data);
    } else {
      // real coordinates stay in their file; the card only points to it
      if (kind3D("", ext) && fileModels(await plugin.app.vault.cachedRead(file), ext)) return `![[${file.path}|3d]]`;
      doc = await readDrawing(plugin.app, file);
    }
  } else if (typeof node.text === "string") {
    const text = node.text.trim(), card = readCard(text);
    if (card) { if (!LANGS[card.lang]) throw new Error("This card holds no structure."); doc = parseAny(card.body, LANGS[card.lang]); }
    else if (text && !/\n/.test(text) && text.length < 2000) {
      try { doc = parseAny(text, "smiles"); } catch { /* a name, perhaps */ }
      if (!doc || isEmpty(doc)) { const smiles = plugin.settings.nameLookup ? await plugin.resolveName(text) : null; doc = smiles ? parseAny(smiles, "smiles") : null; }
    }
  }
  if (!doc || isEmpty(doc) || !doc.atoms.length) throw new Error("This card holds no structure.");
  if (doc.arrows.length) throw new Error("This is a reaction. Select a card with one structure.");
  return writeCard([], bodyOf(doc));
}

const WIDTH = 340, HEIGHT = 300, GAP = 40;

/** Right of the card it belongs to, or below it, or the nearest free place on screen. */
export function beside(canvas: { nodes?: Map<string, unknown> }, from: { x: number; y: number; width: number; height: number }, w: number, h: number): { x: number; y: number } {
  const free = (p: { x: number; y: number }) => ![...(canvas.nodes?.values() ?? [])].some((v) => {
    const n = v as CanvasNode & { label?: unknown };
    return !(n.label !== undefined && n.file === undefined && n.text === undefined) && p.x < n.x + n.width + 10 && n.x < p.x + w + 10 && p.y < n.y + n.height + 10 && n.y < p.y + h + 10;
  });
  const spots = [{ x: from.x + from.width + GAP, y: from.y }, { x: from.x, y: from.y + from.height + GAP }, { x: from.x - w - GAP, y: from.y }, { x: from.x, y: from.y - h - GAP }];
  return spots.find(free) ?? placeOnCanvas(canvas, w, h);
}

/** The 3D button and menu entry of the Canvas: a 3D card beside each selected card, or a new one from a drawing. */
export async function show3DOnCanvas(plugin: ChemEditPlugin, canvas: CanvasApi, nodes: CanvasNode[]) {
  if (canvas.readonly) { new Notice("This canvas is locked."); return; }
  const add = (text: string, pos: { x: number; y: number }, h = HEIGHT) => {
    canvas.createTextNode({ pos, size: { width: WIDTH, height: h }, text, save: true, focus: false }); // focus would open the card as text
    canvas.requestSave();
  };
  const hint = () => new Notice("Click the 3D card once, then drag in it to turn the structure. Its top bar moves the card.", 7000);
  const from = nodes.filter((n) => n.text !== undefined || n.file !== undefined);
  if (!from.length) {
    plugin.openEditor(null, (r) => {
      if (!r.doc.atoms.length || r.doc.arrows.length) { new Notice("Draw one structure, without a reaction arrow."); return; }
      add(writeCard([], bodyOf(r.doc)), placeOnCanvas(canvas, WIDTH, HEIGHT)); hint();
    }, { title: "Draw a structure for a 3D card" });
    return;
  }
  let made = 0; const bad: string[] = [];
  for (const node of from) {
    if (is3D(node)) { bad.push("This card is in 3D already."); continue; }
    try { const text = await text3D(plugin, node), h = Math.max(HEIGHT, Math.min(500, node.height)); add(text, beside(canvas, node, WIDTH, h), h); made++; } catch (e) { bad.push(errMsg(e)); }
  }
  if (made) hint();
  if (bad.length) new Notice([...new Set(bad)].slice(0, 3).join("\n"), 7000);
}

/** The right-click menu of a card. The event is not in Obsidian's public list; where it is missing, the toolbar button does the same. */
export function canvasMenu3D(plugin: ChemEditPlugin) {
  const on = plugin.app.workspace.on.bind(plugin.app.workspace) as unknown as (name: string, fn: (menu: Menu, node: CanvasNode) => void) => ReturnType<typeof plugin.app.workspace.on>;
  plugin.registerEvent(on("canvas:node-menu", (menu, node) => {
    const canvas = node.canvas ?? canvasOf(plugin.app.workspace.getActiveViewOfType(ItemView) as ItemView);
    if (!canvas || canvas.readonly) return;
    if (is3D(node)) { cardMenu(plugin, canvas, node, menu); return; }
    const ext = node.file instanceof TFile ? node.file.extension.toLowerCase() : "", card = typeof node.text === "string" ? readCard(node.text) : null;
    if (!FILES.includes(ext) && !(card && LANGS[card.lang])) return;
    menu.addItem((i) => i.setTitle("Show in 3D beside it").setIcon("box").onClick(() => { void show3DOnCanvas(plugin, canvas, [node]); }));
  }));
}
