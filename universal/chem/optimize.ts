// Reaction optimisation on a plain table of experiments — no plate needed.
//
// What it does, and what it refuses to pretend:
//  * suggest(): the next experiments to run, by expected improvement; several objectives at once
//    (yield, cost, waste) by random-weight Chebyshev scalarisation (ParEGO), so you get the whole
//    trade-off instead of one weighted answer.
//  * importance(): how much worse the model predicts without each factor. Honest, because it is
//    measured by leave-one-out error, not read off a length scale.
//  * replay(): would picking at random have done as well? Re-runs the suggestion rule over the
//    experiments you already have and compares it with random orders of the same experiments.
//  * advice(): when the space is small enough to just screen it, and when to stop.

import { expectedImprovement, fitGP, looPredictions, rmse, rng } from "./gp";
import { str } from "./util";

export type LevelDef = string | number | { name: string; cost?: number; note?: string };
export interface OFactor { name: string; unit?: string; levels: LevelDef[] }
export interface OObjective {
  name: string; goal?: "max" | "min"; unit?: string; weight?: number;
  /** "cost": not measured, added up from the `cost:` of the chosen levels. Known exactly, so it is never modelled. */
  from?: "cost";
}
export interface ORun { f: Record<string, string>; y?: Record<string, unknown>; note?: string; skip?: boolean; batch?: number }
export interface OptData {
  type?: string; title?: string;
  factors?: OFactor[];
  objectives?: OObjective[];
  runs?: ORun[];
  /** how many experiments to suggest at a time */
  suggest?: number;
  /** combinations that cannot be run: "Ligand=none & Base=Et3N", "Temperature!=120" */
  exclude?: string[];
  /** prefer cheap experiments when two are equally promising (needs cost on the levels) */
  cost_aware?: boolean;
  /** how many experiments you are willing to run in total */
  budget?: number;
  [k: string]: unknown;
}

export const levelOf = (l: LevelDef): { name: string; cost?: number; note?: string } =>
  (typeof l === "object" && l ? { ...l, name: str(l.name) } : { name: str(l) });
export const levelNames = (f: OFactor): string[] => (f.levels ?? []).map((l) => levelOf(l).name);

export const numOf = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const x = typeof v === "number" ? v : parseFloat(str(v).replace(",", "."));
  return isFinite(x) ? x : null;
};
/** a factor is numeric when every level reads as a number (40, 60, "80 °C") */
export const isNumeric = (f: OFactor): boolean => {
  const ls = levelNames(f);
  return ls.length > 1 && ls.every((s) => /^\s*-?\d+(?:[.,]\d+)?/.test(s));
};
const leadNum = (s: string): number | null => { const m = /^\s*(-?\d+(?:[.,]\d+)?)/.exec(s); return m ? parseFloat(m[1].replace(",", ".")) : null; };

export const objectives = (d: OptData): OObjective[] =>
  (d.objectives?.length ? d.objectives : [{ name: "yield", goal: "max" as const, unit: "%" }])
    .map((o) => ({ ...o, name: str(o.name), goal: o.goal === "min" ? ("min" as const) : ("max" as const), from: o.from === "cost" ? ("cost" as const) : undefined }));

export const keyOf = (f: Record<string, string>, factors: OFactor[]) => factors.map((x) => f[x.name] ?? "").join("\u0001");

/** Every combination of levels. Capped, so a huge space cannot freeze the note. */
export function space(factors: OFactor[], cap = 20000): { combos: Array<Record<string, string>>; total: number; capped: boolean } {
  const fs = (factors ?? []).filter((f) => levelNames(f).length);
  let total = 1;
  for (const f of fs) total *= levelNames(f).length;
  let combos: Array<Record<string, string>> = [{}];
  for (const f of fs) {
    const next: Array<Record<string, string>> = [];
    for (const c of combos) for (const l of levelNames(f)) {
      if (next.length >= cap) break;
      next.push({ ...c, [f.name]: l });
    }
    combos = next;
  }
  return { combos, total, capped: total > cap };
}

