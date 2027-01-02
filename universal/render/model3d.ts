/**
 * Drawing a 3D model (src/chem/geom3d.ts, src/chem/coords3d.ts).
 *
 * Everything is drawn back to front with soft shading, so the picture looks like a ball-and-stick model lit by one
 * lamp: no WebGL and no libraries. One scene (Scene3D) works out what goes where, and two painters use it:
 *   renderModel3D  an SVG text, for copying, saving and printing
 *   Painter3D      a canvas, for turning on the screen. Each kind of ball and stick is shaded once and then only
 *                  copied, which takes a small part of the work of making a new SVG for every step of a turn.
 */

import { Model3D, Bond3 } from "../chem/geom3d";

/** Standard CPK colours (the Jmol set, used by almost every viewer). */
const CPK: Record<string, string> = {
  H: "#ffffff", He: "#d9ffff", Li: "#cc80ff", Be: "#c2ff00", B: "#ffb5b5", C: "#909090", N: "#3050f8",
  O: "#ff0d0d", F: "#90e050", Ne: "#b3e3f5", Na: "#ab5cf2", Mg: "#8aff00", Al: "#bfa6a6", Si: "#f0c8a0",
  P: "#ff8000", S: "#ffff30", Cl: "#1ff01f", Ar: "#80d1e3", K: "#8f40d4", Ca: "#3dff00", Ti: "#bfc2c7",
  V: "#a6a6ab", Cr: "#8a99c7", Mn: "#9c7ac7", Fe: "#e06633", Co: "#f090a0", Ni: "#50d050", Cu: "#c88033",
  Zn: "#7d80b0", Ga: "#c28f8f", Ge: "#668f8f", As: "#bd80e3", Se: "#ffa100", Br: "#a62929", Kr: "#5cb8d1",
  Rb: "#702eb0", Sr: "#00ff00", Zr: "#94e0e0", Mo: "#54b5b5", Ru: "#248f8f", Rh: "#0a7d8c", Pd: "#006985",
  Ag: "#c0c0c0", Cd: "#ffd98f", In: "#a67573", Sn: "#668080", Sb: "#9e63b5", Te: "#d47a00", I: "#940094",
  Xe: "#429eb0", Cs: "#57178f", Ba: "#00c900", Pt: "#d0d0e0", Au: "#ffd123", Hg: "#b8b8d0", Tl: "#a6544d",
  Pb: "#575961", Bi: "#9e4fb5", W: "#2194d6", Ir: "#175487", Os: "#266696", Re: "#267dab", Ta: "#4da6ff",
  Hf: "#4dc2ff", U: "#008fff", Th: "#00baff", Nd: "#c7ffc7", Gd: "#45ffc7", Eu: "#61ffc7", Sm: "#8fffc7",
};
/** van der Waals radii in Å (Bondi 1964; Alvarez 2013 where Bondi has none) — the size of a space-filling ball. */
const VDW: Record<string, number> = {
  H: 1.1, He: 1.4, Li: 1.82, Be: 1.53, B: 1.92, C: 1.7, N: 1.55, O: 1.52, F: 1.47, Ne: 1.54, Na: 2.27,
  Mg: 1.73, Al: 1.84, Si: 2.1, P: 1.8, S: 1.8, Cl: 1.75, Ar: 1.88, K: 2.75, Ca: 2.31, Fe: 2.04, Co: 2.0,
  Ni: 1.63, Cu: 1.4, Zn: 1.39, Ga: 1.87, Ge: 2.11, As: 1.85, Se: 1.9, Br: 1.85, Kr: 2.02, Ag: 1.72,
  Cd: 1.58, Sn: 2.17, Sb: 2.06, Te: 2.06, I: 1.98, Xe: 2.16, Pt: 1.75, Au: 1.66, Hg: 1.55, Pb: 2.02,
};
/**
 * The softer set: the same colour names as CPK (red oxygen, blue nitrogen, yellow sulfur …), less glaring and with
 * more difference between neighbours that are easy to mix up (F and Cl, Br and O, C and metals). Elements that are
 * not listed take their CPK colour, calmed down in the same way.
 */
const SOFT: Record<string, string> = {
  H: "#f3f4f6", C: "#69717d", N: "#3f6ce0", O: "#e23d3d", F: "#a9d65a", Cl: "#2fae5b", Br: "#96452c", I: "#7b3fa6",
  S: "#f0c02e", P: "#f08a2c", B: "#f2a69b", Si: "#d8b48c", Se: "#d98a1f", Li: "#b982e0", Na: "#9a63d6", K: "#8048bd",
  Mg: "#8fc93a", Ca: "#6fb83a", Fe: "#d0693c", Co: "#e0879a", Ni: "#4fb36a", Cu: "#c47f3d", Zn: "#7f86b8",
  Pd: "#2f7f95", Pt: "#b9bfd2", Rh: "#2b8c98", Ir: "#2c6a98", Ru: "#3a9393", Au: "#e3b83a", Ag: "#b9bec6",
};
export type Palette3D = "soft" | "cpk";

