// From PhysLab (same author, MIT licence).
// Quantities with units and uncertainty, and the evaluator behind ```physcalc blocks.
// Uncertainty is propagated to first order, assuming independent inputs; every
// quantity carries its partial derivatives with respect to the uncertain inputs,
// so a value used twice (L/L) correctly cancels.

import { Dim, Unit, dimName, fromSI, isDimensionless, lookupUnit, parseUnit, sameDim, toSI } from "./units";

export interface Quantity { v: number; dim: Dim; grad: Map<number, number>; disp?: string }

interface Ctx { uncs: number[]; consts: Map<string, Quantity> }

const ZERO: Dim = [0, 0, 0, 0, 0, 0, 0];

/** CODATA 2018 values; `u` is the standard uncertainty where it is not exact. */
const CONSTANTS: Record<string, { v: number; unit: string; u?: number }> = {
  c: { v: 299792458, unit: "m/s" },
  h: { v: 6.62607015e-34, unit: "J*s" },
  hbar: { v: 6.62607015e-34 / (2 * Math.PI), unit: "J*s" },
  kB: { v: 1.380649e-23, unit: "J/K" },
  NA: { v: 6.02214076e23, unit: "1/mol" },
  qe: { v: 1.602176634e-19, unit: "C" },
  me: { v: 9.1093837015e-31, unit: "kg", u: 2.8e-40 },
  g0: { v: 9.80665, unit: "m/s^2" },
  eps0: { v: 8.8541878128e-12, unit: "F/m", u: 1.3e-21 },
  mu0: { v: 1.25663706212e-6, unit: "N/A^2", u: 1.9e-16 },
  R: { v: 8.314462618, unit: "J/(mol*K)" },
  sigma: { v: 5.670374419e-8, unit: "W/(m^2*K^4)" },
};

export const CONSTANT_NAMES = Object.keys(CONSTANTS);

const FUNCS: Record<string, (x: number) => number> = {
  sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log10: Math.log10, abs: Math.abs,
};

/** Central-difference derivative of f at x. */
function deriv(f: (x: number) => number, x: number): number {
  const h = x === 0 ? 1e-9 : Math.abs(x) * 1e-6;
  return (f(x + h) - f(x - h)) / (2 * h);
}

function combine(v: number, dim: Dim, parts: Array<[Quantity, number]>, disp?: string): Quantity {
  const grad = new Map<number, number>();
  for (const [q, p] of parts) for (const [id, g] of q.grad) grad.set(id, (grad.get(id) ?? 0) + p * g);
  return { v, dim, grad, disp };
}

const addDim = (a: Dim, b: Dim, k: number): Dim => a.map((x, i) => x + k * b[i]);

function sameKind(a: Quantity, b: Quantity, op: string): void {
  if (!sameDim(a.dim, b.dim)) throw new Error(`Cannot ${op} ${dimName(a.dim) || "a number"} and ${dimName(b.dim) || "a number"}`);
}

function needNumber(q: Quantity, what: string): void {
  if (!isDimensionless(q.dim)) throw new Error(`${what} needs a dimensionless argument, got ${dimName(q.dim)}`);
}

function uncertainty(q: Quantity, uncs: number[]): number {
  let s = 0;
  for (const [id, g] of q.grad) s += (g * uncs[id]) ** 2;
  return Math.sqrt(s);
}

type Tok = { k: "num" | "id" | "pm" | "op"; s: string; val?: number; unc?: number };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+\.?\d*|\.\d+)(?:[eE]([+-]?\d+))?(?:\((\d+)\))?|(\+\/-|\+-|±)|([\p{L}_°µ][\p{L}\p{N}_°]*)|(.))/gyu;
  let m: RegExpExecArray | null;
  const text = src.replace(/−/g, "-").replace(/[·×⋅]/g, "*").trim();
  while (re.lastIndex < text.length && (m = re.exec(text)) !== null) {
    if (m[1] !== undefined) {
      const exp = m[2] ? Number(m[2]) : 0;
      const tok: Tok = { k: "num", s: m[0].trim(), val: Number(m[1]) * 10 ** exp };
      if (m[3] !== undefined) tok.unc = Number(m[3]) * 10 ** (exp - (m[1].split(".")[1]?.length ?? 0));
      out.push(tok);
    } else if (m[4] !== undefined) out.push({ k: "pm", s: "±" });
    else if (m[5] !== undefined) out.push({ k: "id", s: m[5] });
    else out.push({ k: "op", s: m[6] });
  }
  return out;
}

class Parser {
  private i = 0;
  constructor(private toks: Tok[], private env: Map<string, Quantity>, private ctx: Ctx) {}