/** "Ligand=none & Base=Et3N" excludes the combinations where both hold. `!=` also works. */
export function excluded(c: Record<string, string>, rules: string[] | undefined): string | null {
  for (const r of rules ?? []) {
    const parts = str(r).split(/&|\band\b/i).map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    let all = true;
    for (const p of parts) {
      const m = /^(.+?)\s*(!=|=)\s*(.*)$/.exec(p);
      if (!m) { all = false; break; }
      const [, k, op, v] = m;
      const have = str(c[k.trim()]).trim();
      const want = v.trim();
      const eq = have.toLowerCase() === want.toLowerCase();
      if (op === "=" ? !eq : eq) { all = false; break; }
    }
    if (all) return str(r);
  }
  return null;
}

export const costOf = (c: Record<string, string>, factors: OFactor[]): number | null => {
  let sum = 0, any = false;
  for (const f of factors ?? []) {
    const l = (f.levels ?? []).map(levelOf).find((x) => x.name === c[f.name]);
    if (l?.cost !== undefined && l.cost !== null) { sum += Number(l.cost) || 0; any = true; }
  }
  return any ? sum : null;
};

function encode(c: Record<string, string>, factors: OFactor[]): number[] {
  return factors.map((f) => {
    const names = levelNames(f);
    if (!isNumeric(f)) return names.indexOf(str(c[f.name]));
    const vals = names.map((s) => leadNum(s) ?? 0);
    const lo = Math.min(...vals), hi = Math.max(...vals);
    const v = leadNum(str(c[f.name])) ?? lo;
    return hi > lo ? (v - lo) / (hi - lo) : 0;
  });
}

export interface Measured { f: Record<string, string>; y: Record<string, number>; index: number }
/** Runs with a value for at least the first objective. */
export function measured(d: OptData): Measured[] {
  const objs = objectives(d);
  const out: Measured[] = [];
  (d.runs ?? []).forEach((r, index) => {
    if (r.skip) return;
    const y: Record<string, number> = {};
    for (const o of objs) { const v = numOf(r.y?.[o.name]); if (v !== null) y[o.name] = v; }
    if (y[objs[0].name] !== undefined) out.push({ f: r.f ?? {}, y, index });
  });
  return out;
}

const standardise = (v: number[]) => {
  const mu = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mu) ** 2, 0) / v.length) || 1;
  return { mu, sd, z: v.map((x) => (x - mu) / sd) };
};

/** A balanced spread over untested combinations, for the first few experiments. */
export function spread(pool: Array<Record<string, string>>, n: number, factors: OFactor[], already: Array<Record<string, string>>): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  const seen = new Map<string, number>();
  const bump = (c: Record<string, string>, by = 1) => { for (const f of factors) seen.set(f.name + "=" + c[f.name], (seen.get(f.name + "=" + c[f.name]) ?? 0) + by); };
  already.forEach((c) => bump(c));
  const rest = pool.slice();
  while (out.length < n && rest.length) {
    let bi = 0, bs = Infinity;
    rest.forEach((c, i) => {
      let s = 0;
      for (const f of factors) s += seen.get(f.name + "=" + c[f.name]) ?? 0;
      if (s < bs) { bs = s; bi = i; }
    });
    const pick = rest.splice(bi, 1)[0];
    out.push(pick); bump(pick);
  }
  return out;
}

export interface Pick {
  f: Record<string, string>;
  /** predicted value of each objective, in the objective's own unit */
  pred: Record<string, { mean: number; sd: number }>;
  /** expected improvement, in the first objective's unit (or of the scalarised value) */
  ei: number;
  cost?: number | null;
  why: string;
}
export interface SuggestOut {
  picks: Pick[];
  ranked: Pick[];
  mode: "explore" | "bo" | "pareto";
  /** standard deviation of the model's leave-one-out error, in the first objective's unit */
  looError?: number | null;
  notes: string[];
  poolSize: number;
}

