// From PhysLab (same author, MIT licence); molar concentration M and Da added for chemistry.
// SI units: dimension vectors, unit-expression parsing and conversion.

/** Exponents of m, kg, s, A, K, mol, cd. */
export type Dim = number[];

export interface Unit { dim: Dim; f: number; off: number }

const d = (m = 0, kg = 0, s = 0, A = 0, K = 0, mol = 0, cd = 0): Dim => [m, kg, s, A, K, mol, cd];
const BASE_NAMES = ["m", "kg", "s", "A", "K", "mol", "cd"];

interface Def { f: number; dim: Dim; prefix?: boolean; off?: number }
const P = true;
const DEFS: Record<string, Def> = {
  m: { f: 1, dim: d(1), prefix: P }, g: { f: 1e-3, dim: d(0, 1), prefix: P }, s: { f: 1, dim: d(0, 0, 1), prefix: P },
  A: { f: 1, dim: d(0, 0, 0, 1), prefix: P }, K: { f: 1, dim: d(0, 0, 0, 0, 1), prefix: P },
  mol: { f: 1, dim: d(0, 0, 0, 0, 0, 1), prefix: P }, cd: { f: 1, dim: d(0, 0, 0, 0, 0, 0, 1), prefix: P },
  N: { f: 1, dim: d(1, 1, -2), prefix: P }, J: { f: 1, dim: d(2, 1, -2), prefix: P }, W: { f: 1, dim: d(2, 1, -3), prefix: P },
  Pa: { f: 1, dim: d(-1, 1, -2), prefix: P }, bar: { f: 1e5, dim: d(-1, 1, -2), prefix: P },
  V: { f: 1, dim: d(2, 1, -3, -1), prefix: P }, "Ω": { f: 1, dim: d(2, 1, -3, -2), prefix: P },
  F: { f: 1, dim: d(-2, -1, 4, 2), prefix: P }, H: { f: 1, dim: d(2, 1, -2, -2), prefix: P },
  C: { f: 1, dim: d(0, 0, 1, 1), prefix: P }, Hz: { f: 1, dim: d(0, 0, -1), prefix: P },
  T: { f: 1, dim: d(0, 1, -2, -1), prefix: P }, Wb: { f: 1, dim: d(2, 1, -2, -1), prefix: P },
  eV: { f: 1.602176634e-19, dim: d(2, 1, -2), prefix: P }, L: { f: 1e-3, dim: d(3), prefix: P },
  rad: { f: 1, dim: d(), prefix: P }, Wh: { f: 3600, dim: d(2, 1, -2), prefix: P }, cal: { f: 4.184, dim: d(2, 1, -2), prefix: P },
  M: { f: 1000, dim: d(-3, 0, 0, 0, 0, 1), prefix: P }, Da: { f: 1.66053906660e-27, dim: d(0, 1), prefix: P },
  "Å": { f: 1e-10, dim: d(1) },
  min: { f: 60, dim: d(0, 0, 1) }, h: { f: 3600, dim: d(0, 0, 1) },
  inch: { f: 0.0254, dim: d(1) }, in: { f: 0.0254, dim: d(1) }, ft: { f: 0.3048, dim: d(1) },
  lb: { f: 0.45359237, dim: d(0, 1) }, lbf: { f: 4.4482216152605, dim: d(1, 1, -2) },
  psi: { f: 6894.757293168, dim: d(-1, 1, -2) }, atm: { f: 101325, dim: d(-1, 1, -2) }, torr: { f: 101325 / 760, dim: d(-1, 1, -2) },
  rpm: { f: (2 * Math.PI) / 60, dim: d(0, 0, -1) }, deg: { f: Math.PI / 180, dim: d() },
  degC: { f: 1, dim: d(0, 0, 0, 0, 1), off: 273.15 }, degF: { f: 5 / 9, dim: d(0, 0, 0, 0, 1), off: 459.67 * (5 / 9) },
  "%": { f: 0.01, dim: d() }, ppm: { f: 1e-6, dim: d() }, ppb: { f: 1e-9, dim: d() },
};
DEFS["ohm"] = DEFS["Ω"]; DEFS["Ohm"] = DEFS["Ω"]; DEFS["°C"] = DEFS.degC; DEFS["°F"] = DEFS.degF; DEFS["°"] = DEFS.deg; DEFS["Angstrom"] = DEFS["Å"];

const PREFIXES: Record<string, number> = {
  y: 1e-24, z: 1e-21, a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, "µ": 1e-6, "μ": 1e-6, u: 1e-6, m: 1e-3, c: 1e-2, d: 1e-1,
  h: 1e2, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Z: 1e21, Y: 1e24,
};

const SUPER: Record<string, string> = { "²": "^2", "³": "^3", "⁻¹": "^-1", "⁻²": "^-2", "⁻³": "^-3" };

/** Look up one unit symbol, with an optional SI prefix. Returns undefined when unknown. */
export function lookupUnit(sym: string): Unit | undefined {
  const own = { call: (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k) };
  if (own.call(DEFS, sym)) { const x = DEFS[sym]; return { dim: x.dim.slice(), f: x.f, off: x.off ?? 0 }; }
  const chars = Array.from(sym);
  if (chars.length > 1 && own.call(PREFIXES, chars[0])) {
    const rest = chars.slice(1).join("");
    if (own.call(DEFS, rest) && DEFS[rest].prefix) return { dim: DEFS[rest].dim.slice(), f: DEFS[rest].f * PREFIXES[chars[0]], off: 0 };
  }
  return undefined;
}

type Tok = { t: "id" | "num" | "op"; s: string };

