// ChemEdit's own GFN2-xTB (src/chem/gfn2.ts), run in background workers: no other program, no internet, also on phones and in a browser.
import source from "worker:../chem/gfn2worker";
import { coordinates } from "../chem/conformers";
import type { QmInput, QmShape, Thermo } from "../chem/gfn2job";
import type { QmAnswer, QmNews, QmTask } from "../chem/gfn2worker";
import type { Model3D } from "../chem/geom3d";
import { totalCharge, unpaired, XtbJob, xtbProblem, XtbResult } from "../chem/xtb";

/** The most atoms for an optimization, and for a free energy. */
export const QM_ATOMS = { opt: 200, free: 110 };
/** Workers side by side: half of the processor, four at the most. */
export const qmSideBySide = () => Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)));

let address = "";
function start(): Worker {
  address ||= URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  return new Worker(address);
}

/** At most qmSideBySide() tasks run at the same time; the others wait here. */
let busy = 0;
const queue: Array<() => void> = [];
const idle: Worker[] = [];
let tidy = 0;
function release() {
  busy--;
  const next = queue.shift();
  if (next) next();
  else if (!busy) { window.clearTimeout(tidy); tidy = window.setTimeout(() => { if (!busy) for (const w of idle.splice(0)) w.terminate(); }, 20000); }
}
function task(t: QmTask, signal: AbortSignal, tell?: (k: number) => void): Promise<QmAnswer> {
  return new Promise((done) => {
    const go = () => {
      busy++;
      if (signal.aborted) { done("Stopped."); release(); return; }
      let w: Worker;
      try { w = idle.pop() ?? start(); } catch { done("Calculations in the background are not possible here."); release(); return; }
      const end = (r: QmAnswer, keep: boolean) => { signal.removeEventListener("abort", stop); w.onmessage = null; w.onerror = null; if (keep) idle.push(w); else w.terminate(); done(r); release(); };
      const stop = () => end("Stopped.", false);
      signal.addEventListener("abort", stop);
      w.onmessage = (e: MessageEvent<QmNews>) => { if ("tell" in e.data) tell?.(e.data.tell); else end(e.data.done, true); };
      w.onerror = (e) => { e.preventDefault(); end(`The calculation stopped: ${e.message || "the background worker could not start"}.`, false); };
      w.postMessage(t);
    };
    if (busy < qmSideBySide()) go(); else queue.push(go);
  });
}

export async function runOwn(m: Model3D, job: XtbJob, signal: AbortSignal, tell?: (text: string) => void): Promise<XtbResult | string> {
  const why = xtbProblem(m), n = m.atoms.length, most = QM_ATOMS[job];
  if (why) return why;
  if (n > most) return `Too large: ${n} atoms. The most is ${most} for ${job === "free" ? "a free energy" : "an optimization"}.`;
  const mol: QmInput = { el: m.atoms.map((a) => a.el), charge: totalCharge(m), unpaired: unpaired(m), x: coordinates(m) };
  const opt = async () => await task({ kind: "opt", mol, tight: job === "free" }, signal, (k) => tell?.(`step ${k}`)) as QmShape | string;
  let r = await opt();
  if (typeof r === "string") return r;
  if (!r.done) return "The shape was still moving after 500 steps.";
  let heat: Thermo | null = null;
  // a shape that is not a true minimum gets a push, twice at the most
  for (let turn = 0; job === "free" && turn < 3; turn++) {
    mol.x = r.x;
    const N = 3 * n, parts = Math.min(N, qmSideBySide() * (N > 60 ? 3 : 1)), cut = Array.from({ length: parts + 1 }, (_, i) => Math.round((i * N) / parts)), H = new Float64Array(N * N), at = new Array<number>(parts).fill(0);
    const rows = await Promise.all(at.map(async (_, i) => { const a = await task({ kind: "rows", mol, from: cut[i], to: cut[i + 1] }, signal, (k) => { at[i] = k; tell?.(`vibrations ${Math.round((100 * at.reduce((s, v) => s + v, 0)) / N)} %`); }); at[i] = cut[i + 1] - cut[i]; return a as Float64Array | string; }));
    for (let i = 0; i < parts; i++) { const a = rows[i]; if (typeof a === "string") return a; H.set(a, cut[i] * N); }
    const t = await task({ kind: "thermo", el: mol.el, x: r.x, H }, signal) as Thermo | string;
    if (typeof t === "string") return t;
    heat = t;
    if (!t.down || turn === 2) break;
    mol.x = r.x.map((v, i) => v + t.down![i]);
    const again = await opt();
    if (typeof again === "string") return again;
    if (!again.done || again.energy > r.energy + 0.01) break;
    r = again;
  }
  return { energy: r.energy, free: heat ? r.energy + heat.free : undefined, gap: r.gap, dipole: mol.charge ? undefined : r.dipole, imaginary: heat?.imaginary, x: r.x };
}