const softened = new Map<string, string>();
function colourOf(el: string, palette: Palette3D = "soft"): string {
  const cpk = CPK[el] ?? "#ff1493";
  if (palette === "cpk") return cpk;
  const own = SOFT[el] ?? softened.get(el);
  if (own) return own;
  // towards its own grey, and a little darker when it is very light
  const [r, g, b] = hex2rgb(cpk), grey = 0.3 * r + 0.59 * g + 0.11 * b, k = grey > 200 ? 0.9 : 1;
  const c = rgb2hex((r + (grey - r) * 0.28) * k, (g + (grey - g) * 0.28) * k, (b + (grey - b) * 0.28) * k);
  softened.set(el, c);
  return c;
}
const vdwOf = (el: string) => VDW[el] ?? 1.9;

export type Style3D = "ball" | "stick" | "space" | "wire";

export interface View3DOptions {
  style?: Style3D;
  /** picture size in px; the model is fitted inside it */
  width?: number;
  height?: number;
  /** turn of the model, in degrees */
  rotX?: number;
  rotY?: number;
  rotZ?: number;
  /** show the hydrogens this module's geometry added (in a file: those on carbon) */
  showH?: boolean;
  /** element symbols on the balls */
  labels?: boolean;
  /** background colour, or null for none */
  background?: string | null;
  /** what the model fades into at the back; the colour behind the picture */
  fade?: string;
  /** a dark note needs other outlines */
  dark?: boolean;
  /** extra zoom, 1 = fitted */
  zoom?: number;
  /** soft floor shadow under the model */
  shadow?: boolean;
  /** a dark edge around every atom and bond — what gives a molecular viewer its crisp look */
  outline?: boolean;
  palette?: Palette3D;
  /** highlight these drawing atoms (the selection in the editor) */
  highlight?: Set<number> | null;
  className?: string;
  /** unique prefix for the gradient ids, so several pictures on one page do not collide */
  idPrefix?: string;
}

const DEF = {
  style: "ball" as Style3D, width: 360, height: 300, rotX: 0, rotY: 0, rotZ: 0, showH: true, labels: false,
  background: null as string | null, fade: "", dark: false, zoom: 1, shadow: true, outline: true, palette: "soft" as Palette3D,
  highlight: null as Set<number> | null, className: "", idPrefix: "m3",
};
type Opt = typeof DEF;

const n2 = (v: number) => (Math.abs(v) < 1e-4 ? "0" : String(Math.round(v * 100) / 100));

// ------------------------------------------------------------------------------------------------- colours

function clamp01(v: number) { return v < 0 ? 0 : v > 1 ? 1 : v; }