function tokenize(src: string): Tok[] {
  let s = src.trim();
  for (const [k, v] of Object.entries(SUPER)) s = s.split(k).join(v);
  s = s.replace(/[·×⋅]/g, "*").replace(/−/g, "-");
  const out: Tok[] = [];
  const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?)|([\p{L}°µ]+|%)|(.))/gyu;
  let m: RegExpExecArray | null;
  while (re.lastIndex < s.length && (m = re.exec(s)) !== null) {
    if (m[1] !== undefined) out.push({ t: "num", s: m[1] });
    else if (m[2] !== undefined) out.push({ t: "id", s: m[2] });
    else if (m[3].trim()) out.push({ t: "op", s: m[3] });
  }
  return out;
}

function mul(a: Unit, b: Unit, sign: 1 | -1): Unit {
  if (a.off || b.off) throw new Error("Temperatures in °C or °F can only be used on their own (use K for differences)");
  return { dim: a.dim.map((x, i) => x + sign * b.dim[i]), f: sign > 0 ? a.f * b.f : a.f / b.f, off: 0 };
}

/** Parse a unit expression such as "kg*m/s^2", "kN/mm^2", "J/(mol*K)" or "degC". */
export function parseUnit(expr: string): Unit {
  const toks = tokenize(expr);
  let i = 0;
  const peek = () => toks[i];
  const atom = (): Unit => {
    const t = toks[i++];
    if (!t) throw new Error(`Empty unit in "${expr}"`);
    if (t.t === "num" && t.s === "1") return { dim: d(), f: 1, off: 0 };
    if (t.t === "op" && t.s === "(") {
      const u = sum();
      if (toks[i++]?.s !== ")") throw new Error(`Missing ) in unit "${expr}"`);
      return u;
    }
    if (t.t !== "id") throw new Error(`Unexpected "${t.s}" in unit "${expr}"`);
    const u = lookupUnit(t.s);
    if (!u) throw new Error(`Unknown unit "${t.s}"`);
    return u;
  };
  const power = (): Unit => {
    let u = atom();
    if (peek()?.s === "^") {
      i++;
      const paren = peek()?.s === "(";
      if (paren) i++;
      let sign = 1;
      if (peek()?.s === "-" || peek()?.s === "+") sign = toks[i++].s === "-" ? -1 : 1;
      const n = toks[i++];
      if (!n || n.t !== "num") throw new Error(`Bad exponent in unit "${expr}"`);
      if (paren && toks[i++]?.s !== ")") throw new Error(`Missing ) in unit "${expr}"`);
      const e = sign * Number(n.s);
      if (u.off) throw new Error("Temperatures in °C or °F can only be used on their own");
      u = { dim: u.dim.map((x) => x * e), f: Math.pow(u.f, e), off: 0 };
    }
    return u;
  };
  const sum = (): Unit => {
    let u = power();
    for (;;) {
      const t = peek();
      if (!t || t.s === ")") return u;
      if (t.s === "*") { i++; u = mul(u, power(), 1); }
      else if (t.s === "/") { i++; u = mul(u, power(), -1); }
      else if (t.t === "id" || t.s === "(") u = mul(u, power(), 1);
      else throw new Error(`Unexpected "${t.s}" in unit "${expr}"`);
    }
  };
  const u = sum();
  if (i < toks.length) throw new Error(`Unexpected "${toks[i].s}" in unit "${expr}"`);
  return u;
}

export const sameDim = (a: Dim, b: Dim): boolean => a.every((x, i) => Math.abs(x - b[i]) < 1e-9);
export const isDimensionless = (a: Dim): boolean => a.every((x) => Math.abs(x) < 1e-9);

const NAMED: Array<[string, Dim]> = [
  ["N", d(1, 1, -2)], ["J", d(2, 1, -2)], ["W", d(2, 1, -3)], ["Pa", d(-1, 1, -2)], ["V", d(2, 1, -3, -1)], ["Ω", d(2, 1, -3, -2)],
  ["F", d(-2, -1, 4, 2)], ["H", d(2, 1, -2, -2)], ["C", d(0, 0, 1, 1)], ["Hz", d(0, 0, -1)], ["T", d(0, 1, -2, -1)], ["Wb", d(2, 1, -2, -1)],
];

/** A readable SI name for a dimension: a named derived unit if there is one, else a composition like "m/s^2". */
export function dimName(dim: Dim): string {
  if (isDimensionless(dim)) return "";
  const named = NAMED.find(([, v]) => sameDim(v, dim));
  if (named) return named[0];
  const part = (x: number, i: number) => (Math.abs(x - 1) < 1e-9 ? BASE_NAMES[i] : `${BASE_NAMES[i]}^${+x.toFixed(3)}`);
  const num = dim.map((x, i) => (x > 0 ? part(x, i) : "")).filter(Boolean);
  const den = dim.map((x, i) => (x < 0 ? part(-x, i) : "")).filter(Boolean);
  const top = num.length ? num.join("*") : "1";
  return den.length ? `${top}/${den.length > 1 ? `(${den.join("*")})` : den[0]}` : top;
}

/** Value in SI base units of `value` expressed in `u`. */
export const toSI = (value: number, u: Unit): number => value * u.f + u.off;
export const fromSI = (si: number, u: Unit): number => (si - u.off) / u.f;

/** Convert a number between two unit expressions; throws if their dimensions differ. */
export function convert(value: number, from: string, to: string): number {
  const a = parseUnit(from);
  const b = parseUnit(to);
  if (!sameDim(a.dim, b.dim)) throw new Error(`Cannot convert ${from} to ${to}: ${dimName(a.dim) || "dimensionless"} vs ${dimName(b.dim) || "dimensionless"}`);
  return fromSI(toSI(value, a), b);
}