/** The next `n` experiments to run. */
export function suggest(d: OptData, n = Math.max(1, numOf(d.suggest) ?? 4)): SuggestOut {
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  const objs = objectives(d);
  const notes: string[] = [];
  const sp = space(factors);
  if (sp.capped) notes.push(`The space has ${sp.total.toLocaleString()} combinations; only the first ${sp.combos.length.toLocaleString()} are looked at.`);
  const pool0 = sp.combos.filter((c) => !excluded(c, d.exclude));
  const done = measured(d);
  const tested = new Set((d.runs ?? []).filter((r) => !r.skip).map((r) => keyOf(r.f ?? {}, factors)));
  const pool = pool0.filter((c) => !tested.has(keyOf(c, factors)));
  if (!factors.length || !pool.length) {
    return { picks: [], ranked: [], mode: "explore", poolSize: pool.length, notes: [...notes, factors.length ? "Every allowed combination has been run." : "Add the factors you want to vary."] };
  }

  if (done.length < 3) {
    const picks = spread(pool, n, factors, (d.runs ?? []).map((r) => r.f ?? {})).map((f) => ({ f, pred: {}, ei: NaN, cost: costOf(f, factors), why: "spread over the levels, to learn the most from the first runs" }));
    notes.push("Fewer than three results: these are spread over the levels, not chosen by the model.");
    return { picks, ranked: picks, mode: "explore", notes, poolSize: pool.length };
  }

  const isNum = factors.map(isNumeric);
  const X = done.map((m) => encode(m.f, factors));

  /**
   * One channel per objective, all on the same standardised "bigger is better" scale:
   * a measured objective through its own Gaussian process, a cost-type objective exactly.
   */
  interface Channel {
    o: OObjective;
    /** prediction for a candidate, standardised */
    z: (c: Record<string, string>) => { mean: number; sd: number };
    /** the value of a finished run, standardised; null when that run has no value for it */
    zRun: (m: Measured) => number | null;
    /** back to the objective's own unit */
    back: (zv: number) => number;
    sd: number;
  }
  const channels: Channel[] = [];
  for (const o of objs) {
    const sign = o.goal === "min" ? -1 : 1;
    if (o.from === "cost") {
      const costs = pool0.map((c) => costOf(c, factors)).filter((v): v is number => v !== null);
      if (!costs.length) { notes.push(`“${o.name}” is added up from the levels, but no level has a \`cost:\`.`); continue; }
      const { mu, sd } = standardise(costs.map((v) => sign * v));
      channels.push({
        o, sd,
        z: (c) => { const v = costOf(c, factors); return { mean: v === null ? 0 : (sign * v - mu) / sd, sd: 0 }; },
        zRun: (m) => { const v = m.y[o.name] ?? costOf(m.f, factors); return v === null || v === undefined ? null : (sign * v - mu) / sd; },
        back: (zv) => sign * (zv * sd + mu),
      });
      continue;
    }
    const rowsWith = done.map((m, i) => ({ i, v: m.y[o.name] })).filter((r) => r.v !== undefined);
    if (rowsWith.length < 3) { if (objs.length > 1) notes.push(`“${o.name}” has fewer than three values, so it is not modelled yet.`); continue; }
    const { mu, sd, z } = standardise(rowsWith.map((r) => sign * r.v));
    const fit = fitGP(rowsWith.map((r) => X[r.i]), z, isNum);
    if (!fit) continue;
    channels.push({
      o, sd,
      z: (c) => fit.predict(encode(c, factors)),
      zRun: (m) => { const v = m.y[o.name]; return v === undefined ? null : (sign * v - mu) / sd; },
      back: (zv) => sign * (zv * sd + mu),
    });
  }
  const main = objs[0];
  if (!channels.length || !channels.some((c) => c.o.name === main.name)) {
    return { picks: [], ranked: [], mode: "explore", poolSize: pool.length, notes: [...notes, `Not enough results for “${main.name}” to fit the model (three are needed).`] };
  }

  const predAll = (c: Record<string, string>) => {
    const pred: Record<string, { mean: number; sd: number }> = {};
    for (const ch of channels) { const p = ch.z(c); pred[ch.o.name] = { mean: ch.back(p.mean), sd: p.sd * ch.sd }; }
    return pred;
  };

  // honest error bar: leave-one-out on the first objective, in its own unit
  const mainCh = channels.find((c) => c.o.name === main.name)!;
  let looError: number | null = null;
  if (main.from !== "cost") {
    const rows = done.map((m, i) => ({ i, v: m.y[main.name] })).filter((r) => r.v !== undefined);
    const mz = standardise(rows.map((r) => (main.goal === "min" ? -1 : 1) * r.v));
    const loo = looPredictions(rows.map((r) => X[r.i]), mz.z, isNum);
    looError = loo ? rmse(loo, mz.z) * mz.sd : null;
  }

  const useMulti = channels.length > 1;
  const rand = rng(1234 + done.length);
  const alpha = d.cost_aware ? 1 : 0;

  /** random weights over the channels (ParEGO: a different corner of the trade-off each time) */
  const weightsDraw = () => {
    const w = channels.map(() => rand() + 1e-6);
    const s2 = w.reduce((a, b) => a + b, 0);
    return w.map((x) => x / s2);
  };
  /** augmented Chebyshev: mostly the worst objective, plus a little of the sum */
  const mix = (vals: number[], w: number[]) => {
    const wz = vals.map((v, i) => w[i] * v);
    const worst = Math.min(...wz);
    return { value: worst + 0.05 * wz.reduce((a, b) => a + b, 0), worstAt: wz.indexOf(worst) };
  };

  const runValue = (m: Measured, w: number[]): number | null => {
    const vals = channels.map((ch) => ch.zRun(m));
    if (vals.some((v) => v === null)) return useMulti ? null : null;
    return mix(vals as number[], w).value;
  };

  const scoreWith = (w: number[], bestZ: number) => (c: Record<string, string>): Pick => {
    const ps = channels.map((ch) => ch.z(c));
    let mean: number, varr: number;
    if (!useMulti) { mean = ps[0].mean; varr = ps[0].sd ** 2; }
    else {
      const m2 = mix(ps.map((p) => p.mean), w);
      mean = m2.value;
      varr = (w[m2.worstAt] * ps[m2.worstAt].sd) ** 2 + 0.0025 * ps.reduce((s2, p, i) => s2 + (w[i] * p.sd) ** 2, 0);
    }
    let ei = expectedImprovement(mean, Math.sqrt(Math.max(varr, 1e-12)), bestZ);
    const cost = costOf(c, factors);
    if (alpha && cost && cost > 0) ei /= cost ** alpha;
    return { f: c, pred: predAll(c), ei, cost, why: "" };
  };

  const bestOf = (w: number[]) => {
    const vs = done.map((m) => runValue(m, w)).filter((v): v is number => v !== null);
    return vs.length ? Math.max(...vs) : 0;
  };

  const w0 = channels.map(() => 1 / channels.length);
  const ranked = pool.map(scoreWith(w0, bestOf(w0))).sort((a, b) => b.ei - a.ei);

  const picks: Pick[] = [];
  let rest = pool.slice();
  for (let i = 0; i < n && rest.length; i++) {
    const w = useMulti ? weightsDraw() : [1];
    const sc = rest.map(scoreWith(w, bestOf(w))).sort((a, b) => b.ei - a.ei);
    const top = sc[0];
    const p = top.pred[main.name];
    top.why = useMulti
      ? `best compromise at ${channels.map((ch, j) => `${ch.o.name} ${(w[j] * 100).toFixed(0)}%`).join(" / ")}`
      : p && looError !== null && p.sd > looError * 1.2 ? "promising, and still uncertain" : "the model's best guess";
    picks.push(top);
    rest = rest.filter((c) => keyOf(c, factors) !== keyOf(top.f, factors));
  }
  if (useMulti) notes.push("Several objectives: each suggestion is the best compromise for one weighting, so the batch covers the trade-off instead of one corner of it.");
  if (d.cost_aware && picks.some((pk) => pk.cost === null)) notes.push("“Prefer cheap experiments” is on, but some levels have no `cost:`.");
  void mainCh;
  return { picks, ranked, mode: useMulti ? "pareto" : "bo", looError, notes, poolSize: pool.length };
}