function hex2rgb(h: string): [number, number, number] {
  const s = h.replace("#", "");
  const f = s.length === 3 ? s.split("").map((c) => c + c).join("") : s;
  return [parseInt(f.slice(0, 2), 16), parseInt(f.slice(2, 4), 16), parseInt(f.slice(4, 6), 16)];
}
function rgb2hex(r: number, g: number, b: number) {
  const h = (v: number) => Math.round(clamp01(v / 255) * 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}
/** Mix towards white (t > 0) or black (t < 0). */
function shade(hex: string, t: number) {
  const [r, g, b] = hex2rgb(hex);
  const to = t > 0 ? 255 : 0, f = Math.abs(t);
  return rgb2hex(r + (to - r) * f, g + (to - g) * f, b + (to - b) * f);
}
/** Mix two colours, t = 0 gives the first. */
function mix(a: string, b: string, t: number) {
  const [r1, g1, b1] = hex2rgb(a), [r2, g2, b2] = hex2rgb(b);
  return rgb2hex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

/** The steps in which the back of the model fades into the background (each step is one shading). */
const FOG_STEPS = 12;

type Stops = Array<[number, string]>;
/** The shading of a ball: a wide soft core and a dark rim, with the lamp at the upper left. */
function ballStops(el: string, fog: number, bg: string, pal: Palette3D): Stops {
  const base = colourOf(el, pal), f = (c: string) => (fog ? mix(c, bg, fog) : c);
  return [[0, f(shade(base, el === "H" ? 0.55 : 0.4))], [0.36, f(base)], [0.78, f(shade(base, el === "H" ? -0.16 : -0.24))], [1, f(shade(base, el === "H" ? -0.38 : -0.5))]];
}
/** The light falls on a stick from the upper left: how much of it comes from the side (0 … LEAN), and from which side. */
const LEAN = 4;
function leanOf(dx: number, dy: number, L: number): [number, 1 | -1] {
  const c = (0.8 * dx - 0.6 * dy) / (L || 1);
  return [Math.round(Math.abs(c) * LEAN), c < 0 ? -1 : 1];
}
/** The shading across a stick, so it reads as a round bar. Both halves of a bond are lit from the same side. */
function stickStops(el: string, fog: number, bg: string, pal: Palette3D, lean: number): Stops {
  const base = colourOf(el, pal), f = (c: string) => (fog ? mix(c, bg, fog) : c), k = lean / LEAN, top = 0.5 - 0.2 * k;
  return [[0, f(shade(base, -0.42 + 0.5 * k))], [top, f(shade(base, 0.34))], [top + 0.25, f(base)], [1, f(shade(base, -0.42))]];
}
const inkOf = (dark: boolean, fog: number, bg: string) => mix(dark ? "#05070a" : "#1a2028", bg, fog * 0.6);

// ------------------------------------------------------------------------------------------------- the scene

const BALL = 0, STICK = 1, TEXT = 2;

/**
 * What to draw, for one model and one look. The lists are made once; `place` only turns them, so a step of a turn
 * costs a few multiplications for each atom.
 */
class Scene3D {
  readonly els: string[] = [];
  private elOf: Uint8Array;
  private keep: Uint8Array;
  private balls: Int32Array;
  /** half bonds: atom, the atom at the other end, side shift (x, y, z in units of the stick width), width factor, dashes */
  private halves: Float32Array;
  private nHalf: number;
  private mid: [number, number, number];
  private wide = 0; private tall = 0;
  /** atoms on the screen: x, y, depth */
  readonly P: Float32Array;
  /** sorted pieces: kind and index */
  kind: Uint8Array; index: Int32Array; count = 0;
  private zs: Float32Array; private rawKind: Uint8Array; private rawIndex: Int32Array; private raw = 0;
  /** half bonds on the screen: x1, y1, x2, y2, width, element, fog, dashes */
  readonly S: Float32Array;
  per = 1; stickW = 2; edge = 0; near = 0; far = 0;
  /** how much the very back fades: a protein needs it to show its depth, a small molecule should keep its colours */
  readonly fade: number;
  private ballScale: number;
  private static buckets = new Int32Array(2049);

  constructor(readonly m: Model3D, readonly style: Style3D, readonly showH: boolean) {
    const n = m.atoms.length;
    this.elOf = new Uint8Array(n); this.keep = new Uint8Array(n); this.P = new Float32Array(3 * n);
    this.ballScale = style === "space" ? 1 : style === "ball" ? 0.25 : style === "stick" ? 0.13 : 0.06;
    const at = new Map<string, number>();
    const balls: number[] = [];
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    m.atoms.forEach((a, i) => {
      let e = at.get(a.el);
      if (e === undefined) { e = this.els.length; at.set(a.el, e); this.els.push(a.el); }
      this.elOf[i] = e;
      if (!showH && a.el === "H" && a.added) return;
      this.keep[i] = 1; balls.push(i);
      x0 = Math.min(x0, a.x); x1 = Math.max(x1, a.x); y0 = Math.min(y0, a.y); y1 = Math.max(y1, a.y); z0 = Math.min(z0, a.z); z1 = Math.max(z1, a.z);
    });
    this.balls = Int32Array.from(balls);
    this.fade = balls.length ? Math.max(0.16, Math.min(0.45, Math.hypot(x1 - x0, y1 - y0, z1 - z0) * 0.02)) : 0;
    this.mid = balls.length ? [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2] : [0, 0, 0];
    // the room the model needs while it turns about the upright axis: with this it keeps one size during a turn
    for (const i of balls) {
      const a = m.atoms[i], r = this.radiusA(i);
      this.wide = Math.max(this.wide, Math.hypot(a.x - this.mid[0], a.z - this.mid[2]) + r);
      this.tall = Math.max(this.tall, Math.abs(a.y - this.mid[1]) + r);
    }
    const h: number[] = [];
    if (style !== "space") this.sticks(h);
    this.halves = Float32Array.from(h);
    this.nHalf = h.length / 7;
    this.S = new Float32Array(8 * this.nHalf);
    const most = balls.length * 2 + this.nHalf;
    this.kind = new Uint8Array(most); this.index = new Int32Array(most); this.zs = new Float32Array(most);
    this.rawKind = new Uint8Array(most); this.rawIndex = new Int32Array(most);
  }

  radiusA(i: number) { return vdwOf(this.m.atoms[i].el) * this.ballScale; }
  el(i: number) { return this.elOf[i]; }

  /** Every bond as two halves, a double bond as two bars side by side in the plane of its neighbours. */
  private sticks(h: number[]) {
    const { atoms, bonds } = this.m;
    const nb: number[][] = atoms.map(() => []);
    for (const b of bonds) { nb[b.a].push(b.b); nb[b.b].push(b.a); }
    const ring = new Set<number>();
    for (const b of bonds) if (b.order === 1.5) { ring.add(b.a); ring.add(b.b); }
    for (const b of bonds) {
      if (!this.keep[b.a] || !this.keep[b.b]) continue;
      const A = atoms[b.a], B = atoms[b.b];
      const put = (sx: number, sy: number, sz: number, w: number, dash: number) => { h.push(b.a, b.b, sx, sy, sz, w, dash, b.b, b.a, sx, sy, sz, w, dash); };
      if (b.order === 1 || this.style === "wire" && b.order === 1.5) { put(0, 0, 0, 1, 0); continue; }
      // the side of the bond its neighbours are on; for an aromatic bond the inside of the ring
      let ux = B.x - A.x, uy = B.y - A.y, uz = B.z - A.z;
      const L = Math.hypot(ux, uy, uz) || 1; ux /= L; uy /= L; uz /= L;
      let vx = 0, vy = 0, vz = 0;
      const lean = (o: number, c: number) => {
        const p = atoms[o], q = atoms[c], x = p.x - q.x, y = p.y - q.y, z = p.z - q.z, d = x * ux + y * uy + z * uz;
        const X = x - d * ux, Y = y - d * uy, Z = z - d * uz;
        // both sides of a plain double bond lie in one plane, so they must not cancel out
        const s = b.order !== 1.5 && X * vx + Y * vy + Z * vz < 0 ? -1 : 1;
        vx += s * X; vy += s * Y; vz += s * Z;
      };
      for (const [c, o] of [[b.a, b.b], [b.b, b.a]]) for (const k of nb[c]) if (k !== o && (b.order !== 1.5 || ring.has(k))) lean(k, c);
      let V = Math.hypot(vx, vy, vz);
      if (V < 0.15) { // nothing to go by (ethyne, CO2): any direction across the bond
        if (Math.abs(uz) < 0.9) { vx = -uy; vy = ux; vz = 0; } else { vx = 0; vy = -uz; vz = uy; }
        V = Math.hypot(vx, vy, vz) || 1;
      }
      vx /= V; vy /= V; vz /= V;
      if (b.order === 1.5) { put(0, 0, 0, 0.8, 0); put(1.15 * vx, 1.15 * vy, 1.15 * vz, 0.42, 1); }
      else if (b.order >= 3) { const o = 0.95; put(0, 0, 0, 0.5, 0); put(o * vx, o * vy, o * vz, 0.5, 0); put(-o * vx, -o * vy, -o * vz, 0.5, 0); }
      else { const o = 0.58; put(o * vx, o * vy, o * vz, 0.62, 0); put(-o * vx, -o * vy, -o * vz, 0.62, 0); }
    }
  }

  /** Put everything in its place on the screen and sort it back to front. */
  place(o: Opt) {
    const d = Math.PI / 180, { P, m, mid } = this;
    const sx = Math.sin(o.rotX * d), cx = Math.cos(o.rotX * d), sy = Math.sin(o.rotY * d), cy = Math.cos(o.rotY * d), sz = Math.sin(o.rotZ * d), cz = Math.cos(o.rotZ * d);
    // about y, then x, then z — the order a mouse drag feels natural in
    const r00 = cz * cy - sz * sx * sy, r01 = -sz * cx, r02 = cz * sy + sz * sx * cy;
    const r10 = sz * cy + cz * sx * sy, r11 = cz * cx, r12 = sz * sy - cz * sx * cy;
    const r20 = -cx * sy, r21 = sx, r22 = cx * cy;
    let wide = 1e-3, tall = 1e-3, near = -Infinity, far = Infinity;
    for (let q = 0; q < this.balls.length; q++) {
      const i = this.balls[q], a = m.atoms[i], x = a.x - mid[0], y = a.y - mid[1], z = a.z - mid[2];
      const X = r00 * x + r01 * y + r02 * z, Y = r10 * x + r11 * y + r12 * z, Z = r20 * x + r21 * y + r22 * z, r = this.radiusA(i);
      P[3 * i] = X; P[3 * i + 1] = Y; P[3 * i + 2] = Z;
      if (Math.abs(X) + r > wide) wide = Math.abs(X) + r;
      if (Math.abs(Y) + r > tall) tall = Math.abs(Y) + r;
      if (Z > near) near = Z;
      if (Z < far) far = Z;
    }
    if (near < far) near = far = 0;
    this.near = near; this.far = far;
    const W = o.width / 2 - 6, H = o.height / 2 - 6;
    // one size while it turns, smaller only when it would not fit
    const per = Math.max(1e-3, Math.min(W / Math.max(this.wide, 1e-3), H / Math.max(this.tall, 1e-3), W / wide, H / tall)) * o.zoom;
    this.per = per;
    this.stickW = Math.max(this.style === "wire" ? 1.4 : 2, per * (this.style === "wire" ? 0.055 : this.style === "stick" ? 0.21 : 0.17));
    this.edge = o.outline && this.style !== "wire" ? Math.max(0.6, Math.min(2.4, per * 0.026)) : 0;
    this.raw = 0;
    const { halves, S, stickW } = this, ox = o.width / 2, oy = o.height / 2, A = stickW / per;
    const fogStep = (FOG_STEPS - 1) / Math.max(near - far, 1e-6);
    const inFront: number[] = [];
    for (let k = 0; k < this.nHalf; k++) {
      const q = 7 * k, i = halves[q], j = halves[q + 1], u = halves[q + 2] * A, v = halves[q + 3] * A, w = halves[q + 4] * A;
      const X = P[3 * i], Y = P[3 * i + 1], Z = P[3 * i + 2];
      const dx = (P[3 * j] - X) / 2, dy = (P[3 * j + 1] - Y) / 2, dz = (P[3 * j + 2] - Z) / 2;
      const bx = r00 * u + r01 * v + r02 * w, by = r10 * u + r11 * v + r12 * w, bz = r20 * u + r21 * v + r22 * w;
      // a bond that comes towards the viewer leaves its ball on the near side, so it starts at the surface and is drawn after it
      const toward = dz > 1e-3;
      let t = 0;
      if (toward && this.style !== "wire") {
        const R = this.radiusA(i), side = Math.hypot(u, v, w);
        t = Math.min(0.95, Math.sqrt(Math.max(0, R * R - side * side)) * 0.9 / (Math.hypot(dx, dy, dz) || 1));
      }
      const s = 8 * k;
      S[s] = ox + (X + bx + dx * t) * per; S[s + 1] = oy - (Y + by + dy * t) * per;
      S[s + 2] = ox + (X + bx + dx) * per; S[s + 3] = oy - (Y + by + dy) * per;
      S[s + 4] = halves[q + 5] * stickW; S[s + 5] = this.elOf[i];
      S[s + 6] = Math.round((near - Z) * fogStep); S[s + 7] = halves[q + 6];
      if (toward) inFront.push(k, bz); else this.push(STICK, k, Z + Math.min(0, bz));
    }
    const text = o.labels || this.m.atoms.length <= 400;
    for (let q = 0; q < this.balls.length; q++) {
      const i = this.balls[q];
      this.push(BALL, i, P[3 * i + 2]);
      P[3 * i] = ox + P[3 * i] * per; P[3 * i + 1] = oy - P[3 * i + 1] * per;
    }
    for (let q = 0; q < inFront.length; q += 2) { const i = halves[7 * inFront[q]]; this.push(STICK, inFront[q], P[3 * i + 2] + Math.max(0, inFront[q + 1])); }
    if (text) for (let q = 0; q < this.balls.length; q++) { const i = this.balls[q]; if (o.labels || this.m.atoms[i].charge) this.push(TEXT, i, P[3 * i + 2] + (this.m.atoms[i].charge ? 1 : 0)); } // a charge must not hide behind a neighbour
    this.sort();
  }

  fog(i: number) { return Math.round(((this.near - this.P[3 * i + 2]) * (FOG_STEPS - 1)) / Math.max(this.near - this.far, 1e-6)); }

  private push(kind: number, index: number, z: number) { const k = this.raw++; this.rawKind[k] = kind; this.rawIndex[k] = index; this.zs[k] = z; }

  /** A counting sort: pieces at the same depth stay in the order they were added (stick behind, ball, stick in front). */
  private sort() {
    const B = Scene3D.buckets, n = this.raw, N = B.length - 1, lo = this.far - 1, k = (N - 1) / Math.max(this.near - this.far + 2, 1e-6);
    B.fill(0);
    const at = (q: number) => Math.max(0, Math.min(N - 1, Math.floor((this.zs[q] - lo) * k)));
    for (let q = 0; q < n; q++) B[at(q) + 1]++;
    for (let q = 0; q < N; q++) B[q + 1] += B[q];
    for (let q = 0; q < n; q++) { const to = B[at(q)]++; this.kind[to] = this.rawKind[q]; this.index[to] = this.rawIndex[q]; }
    this.count = n;
  }

  /** The soft shadow on the floor: centre, half width, height; null when there is nothing to draw. */
  floor(o: Opt): [number, number, number, number] | null {
    if (!o.shadow || this.style === "wire" || !this.balls.length) return null;
    let x0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const i of this.balls) { const r = this.radiusA(i) * this.per; x0 = Math.min(x0, this.P[3 * i] - r); x1 = Math.max(x1, this.P[3 * i] + r); y1 = Math.max(y1, this.P[3 * i + 1] + r); }
    const rx = (x1 - x0) / 2;
    return [(x0 + x1) / 2, Math.min(y1 + 4, o.height - 2), rx, Math.max(2, Math.min(rx * 0.09, 10))];
  }

  /** The texts on one atom: its symbol and its charge. */
  texts(i: number, o: Opt): Array<{ x: number; y: number; size: number; text: string; fill: string }> {
    const a = this.m.atoms[i], x = this.P[3 * i], y = this.P[3 * i + 1], r = this.radiusA(i) * this.per;
    const out: ReturnType<typeof this.texts> = [];
    if (o.labels && (a.el !== "H" || this.style === "space")) {
      const size = Math.max(8, Math.min(r * 1.1, 15));
      const [R, G, B] = hex2rgb(colourOf(a.el, o.palette));
      const onBall = r > size * 0.55;
      out.push({ x, y: y + size * 0.35, size, text: a.label || a.el, fill: onBall ? (0.3 * R + 0.59 * G + 0.11 * B > 150 ? "#101010" : "#ffffff") : o.dark ? "#ffffff" : "#101010" });
    }
    if (a.charge) {
      const n = Math.abs(a.charge), sign = a.charge > 0 ? "+" : "\u2212";
      out.push({ x: x + r + 4, y: y - r * 0.6, size: Math.max(11, Math.min(r * 1.2, 16)), text: n === 1 ? sign : n + sign, fill: o.dark ? "#ffffff" : "#101010" });
    }
    return out;
  }
}

const FONT = "system-ui, sans-serif";
const RING = "#f5a524";
const marked = (m: Model3D, i: number, o: Opt) => { const f = m.atoms[i].from; return !!o.highlight && f !== null && o.highlight.has(f); };
const backOf = (o: Opt) => o.background ?? (o.fade || (o.dark ? "#1e1e1e" : "#ffffff"));

// ------------------------------------------------------------------------------------------------- SVG

/** A picture of a 3D model as a standalone SVG document. */
export function renderModel3D(m: Model3D, opts: View3DOptions = {}): string {
  const o = { ...DEF, ...opts }, bg = backOf(o);
  const s = new Scene3D(m, o.style, o.showH);
  s.place(o);
  const defs = new Map<string, string>();
  const stops = (list: Stops) => list.map(([at, c]) => `<stop offset="${at}" stop-color="${c}"/>`).join("");
  const fogAt = (step: number) => (step / (FOG_STEPS - 1)) * s.fade;
  const out: string[] = [];
  const e = s.edge;
  for (let q = 0; q < s.count; q++) {
    const i = s.index[q];
    if (s.kind[q] === BALL) {
      const x = s.P[3 * i], y = s.P[3 * i + 1], r = s.radiusA(i) * s.per, hl = marked(m, i, o);
      if (o.style === "wire") { if (hl) out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(s.stickW * 1.6)}" fill="none" stroke="${RING}" stroke-width="2"/>`); continue; }
      const el = s.els[s.el(i)], f = s.fog(i), id = `${o.idPrefix}-b${s.el(i)}-${f}`;
      if (!defs.has(id)) defs.set(id, `<radialGradient id="${id}" cx="34%" cy="30%" r="82%">${stops(ballStops(el, fogAt(f), bg, o.palette))}</radialGradient>`);
      if (hl) out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r + e + 2)}" fill="none" stroke="${RING}" stroke-width="2" opacity="0.9"/>`);
      if (e) out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r + e)}" fill="${inkOf(o.dark, fogAt(f), bg)}"/>`);
      out.push(`<circle cx="${n2(x)}" cy="${n2(y)}" r="${n2(r)}" fill="url(#${id})"/>`);
      if (r > 4) {
        const g = `${o.idPrefix}-g${f}`;
        if (!defs.has(g)) defs.set(g, `<radialGradient id="${g}"><stop offset="0" stop-color="#ffffff" stop-opacity="${n2(0.55 * (1 - fogAt(f)))}"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>`);
        out.push(`<ellipse cx="${n2(x - r * 0.32)}" cy="${n2(y - r * 0.36)}" rx="${n2(r * 0.34)}" ry="${n2(r * 0.27)}" fill="url(#${g})"/>`);
      }
    } else if (s.kind[q] === STICK) {
      const k = 8 * i, x1 = s.S[k], y1 = s.S[k + 1], dx = s.S[k + 2] - x1, dy = s.S[k + 3] - y1, w = s.S[k + 4], el = s.S[k + 5], f = s.S[k + 6];
      const L = Math.hypot(dx, dy), [lean, flip] = leanOf(dx, dy, L), id = `${o.idPrefix}-s${el}-${f}-${lean}`;
      if (!defs.has(id)) defs.set(id, `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops(stickStops(s.els[el], fogAt(f), bg, o.palette, lean))}</linearGradient>`);
      const bar = (from: number, len: number, t: number, fill: string) => `<rect x="${n2(from)}" y="${n2(-t / 2)}" width="${n2(len)}" height="${n2(t)}" fill="${fill}"/>`;
      let g = "";
      for (const [a, b] of dashes(L, s.S[k + 7], w)) g += (e ? bar(a, b - a + 0.3, w + 2 * e, inkOf(o.dark, fogAt(f), bg)) : "") + bar(a, b - a + 0.3, w, `url(#${id})`);
      out.push(`<g transform="translate(${n2(x1)} ${n2(y1)}) rotate(${n2((Math.atan2(dy, dx) * 180) / Math.PI)})${flip < 0 ? " scale(1 -1)" : ""}">${g}</g>`);
    } else for (const t of s.texts(i, o)) {
      out.push(`<text x="${n2(t.x)}" y="${n2(t.y)}" font-size="${n2(t.size)}" text-anchor="middle" font-family="${FONT}" font-weight="600" fill="${t.fill}" stroke="none">${t.text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</text>`);
    }
  }
  const fl = s.floor(o);
  const shadow = fl ? `<ellipse cx="${n2(fl[0])}" cy="${n2(fl[1])}" rx="${n2(fl[2])}" ry="${n2(fl[3])}" fill="${o.dark ? "#000000" : "#101010"}" opacity="0.1"/>` : "";
  const cls = o.className ? ` class="${o.className}"` : "";
  const back = opts.background === null || opts.background === undefined ? "" : `<rect width="${n2(o.width)}" height="${n2(o.height)}" fill="${bg}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg"${cls} width="${n2(o.width)}" height="${n2(o.height)}" ` +
    `viewBox="0 0 ${n2(o.width)} ${n2(o.height)}"><defs>${[...defs.values()].join("")}</defs>${back}${shadow}${out.join("")}</svg>`;
}