  run(): Quantity {
    const q = this.sum();
    if (this.i < this.toks.length) throw new Error(`Unexpected "${this.toks[this.i].s}"`);
    return q;
  }
  private peek(): Tok | undefined { return this.toks[this.i]; }
  private isOp(s: string): boolean { const t = this.peek(); return !!t && t.k === "op" && t.s === s; }

  private sum(): Quantity {
    let a = this.product();
    while (this.isOp("+") || this.isOp("-")) {
      const sub = this.toks[this.i++].s === "-";
      const b = this.product();
      sameKind(a, b, sub ? "subtract" : "add");
      a = combine(a.v + (sub ? -b.v : b.v), a.dim, [[a, 1], [b, sub ? -1 : 1]], a.disp && a.disp === b.disp ? a.disp : undefined);
    }
    return a;
  }
  private product(): Quantity {
    let a = this.unary();
    while (this.isOp("*") || this.isOp("/")) {
      const div = this.toks[this.i++].s === "/";
      const b = this.unary();
      a = div
        ? combine(a.v / b.v, addDim(a.dim, b.dim, -1), [[a, 1 / b.v], [b, -a.v / (b.v * b.v)]])
        : combine(a.v * b.v, addDim(a.dim, b.dim, 1), [[a, b.v], [b, a.v]]);
    }
    return a;
  }
  private unary(): Quantity {
    if (this.isOp("-")) { this.i++; const a = this.unary(); return combine(-a.v, a.dim, [[a, -1]], a.disp); }
    if (this.isOp("+")) { this.i++; return this.unary(); }
    return this.power();
  }
  private power(): Quantity {
    const a = this.primary();
    if (!this.isOp("^")) return a;
    this.i++;
    const b = this.unary();
    needNumber(b, "An exponent");
    const dim = a.dim.map((x) => x * b.v);
    return combine(Math.pow(a.v, b.v), dim, [[a, deriv((x) => Math.pow(x, b.v), a.v)], [b, deriv((x) => Math.pow(a.v, x), b.v)]]);
  }

  private primary(): Quantity {
    const t = this.toks[this.i++];
    if (!t) throw new Error("Unexpected end of line");
    if (t.k === "num") return this.literal(t);
    if (t.k === "op" && t.s === "(") {
      const q = this.sum();
      if (!this.isOp(")")) throw new Error("Missing )");
      this.i++;
      return q;
    }
    if (t.k !== "id") throw new Error(`Unexpected "${t.s}"`);
    if (this.isOp("(") && Object.prototype.hasOwnProperty.call(FUNCS, t.s)) {
      this.i++;
      const arg = this.sum();
      if (!this.isOp(")")) throw new Error("Missing )");
      this.i++;
      return this.func(t.s, arg);
    }
    return this.name(t.s);
  }

  private func(name: string, a: Quantity): Quantity {
    const f = FUNCS[name];
    if (name === "sqrt") return combine(f(a.v), a.dim.map((x) => x / 2), [[a, deriv(f, a.v)]]);
    if (name === "abs") return combine(f(a.v), a.dim, [[a, a.v < 0 ? -1 : 1]], a.disp);
    needNumber(a, name);
    return combine(f(a.v), ZERO, [[a, deriv(f, a.v)]]);
  }

  private name(n: string): Quantity {
    const own = (o: object) => Object.prototype.hasOwnProperty.call(o, n);
    const v = this.env.get(n);
    if (v) return { v: v.v, dim: v.dim, grad: new Map(v.grad), disp: v.disp };
    if (n === "pi") return { v: Math.PI, dim: ZERO, grad: new Map() };
    if (n === "e") return { v: Math.E, dim: ZERO, grad: new Map() };
    if (!own(CONSTANTS)) throw new Error(`Unknown name "${n}"`);
    const cached = this.ctx.consts.get(n);
    if (cached) return { ...cached, grad: new Map(cached.grad) };
    const c = CONSTANTS[n];
    const grad = new Map<number, number>();
    if (c.u) grad.set(this.ctx.uncs.push(c.u) - 1, 1);
    const q = { v: c.v, dim: parseUnit(c.unit).dim, grad };
    this.ctx.consts.set(n, q);
    return { ...q, grad: new Map(grad) };
  }