// ------------------------------------------------------------------ what mattered

export interface FactorImportance { factor: string; share: number; worseBy: number; levels: Array<{ name: string; mean: number | null; n: number; best: number | null }> }

/** How much worse the model gets without each factor (leave-one-out error), plus the level means. */
export function importance(d: OptData): { list: FactorImportance[]; baseError: number | null; ok: boolean } {
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  const objs = objectives(d);
  const main = objs[0];
  const done = measured(d).filter((m) => m.y[main.name] !== undefined);
  const levelStats = (f: OFactor) => levelNames(f).map((name) => {
    const ys = done.filter((m) => m.f[f.name] === name).map((m) => m.y[main.name]);
    return { name, n: ys.length, mean: ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null, best: ys.length ? (main.goal === "min" ? Math.min(...ys) : Math.max(...ys)) : null };
  });
  if (done.length < 6 || factors.length < 2) return { list: factors.map((f) => ({ factor: f.name, share: 0, worseBy: 0, levels: levelStats(f) })), baseError: null, ok: false };
  const isNum = factors.map(isNumeric);
  const sign = main.goal === "min" ? -1 : 1;
  const { sd, z } = standardise(done.map((m) => sign * m.y[main.name]));
  const X = done.map((m) => encode(m.f, factors));
  const base = looPredictions(X, z, isNum);
  if (!base) return { list: factors.map((f) => ({ factor: f.name, share: 0, worseBy: 0, levels: levelStats(f) })), baseError: null, ok: false };
  const baseErr = rmse(base, z);
  const drops = factors.map((f, i) => {
    const Xi = X.map((row) => row.filter((_, j) => j !== i));
    const numI = isNum.filter((_, j) => j !== i);
    const p = Xi[0].length ? looPredictions(Xi, z, numI) : null;
    const err = p ? rmse(p, z) : baseErr * 2;
    return Math.max(0, err - baseErr);
  });
  const sum = drops.reduce((a, b) => a + b, 0);
  return {
    baseError: baseErr * sd,
    ok: true,
    list: factors.map((f, i) => ({ factor: f.name, share: sum > 0 ? drops[i] / sum : 1 / factors.length, worseBy: drops[i] * sd, levels: levelStats(f) })),
  };
}