/** The inner line of an aromatic bond is dashed: one dash and a half in each half, so the two halves meet. */
function dashes(L: number, dashed: number, w: number): Array<[number, number]> {
  if (!dashed || L < 2 * w) return [[0, L]];
  return [[L * 0.3, L * 0.62], [L * 0.86, L]];
}

// ------------------------------------------------------------------------------------------------- canvas

interface Sprite { c: HTMLCanvasElement; r: number; pad: number }

/**
 * Draws a model on a canvas. A ball is shaded once for each element and depth step and then copied; a stick is a
 * narrow strip that is stretched to its length. Zooming reuses the same pictures until they would look soft.
 */
export class Painter3D {
  private scene: Scene3D | null = null;
  private sprites = new Map<string, Sprite>();
  private look = "";

  constructor(private canvas: HTMLCanvasElement, private model: Model3D) {}

  /** Draw. `ratio` is the number of real pixels for one px (a sharp screen has 2). */
  draw(opts: View3DOptions, ratio = 1) {
    const o = { ...DEF, ...opts }, bg = backOf(o), cv = this.canvas;
    const g = cv.getContext("2d");
    if (!g) return;
    const W = Math.round(o.width * ratio), H = Math.round(o.height * ratio);
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    if (!this.scene || this.scene.style !== o.style || this.scene.showH !== o.showH) this.scene = new Scene3D(this.model, o.style, o.showH);
    const s = this.scene;
    s.place(o);
    const look = `${o.dark}|${bg}|${o.palette}|${o.outline}`;
    if (look !== this.look || this.sprites.size > 1500) { this.look = look; this.sprites.clear(); }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    if (opts.background) { g.fillStyle = bg; g.fillRect(0, 0, W, H); }
    const fl = s.floor(o);
    if (fl) {
      g.globalAlpha = 0.1; g.fillStyle = o.dark ? "#000000" : "#101010";
      g.beginPath(); g.ellipse(fl[0] * ratio, fl[1] * ratio, fl[2] * ratio, fl[3] * ratio, 0, 0, 2 * Math.PI); g.fill();
      g.globalAlpha = 1;
    }
    for (let q = 0; q < s.count; q++) {
      const i = s.index[q];
      if (s.kind[q] === STICK) {
        const k = 8 * i, x1 = s.S[k] * ratio, y1 = s.S[k + 1] * ratio, dx = s.S[k + 2] * ratio - x1, dy = s.S[k + 3] * ratio - y1, w = s.S[k + 4] * ratio;
        const L = Math.hypot(dx, dy);
        if (L < 0.3) continue;
        const [lean, flip] = leanOf(dx, dy, L);
        const t = this.strip(s.els[s.S[k + 5]], s.S[k + 6], w, s.edge * ratio, o, bg, lean), h = w + 2 * s.edge * ratio;
        g.setTransform(dx / L, dy / L, (-dy / L) * flip, (dx / L) * flip, x1, y1);
        if (s.S[k + 7]) for (const [a, b] of dashes(L, 1, w)) g.drawImage(t.c, 1, 0, 2, t.c.height, a, -h / 2, b - a + 0.4, h);
        else g.drawImage(t.c, 1, 0, 2, t.c.height, 0, -h / 2, L + 0.4, h);
        continue;
      }
      g.setTransform(1, 0, 0, 1, 0, 0);
      const x = s.P[3 * i] * ratio, y = s.P[3 * i + 1] * ratio, r = s.radiusA(i) * s.per * ratio;
      if (s.kind[q] === BALL) {
        const hl = marked(this.model, i, o);
        if (o.style !== "wire") {
          const t = this.ball(s.els[s.el(i)], s.fog(i), r, s.edge * ratio, o, bg), k = r / t.r, size = t.c.width * k;
          g.drawImage(t.c, x - size / 2, y - size / 2, size, size);
        }
        if (hl) { g.strokeStyle = RING; g.lineWidth = 2 * ratio; g.beginPath(); g.arc(x, y, (o.style === "wire" ? s.stickW * 1.6 : s.radiusA(i) * s.per + s.edge + 2) * ratio, 0, 2 * Math.PI); g.stroke(); }
      } else for (const t of s.texts(i, o)) {
        g.font = `600 ${n2(t.size * ratio)}px ${FONT}`; g.textAlign = "center"; g.fillStyle = t.fill;
        g.fillText(t.text, t.x * ratio, t.y * ratio);
      }
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  /**
   * A plain line drawing for the moment a very large structure is being turned: all lines of one colour and depth are
   * drawn in one go, which takes a fraction of the time of the full picture.
   */
  quick(opts: View3DOptions, ratio = 1) {
    const o = { ...DEF, ...opts }, bg = backOf(o), g = this.canvas.getContext("2d");
    if (!g || !this.scene || o.style === "space") { this.draw(opts, ratio); return; }
    const s = this.scene, LAYERS = 4;
    s.place(o);
    const W = Math.round(o.width * ratio), H = Math.round(o.height * ratio);
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; }
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineCap = "round";
    const lines = new Map<number, number[]>();
    for (let k = 0; k < s.S.length; k += 8) {
      const key = Math.min(LAYERS - 1, Math.floor((s.S[k + 6] / FOG_STEPS) * LAYERS)) * 256 + s.S[k + 5], l = lines.get(key);
      if (l) l.push(k); else lines.set(key, [k]);
    }
    g.lineWidth = Math.max(1, s.stickW * ratio * 0.8);
    for (const key of [...lines.keys()].sort((a, b) => b - a)) {
      g.strokeStyle = mix(colourOf(s.els[key % 256], o.palette), bg, (Math.floor(key / 256) / (LAYERS - 1)) * s.fade);
      g.beginPath();
      for (const k of lines.get(key)!) { g.moveTo(s.S[k] * ratio, s.S[k + 1] * ratio); g.lineTo(s.S[k + 2] * ratio, s.S[k + 3] * ratio); }
      g.stroke();
    }
  }

  /** Free the picture's memory while it is out of sight; the next draw() brings it back. */
  release() { this.canvas.width = this.canvas.height = 0; this.sprites.clear(); }

  /** Sizes go up in steps of a fifth, so a zoom does not shade everything again at each tick. */
  private static step(r: number) { return Math.ceil(Math.log(Math.max(r, 1)) / Math.log(1.2)); }

  private blank(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
    const c = this.canvas.ownerDocument.createElement("canvas");
    c.width = w; c.height = h;
    return [c, c.getContext("2d")!];
  }

  private ball(el: string, step: number, r0: number, edge0: number, o: Opt, bg: string): Sprite {
    const z = Painter3D.step(r0), key = `${el}|${step}|${z}`;
    const old = this.sprites.get(key);
    if (old) return old;
    const r = Math.pow(1.2, z), edge = (edge0 * r) / r0, pad = Math.ceil(edge) + 1, fog = (step / (FOG_STEPS - 1)) * (this.scene?.fade ?? 0);
    const size = 2 * (Math.ceil(r) + pad), m = size / 2;
    const [c, g] = this.blank(size, size);
    const disc = (R: number) => { g.beginPath(); g.arc(m, m, R, 0, 2 * Math.PI); g.fill(); };
    if (edge) { g.fillStyle = inkOf(o.dark, fog, bg); disc(r + edge); }
    const q = g.createRadialGradient(m - 0.32 * r, m - 0.4 * r, 0, m - 0.32 * r, m - 0.4 * r, 1.64 * r);
    for (const [at, col] of ballStops(el, fog, bg, o.palette)) q.addColorStop(at, col);
    g.fillStyle = q; disc(r);
    if (r0 > 4) {
      g.translate(m - 0.32 * r, m - 0.36 * r); g.scale(0.34 * r, 0.27 * r);
      const s = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      s.addColorStop(0, `rgba(255,255,255,${n2(0.55 * (1 - fog))})`); s.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = s; g.beginPath(); g.arc(0, 0, 1, 0, 2 * Math.PI); g.fill();
    }
    const made = { c, r, pad };
    this.sprites.set(key, made);
    return made;
  }

  private strip(el: string, step: number, w: number, edge: number, o: Opt, bg: string, lean: number): Sprite {
    const z = Painter3D.step(w), key = `${el}|${step}|${z}|s${lean}`;
    const old = this.sprites.get(key);
    if (old) return old;
    const h = Math.max(3, Math.ceil(w + 2 * edge)), e = (edge * h) / (w + 2 * edge), fog = (step / (FOG_STEPS - 1)) * (this.scene?.fade ?? 0);
    const [c, g] = this.blank(4, h);
    if (edge) { g.fillStyle = inkOf(o.dark, fog, bg); g.fillRect(0, 0, 4, h); }
    const q = g.createLinearGradient(0, e, 0, h - e);
    for (const [at, col] of stickStops(el, fog, bg, o.palette, lean)) q.addColorStop(at, col);
    g.fillStyle = q; g.fillRect(0, e, 4, h - 2 * e);
    const made = { c, r: w, pad: 0 };
    this.sprites.set(key, made);
    return made;
  }
}

export { colourOf as elementColour, vdwOf as vdwRadius, CPK, VDW };
export type { Bond3 };