  /** A number, optionally with ± uncertainty and a unit that follows it. */
  private literal(t: Tok): Quantity {
    let value = t.val ?? 0;
    let unc = t.unc ?? 0;
    if (this.peek()?.k === "pm") {
      this.i++;
      const u = this.toks[this.i++];
      if (!u || u.k !== "num") throw new Error("Expected a number after ±");
      unc = u.val ?? 0;
    }
    const first = this.peek();
    let unitText = "";
    if (first && first.k === "id" && lookupUnit(first.s)) {
      const start = this.i++;
      this.unitPower();
      for (;;) {
        const op = this.peek();
        const nx = this.toks[this.i + 1];
        if (op && op.k === "op" && (op.s === "*" || op.s === "/") && nx && nx.k === "id" && lookupUnit(nx.s) && !this.env.has(nx.s)) {
          this.i += 2;
          this.unitPower();
        } else break;
      }
      unitText = this.toks.slice(start, this.i).map((x) => x.s).join("");
    }
    let u: Unit = { dim: ZERO, f: 1, off: 0 };
    if (unitText) u = parseUnit(unitText);
    value = toSI(value, u);
    unc *= u.f;
    const grad = new Map<number, number>();
    if (unc > 0) grad.set(this.ctx.uncs.push(unc) - 1, 1);
    return { v: value, dim: u.dim, grad, disp: unitText || undefined };
  }

  /** Consume an optional ^exponent after a unit symbol. */
  private unitPower(): void {
    if (!this.isOp("^")) return;
    const save = this.i;
    this.i++;
    if (this.isOp("-") || this.isOp("+")) this.i++;
    if (this.peek()?.k === "num") this.i++;
    else this.i = save;
  }
}

export interface CalcRow {
  line: number;
  kind: "result" | "error" | "comment";
  name?: string;
  /** Value with uncertainty, already rounded for display. */
  text?: string;
  unit?: string;
  rel?: string;
  error?: string;
  v?: number;
  u?: number;
}

const plain = (v: number): string => (v === 0 ? "0" : String(Number(v.toPrecision(6))));

/** Format v ± u with u rounded to `sig` significant digits (1 or 2). */
export function formatValue(v: number, u: number, sig = 2): string {
  if (!isFinite(v)) return String(v);
  if (!(u > 0) || !isFinite(u)) return plain(v);
  const mag = Math.abs(v);
  const k = mag !== 0 && (mag >= 1e6 || mag < 1e-3) ? Math.floor(Math.log10(mag)) : 0;
  const vs = v / 10 ** k;
  const us = u / 10 ** k;
  let e = Math.floor(Math.log10(us));
  let dec = sig - 1 - e;
  const rnd = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;
  if (rnd(us, dec) >= 10 ** (e + 1)) { e += 1; dec -= 1; }
  const fmt = (x: number) => (dec > 0 ? rnd(x, dec).toFixed(Math.min(dec, 100)) : String(rnd(x, dec)));
  const s = `${fmt(vs)} ± ${fmt(us)}`;
  return k ? `(${s})×10^${k}` : s;
}

export const formatRel = (v: number, u: number): string => (u > 0 && v !== 0 ? `${(Math.abs(u / v) * 100).toPrecision(2)} %` : "");

/** Run a whole ```physcalc block. Each line is evaluated on its own; errors stay on their line. */
export function runCalc(src: string, sig = 2): CalcRow[] {
  const env = new Map<string, Quantity>();
  const ctx: Ctx = { uncs: [], consts: new Map() };
  const rows: CalcRow[] = [];
  src.split("\n").forEach((raw, idx) => {
    const line = idx + 1;
    const hash = raw.indexOf("#");
    const code = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
    if (!code) { if (hash >= 0) rows.push({ line, kind: "comment", text: raw.slice(hash + 1).trim() }); return; }
    try {
      let body = code;
      let target = "";
      const arrow = Math.max(body.lastIndexOf("->"), body.lastIndexOf("→"));
      if (arrow >= 0) { target = body.slice(arrow + (body[arrow] === "→" ? 1 : 2)).trim(); body = body.slice(0, arrow).trim(); }
      const asg = /^([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)\s*(.*)$/u.exec(body);
      const name = asg ? asg[1] : undefined;
      const q = new Parser(tokenize(asg ? asg[2] : body), env, ctx).run();
      const u0 = uncertainty(q, ctx.uncs);
      const u = u0 < Math.abs(q.v) * 1e-12 ? 0 : u0; // rounding left over from a value that cancels (m/m)
      let label = q.disp ?? dimName(q.dim);
      let unit: Unit | undefined = q.disp ? parseUnit(q.disp) : undefined;
      if (target) {
        const tu = parseUnit(target);
        if (!sameDim(tu.dim, q.dim)) throw new Error(`Cannot convert ${dimName(q.dim) || "a number"} to ${target}`);
        unit = tu; label = target;
      }
      const out = unit ? fromSI(q.v, unit) : q.v;
      const outU = unit ? u / unit.f : u;
      if (name) env.set(name, { ...q, disp: unit ? label : undefined });
      rows.push({ line, kind: "result", name, text: formatValue(out, outU, sig), unit: label, rel: formatRel(out, outU), v: out, u: outU });
    } catch (err) {
      rows.push({ line, kind: "error", text: code, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return rows;
}