// ------------------------------------------------------------------ would random have done as well?

export interface Replay { n: number; start: number; bo: number[]; random: number[]; randomSd: number[]; verdict: string; ahead: number }

/**
 * Re-run the suggestion rule over the experiments already measured: from the first `start`
 * results, let the model rank the rest, reveal its top choice, and repeat. Compare with the
 * average of random orders of the same experiments. This is a check on your own data, not a claim.
 */
export function replay(d: OptData, start = 4, draws = 200): Replay | null {
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  const objs = objectives(d);
  const main = objs[0];
  const sign = main.goal === "min" ? -1 : 1;
  const done = measured(d).filter((m) => m.y[main.name] !== undefined);
  if (done.length < start + 3 || factors.length < 1) return null;
  const isNum = factors.map(isNumeric);
  const val = done.map((m) => sign * m.y[main.name]);
  const X = done.map((m) => encode(m.f, factors));

  // model-led order
  const seen = new Set<number>();
  for (let i = 0; i < start; i++) seen.add(i);
  const order: number[] = [...seen];
  while (seen.size < done.length) {
    const idx = [...seen];
    const { mu, sd, z } = standardise(idx.map((i) => val[i]));
    const fit = fitGP(idx.map((i) => X[i]), z, isNum);
    const left = done.map((_, i) => i).filter((i) => !seen.has(i));
    let pick = left[0];
    if (fit) {
      const bestZ = Math.max(...z);
      let bestEi = -Infinity;
      for (const i of left) {
        const p = fit.predict(X[i]);
        const e = expectedImprovement(p.mean, p.sd, bestZ);
        if (e > bestEi) { bestEi = e; pick = i; }
      }
      void mu; void sd;
    }
    seen.add(pick); order.push(pick);
  }
  const curve = (ord: number[]) => { const out: number[] = []; let b = -Infinity; for (const i of ord) { b = Math.max(b, val[i]); out.push(sign * b); } return out; };
  const bo = curve(order);

  // random orders
  const r = rng(99);
  const sums = new Array<number>(done.length).fill(0), sqs = new Array<number>(done.length).fill(0);
  for (let t = 0; t < draws; t++) {
    const ord = done.map((_, i) => i);
    for (let i = ord.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [ord[i], ord[j]] = [ord[j], ord[i]]; }
    const c = curve(ord);
    for (let i = 0; i < c.length; i++) { sums[i] += c[i]; sqs[i] += c[i] * c[i]; }
  }
  const random = sums.map((s) => s / draws);
  const randomSd = sqs.map((q, i) => Math.sqrt(Math.max(0, q / draws - random[i] ** 2)));
  const at = Math.min(done.length - 1, start + Math.ceil((done.length - start) / 2));
  const ahead = sign * (bo[at] - random[at]);
  const unit = main.unit ? ` ${main.unit}` : "";
  const verdict = Math.abs(ahead) < 0.5
    ? `On your ${done.length} results, the model and a random order reach about the same best value. A full screen would have been just as good.`
    : ahead > 0
      ? `After ${at + 1} experiments the model-led order reached ${bo[at].toFixed(1)}${unit}, a random order ${random[at].toFixed(1)}${unit} on average — ${ahead.toFixed(1)}${unit} ahead.`
      : `On your data the model-led order was ${Math.abs(ahead).toFixed(1)}${unit} behind a random order after ${at + 1} experiments. Treat the suggestions as a guide only.`;
  return { n: done.length, start, bo, random, randomSd, verdict, ahead };
}

