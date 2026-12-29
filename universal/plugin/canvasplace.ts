// Where a new structure goes on a Canvas: the middle of what the user sees, or the nearest free place to it.
export interface Box { x: number; y: number; width: number; height: number }
interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
interface CanvasLike {
  x?: number; y?: number;
  nodes?: Map<string, unknown>;
  getViewportBBox?: () => Bounds;
  posCenter?: () => { x: number; y: number };
}

const GAP = 20;
const ok = (...n: unknown[]) => n.every((v) => typeof v === "number" && Number.isFinite(v));
const hits = (a: Box, b: Box) =>
  a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP;

/** The part of the canvas on screen; without a size when Obsidian only tells the middle. */
function visible(canvas: CanvasLike): Box {
  try {
    const b = canvas.getViewportBBox?.();
    if (b && ok(b.minX, b.minY, b.maxX, b.maxY)) return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY };
  } catch { /* other version of Obsidian */ }
  try {
    const c = canvas.posCenter?.();
    if (c && ok(c.x, c.y)) return { x: c.x, y: c.y, width: 0, height: 0 };
  } catch { /* other version of Obsidian */ }
  // canvas.x and canvas.y are the middle of the view, already in canvas units
  return { x: ok(canvas.x) ? canvas.x! : 0, y: ok(canvas.y) ? canvas.y! : 0, width: 0, height: 0 };
}

/** Top left corner for a new node of this size. */
export function placeOnCanvas(canvas: unknown, width: number, height: number): { x: number; y: number } {
  const c = canvas as CanvasLike, view = visible(c);
  const mid = { x: view.x + view.width / 2 - width / 2, y: view.y + view.height / 2 - height / 2 };
  const taken: Box[] = [];
  for (const n of c.nodes?.values?.() ?? []) {
    const b = n as Box & { label?: unknown; file?: unknown; text?: unknown };
    // a structure may lie inside a group
    if (ok(b.x, b.y, b.width, b.height) && !(b.label !== undefined && b.file === undefined && b.text === undefined)) taken.push(b);
  }
  const free = (p: { x: number; y: number }) => !taken.some((b) => hits({ ...p, width, height }, b));
  if (free(mid)) return mid;
  const inView = (p: { x: number; y: number }) =>
    p.x >= view.x && p.y >= view.y && p.x + width <= view.x + view.width && p.y + height <= view.y + view.height;
  const step = Math.max(40, Math.min(width, height) / 3), spots: Array<{ x: number; y: number; d: number }> = [];
  for (let i = -12; i <= 12; i++) for (let j = -12; j <= 12; j++) {
    const p = { x: mid.x + i * step, y: mid.y + j * step };
    if (inView(p)) spots.push({ ...p, d: i * i + j * j });
  }
  spots.sort((a, b) => a.d - b.d);
  const s = spots.find(free);
  // no free place on screen: the middle, on top, is easier to find than a place outside the view
  return s ? { x: s.x, y: s.y } : mid;
}
