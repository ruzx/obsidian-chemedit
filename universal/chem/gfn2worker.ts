// The worker that runs GFN2-xTB beside the window, so that nothing freezes. Built into main.js as text by src/plugin/worker-plugin.mjs.
import { qmHessianRows, QmInput, qmOptimize, QmShape, Thermo, thermo } from "./gfn2job";

export type QmTask =
  | { kind: "opt"; mol: QmInput; tight: boolean }
  | { kind: "rows"; mol: QmInput; from: number; to: number }
  | { kind: "thermo"; el: string[]; x: Float64Array; H: Float64Array };
export type QmAnswer = QmShape | Float64Array | Thermo | string;
export type QmNews = { done: QmAnswer } | { tell: number };

const scope = self as unknown as { onmessage: ((e: { data: QmTask }) => void) | null; postMessage(m: QmNews): void };
scope.onmessage = ({ data: t }) => {
  let said = 0;
  const tell = (k: number) => { const now = Date.now(); if (now - said > 150) { said = now; scope.postMessage({ tell: k }); } };
  try {
    scope.postMessage({ done: t.kind === "opt" ? qmOptimize(t.mol, { tight: t.tight, tell }) : t.kind === "rows" ? qmHessianRows(t.mol, t.from, t.to, tell) : thermo(t.el, t.x, t.H) });
  } catch (e) { scope.postMessage({ done: `The calculation failed: ${e instanceof Error ? e.message : String(e)}` }); }
};