// ------------------------------------------------------------------ Pareto front

export interface ParetoPoint { index: number; f: Record<string, string>; y: Record<string, number>; front: boolean }
/** Points no other point beats on every objective. */
export function pareto(d: OptData): ParetoPoint[] {
  const objs = objectives(d).filter((o, i) => i < 4);
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  // a cost-type objective is not measured: add it up from the levels
  const pts = measured(d).map((m) => {
    const y = { ...m.y };
    for (const o of objs) if (o.from === "cost" && y[o.name] === undefined) { const v = costOf(m.f, factors); if (v !== null) y[o.name] = v; }
    return { ...m, y };
  }).filter((m) => objs.every((o) => m.y[o.name] !== undefined));
  const better = (a: Measured, b: Measured) => objs.every((o) => (o.goal === "min" ? a.y[o.name] <= b.y[o.name] : a.y[o.name] >= b.y[o.name]))
    && objs.some((o) => (o.goal === "min" ? a.y[o.name] < b.y[o.name] : a.y[o.name] > b.y[o.name]));
  return pts.map((m) => ({ index: m.index, f: m.f, y: m.y, front: !pts.some((o) => better(o, m)) }));
}

// ------------------------------------------------------------------ advice

export interface Advice { k: "warn" | "info" | "ok" | "stop"; t: string }

/** Plain advice, including the case where this tool is the wrong tool. */
export function advice(d: OptData, s?: SuggestOut): Advice[] {
  const out: Advice[] = [];
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  const objs = objectives(d);
  const main = objs[0];
  const unit = main.unit ? ` ${main.unit}` : "";
  const sp = space(factors);
  const done = measured(d);
  const budget = numOf(d.budget);
  const allowed = sp.combos.filter((c) => !excluded(c, d.exclude)).length;

  if (!factors.length) { out.push({ k: "info", t: "Add the factors you want to vary (ligand, base, temperature…) and the results you already have." }); return out; }
  if (allowed && budget && allowed <= budget) out.push({ k: "warn", t: `Only ${allowed} allowed combinations and a budget of ${budget}: just run them all. Optimisation helps when you cannot afford the whole space.` });
  else if (allowed && allowed <= 12) out.push({ k: "warn", t: `Only ${allowed} allowed combinations. Screening all of them is simpler and surer than optimising.` });

  const reps = new Map<string, number>();
  for (const m of done) reps.set(keyOf(m.f, factors), (reps.get(keyOf(m.f, factors)) ?? 0) + 1);
  const repeated = [...reps.values()].filter((v) => v > 1).length;
  if (done.length >= 5 && !repeated) out.push({ k: "info", t: "No condition has been run twice. One repeat of your best condition tells the model how noisy your assay is, which makes every later suggestion better calibrated." });

  if (s?.looError !== null && s?.looError !== undefined && done.length >= 6) {
    const spread = Math.max(...done.map((m) => m.y[main.name] ?? 0)) - Math.min(...done.map((m) => m.y[main.name] ?? 0));
    out.push({
      k: s.looError < spread / 4 ? "ok" : "warn",
      t: `The model predicts an unseen experiment to about ±${s.looError.toFixed(1)}${unit} (leave-one-out), against a spread of ${spread.toFixed(1)}${unit} in your results.`,
    });
  }

  // stopping: no improvement lately, and little expected improvement left
  const ys = done.map((m) => m.y[main.name]).filter((v): v is number => v !== undefined);
  if (ys.length >= 6) {
    let sinceBest = 0;
    let best = main.goal === "min" ? Infinity : -Infinity;
    for (const v of ys) { const better = main.goal === "min" ? v < best - 1e-9 : v > best + 1e-9; if (better) { best = v; sinceBest = 0; } else sinceBest++; }
    const topEi = s?.picks[0]?.ei;
    if (sinceBest >= 4 && topEi !== undefined && isFinite(topEi) && topEi < 0.05) out.push({ k: "stop", t: `No better result in the last ${sinceBest} experiments, and the best remaining suggestion is not expected to improve on ${best.toFixed(1)}${unit}. This is a good place to stop.` });
    else if (sinceBest >= 4) out.push({ k: "info", t: `No better result in the last ${sinceBest} experiments. Set a budget, or decide now how many more you will run.` });
  }
  if (objs.length === 1) out.push({ k: "info", t: "Only one objective. If cost, waste or purity also matter, add them — the suggestions then cover the trade-off instead of chasing yield alone." });
  if (sp.capped) out.push({ k: "warn", t: `The space has ${sp.total.toLocaleString()} combinations. A Gaussian process works best up to about 10–20 factors; beyond that, narrow it down first.` });
  return out;
}

// ------------------------------------------------------------------ export

export function optCsv(d: OptData): string {
  const factors = (d.factors ?? []).filter((f) => levelNames(f).length);
  const objs = objectives(d);
  const oneHot = factors.flatMap((f) => levelNames(f).map((l) => `${f.name}=${l}`));
  const head = ["run", ...factors.map((f) => f.name), ...oneHot, ...objs.map((o) => o.name)];
  const q = (s: unknown) => `"${str(s).replace(/"/g, '""')}"`;
  const rows = (d.runs ?? []).filter((r) => !r.skip).map((r, i) => [
    i + 1,
    ...factors.map((f) => r.f?.[f.name] ?? ""),
    ...factors.flatMap((f) => levelNames(f).map((l) => (r.f?.[f.name] === l ? 1 : 0))),
    ...objs.map((o) => numOf(r.y?.[o.name]) ?? ""),
  ]);
  return [head.map(q).join(","), ...rows.map((r) => r.map((v, i) => (i <= factors.length ? q(v) : v)).join(","))].join("\n");
}

export const BLANK_OPT: OptData = {
  type: "optimize",
  title: "",
  objectives: [{ name: "yield", goal: "max", unit: "%" }],
  factors: [
    { name: "Ligand", levels: ["none", "dppf", "XPhos"] },
    { name: "Base", levels: ["K2CO3", "Cs2CO3"] },
    { name: "Temperature", unit: "°C", levels: [60, 80, 100] },
  ],
  runs: [],
  suggest: 4,
};

export const OPT_EXAMPLE: OptData = {
  type: "optimize",
  title: "Amide coupling: yield against reagent cost",
  objectives: [{ name: "yield", goal: "max", unit: "%" }, { name: "cost", goal: "min", unit: "€/mmol" }],
  cost_aware: true,
  budget: 24,
  factors: [
    { name: "Coupling agent", levels: [{ name: "HATU", cost: 4.1 }, { name: "T3P", cost: 1.2 }, { name: "EDC/HOBt", cost: 0.8 }, { name: "COMU", cost: 5.6 }] },
    { name: "Base", levels: [{ name: "DIPEA", cost: 0.1 }, { name: "NMM", cost: 0.1 }, { name: "none" }] },
    { name: "Temperature", unit: "°C", levels: [0, 25, 40] },
  ],
  exclude: ["Coupling agent=EDC/HOBt & Base=none"],
  runs: [
    { f: { "Coupling agent": "HATU", Base: "DIPEA", Temperature: "25" }, y: { yield: 78, cost: 4.2 } },
    { f: { "Coupling agent": "T3P", Base: "DIPEA", Temperature: "25" }, y: { yield: 71, cost: 1.3 } },
    { f: { "Coupling agent": "EDC/HOBt", Base: "NMM", Temperature: "25" }, y: { yield: 52, cost: 0.9 } },
    { f: { "Coupling agent": "HATU", Base: "NMM", Temperature: "40" }, y: { yield: 81, cost: 4.2 } },
    { f: { "Coupling agent": "T3P", Base: "NMM", Temperature: "40" }, y: { yield: 83, cost: 1.3 } },
    { f: { "Coupling agent": "COMU", Base: "DIPEA", Temperature: "0" }, y: { yield: 44, cost: 5.7 } },
  ],
  suggest: 4,
};
