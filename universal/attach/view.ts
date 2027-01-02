// Attachments shown inside experiment notes: spectra (JCAMP-DX), tables (.xlsx/.csv), PDFs, images and other files.
// Plain DOM so the desktop/web app and the Obsidian plugin use the same code.
import type { MiniSpectrum } from "./jcamp";
import { readSpectra } from "./spectra";
import { readXlsx, readDelimited, toTsv, type Sheet } from "./xlsx";

export type AttachKind = "spectrum" | "table" | "image" | "pdf" | "file";
export function attachKind(name: string): AttachKind {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (["jdx", "dx", "jcamp", "jcm", "mnova", "spc", "nmredata"].includes(ext)) return "spectrum";
  if (["xlsx", "xlsm", "csv", "tsv"].includes(ext)) return "table";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  return "file";
}

export interface AttachActions {
  /** open with the system's program (Excel, MestReNova, …) */
  open?: () => void;
  /** open in the app's own spectrum viewer */
  openSpectrum?: () => void;
  /** save a copy elsewhere */
  download?: () => void;
  /** annotate (images) */
  annotate?: () => void;
  copied?: (msg: string) => void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
  const e = createEl(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const btn = (label: string, title: string, fn: () => void) => { const b = el("button", "ce-att-btn", label); b.title = title; b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fn(); }; return b; };
const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** Render one attachment into `host`. `data` is the file's bytes. */
export async function renderAttachment(host: HTMLElement, name: string, data: ArrayBuffer, actions: AttachActions = {}, opts: { height?: number; width?: number; caption?: string } = {}) {
  host.replaceChildren();
  const box = el("div", "ce-att");
  if (opts.width) { box.classList.add("ce-att-sized"); box.style.setProperty("width", opts.width + "px"); }
  const head = el("div", "ce-att-head");
  const kind = attachKind(name);
  const icon = { spectrum: "📈", table: "📊", image: "🖼", pdf: "📄", file: "📎" }[kind];
  head.append(el("span", "ce-att-name", `${icon} ${name}`), el("span", "ce-att-size", sizeText(data.byteLength)));
  const tools = el("span", "ce-att-tools");
  head.append(tools);
  box.append(head);
  host.append(box);
  const body = el("div", "ce-att-body");
  box.append(body);
  if (opts.caption) box.append(el("div", "ce-att-cap", opts.caption));
  try {
    if (kind === "spectrum") {
      const all = await readSpectra(name, data);
      if (!all.length) throw new Error("no spectrum found in it");
      let s = all[0];
      const tabs = el("div", "ce-att-tabs"), plot = el("div"), info = el("div", "ce-att-meta");
      const show = (i: number) => {
        s = all[i];
        tabs.querySelectorAll("button").forEach((b, k) => b.classList.toggle("on", k === i));
        plot.replaceChildren(plotSpectrum(s, opts.height ?? 220));
        info.textContent = s.meta.filter(([k]) => /title|nucleus|frequency|solvent|date|instrument|data type/i.test(k)).map(([k, v]) => `${k}: ${v}`).join(" · ");
        info.hidden = !info.textContent;
      };
      if (all.length > 1) all.forEach((q, i) => { const b = el("button", "", `${i + 1}. ${q.kind === "NMR" ? q.nucleus || "NMR" : q.kind}`); b.title = q.title; b.onclick = () => show(i); tabs.append(b); });
      show(0);
      body.append(tabs, plot);
      box.append(info);
      tools.append(btn("Copy XY", "Copy the data points (x, y) for Excel", () => { void (async () => {
        const n = s.x.length, lines: string[] = [];
        for (let i = 0; i < n; i++) lines.push(`${s.x[i]}\t${s.y[i]}`);
        await navigator.clipboard.writeText(lines.join("\n")); actions.copied?.(`Copied ${n} points`);
      })(); }));
      if (actions.openSpectrum) tools.append(btn("Open in Spectra", "Open in the spectrum viewer (peak picking, integration)", actions.openSpectrum));
    } else if (kind === "table") {
      const ext = name.toLowerCase().split(".").pop();
      const sheets: Sheet[] = ext === "csv" || ext === "tsv" ? [{ name, rows: readDelimited(new TextDecoder().decode(data)) }] : await readXlsx(data);
      body.append(tableView(sheets, tools, actions, opts.height ?? 320));
    } else if (kind === "image") {
      const url = URL.createObjectURL(new Blob([data], { type: name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/" + (name.split(".").pop() ?? "png").replace("jpg", "jpeg") }));
      const img = el("img", "ce-att-img"); img.src = url; img.alt = name;
      body.append(img);
      if (actions.annotate) tools.append(btn("Annotate", "Draw arrows, circles and text on a copy of the image", actions.annotate));
    } else if (kind === "pdf") {
      const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
      const fr = el("iframe", "ce-att-pdf"); fr.src = url; fr.style.height = (opts.height ?? 480) + "px";
      body.append(fr);
    } else {
      body.append(el("div", "ce-att-file", "Attached file. Use Open to view it in its program."));
    }
  } catch (e) {
    body.append(el("div", "ce-att-err", "Could not show this file: " + (e instanceof Error ? e.message : String(e))));
  }
  if (actions.open) tools.append(btn("Open", "Open with the program your computer uses for this file", actions.open));
  if (actions.download) tools.append(btn("Save as…", "Save a copy", actions.download));
}

// ---------------------------------------------------------------- table
function tableView(sheets: Sheet[], tools: HTMLElement, actions: AttachActions, height: number): HTMLElement {
  const wrap = el("div", "ce-att-tablewrap");
  let cur = 0;
  const tabs = el("div", "ce-att-tabs");
  const scroller = el("div", "ce-att-scroll"); scroller.style.maxHeight = height + "px";
  const draw = () => {
    tabs.querySelectorAll("button").forEach((b, i) => b.classList.toggle("on", i === cur));
    const rows = sheets[cur]?.rows ?? [];
    const width = Math.max(0, ...rows.map((r) => r.length));
    const t = el("table", "ce-att-table");
    const hr = el("tr");
    hr.append(el("th", "ce-att-corner"));
    for (let c = 0; c < width; c++) hr.append(el("th", "", colName(c)));
    t.append(hr);
    rows.slice(0, 1000).forEach((r, i) => {
      const tr = el("tr");
      tr.append(el("th", "", String(i + 1)));
      for (let c = 0; c < width; c++) { const td = el("td", "", r[c] ?? ""); if (/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(r[c] ?? "")) td.className = "num"; tr.append(td); }
      t.append(tr);
    });
    scroller.replaceChildren(t);
    if (!rows.length) scroller.append(el("div", "ce-att-file", "This sheet is empty."));
  };
  if (sheets.length > 1) sheets.forEach((s, i) => { const b = el("button", "", s.name); b.onclick = () => { cur = i; draw(); }; tabs.append(b); });
  tools.append(btn("Copy table", "Copy this sheet; it pastes into Excel as cells", () => { void (async () => {
    await navigator.clipboard.writeText(toTsv(sheets[cur]?.rows ?? [])); actions.copied?.("Table copied");
  })(); }));
  wrap.append(tabs, scroller);
  draw();
  return wrap;
}
const colName = (i: number) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

// ---------------------------------------------------------------- spectrum plot (SVG, drag to zoom, double-click to reset)
const SVGNS = "http://www.w3.org/2000/svg";
function niceTicks(a: number, b: number, n = 7): number[] {
  const lo = Math.min(a, b), hi = Math.max(a, b);
  const span = hi - lo || 1;
  const step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toPrecision(12));
  return out;
}

export function plotSpectrum(s: MiniSpectrum, height = 260): HTMLElement {
  const W = 760, H = height, L = 46, R = 12, T = 10, B = 34;
  const reverse = s.kind === "NMR" || s.kind === "IR" || s.kind === "RAMAN";
  const xs = s.x, ys = s.y, n = xs.length;
  let xmin = Infinity, xmax = -Infinity;
  for (let i = 0; i < n; i++) { if (xs[i] < xmin) xmin = xs[i]; if (xs[i] > xmax) xmax = xs[i]; }
  const full: [number, number] = [xmin, xmax];
  let view: [number, number] = [...full];
  const wrap = el("div", "ce-att-plot");
  const svg = document.createElementNS(SVGNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "ce-att-svg");
  wrap.append(svg);
  const mk = (tag: string, attrs: Record<string, string | number>, parent: Element = svg) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, String(attrs[k])); parent.append(e); return e; };
  const draw = () => {
    svg.replaceChildren();
    const [a, b] = view;
    const X = (v: number) => (reverse ? L + ((b - v) / (b - a || 1)) * (W - L - R) : L + ((v - a) / (b - a || 1)) * (W - L - R));
    let ymin = Infinity, ymax = -Infinity;
    for (let i = 0; i < n; i++) if (xs[i] >= a && xs[i] <= b) { if (ys[i] < ymin) ymin = ys[i]; if (ys[i] > ymax) ymax = ys[i]; }
    if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
    if (s.stick) ymin = Math.min(0, ymin);
    const pad = (ymax - ymin) * 0.05 || 1;
    const Y = (v: number) => T + (1 - (v - ymin + pad) / (ymax - ymin + 2 * pad)) * (H - T - B);
    // axis
    mk("line", { x1: L, y1: H - B, x2: W - R, y2: H - B, class: "ax" });
    for (const t of niceTicks(a, b)) {
      const x = X(t);
      mk("line", { x1: x, y1: H - B, x2: x, y2: H - B + 4, class: "ax" });
      const tx = mk("text", { x, y: H - B + 16, "text-anchor": "middle", class: "tk" }); tx.textContent = String(t);
    }
    const lab = mk("text", { x: (L + W - R) / 2, y: H - 4, "text-anchor": "middle", class: "lb" }); lab.textContent = s.xLabel;
    // data (decimated to ~2 points per pixel column: min and max)
    const cols = new Map<number, [number, number]>();
    let d = "";
    if (s.stick) {
      for (let i = 0; i < n; i++) if (xs[i] >= a && xs[i] <= b) d += `M${X(xs[i]).toFixed(1)} ${Y(Math.max(0, ymin)).toFixed(1)}V${Y(ys[i]).toFixed(1)}`;
    } else {
      const order: number[] = [];
      for (let i = 0; i < n; i++) {
        if (xs[i] < a || xs[i] > b) continue;
        const c = Math.round(X(xs[i]) * 2);
        const m = cols.get(c);
        if (!m) { cols.set(c, [ys[i], ys[i]]); order.push(c); } else { if (ys[i] < m[0]) m[0] = ys[i]; if (ys[i] > m[1]) m[1] = ys[i]; }
      }
      order.sort((p, q) => p - q);
      order.forEach((c, k) => { const [lo, hi] = cols.get(c)!; d += `${k ? "L" : "M"}${(c / 2).toFixed(1)} ${Y(lo).toFixed(1)}L${(c / 2).toFixed(1)} ${Y(hi).toFixed(1)}`; });
    }
    mk("path", { d, class: "ln" });
    const tl = mk("text", { x: L + 4, y: T + 12, class: "tt" }); tl.textContent = s.title;
  };
  draw();
  // drag to zoom
  let x0: number | null = null;
  const band = el("div", "ce-att-band");
  wrap.append(band);
  const toData = (clientX: number) => {
    const r = svg.getBoundingClientRect();
    const px = ((clientX - r.left) / r.width) * W;
    const f = Math.min(1, Math.max(0, (px - L) / (W - L - R)));
    return reverse ? view[1] - f * (view[1] - view[0]) : view[0] + f * (view[1] - view[0]);
  };
  svg.addEventListener("pointerdown", (e) => { x0 = e.clientX; svg.setPointerCapture(e.pointerId); });
  svg.addEventListener("pointermove", (e) => {
    if (x0 === null) return;
    const r = wrap.getBoundingClientRect();
    band.classList.add("is-active");
    band.style.left = Math.min(x0, e.clientX) - r.left + "px";
    band.style.width = Math.abs(e.clientX - x0) + "px";
  });
  svg.addEventListener("pointerup", (e) => {
    band.classList.remove("is-active");
    if (x0 !== null && Math.abs(e.clientX - x0) > 6) {
      const p = toData(x0), q = toData(e.clientX);
      view = [Math.min(p, q), Math.max(p, q)];
      draw();
    }
    x0 = null;
  });
  svg.addEventListener("dblclick", () => { view = [...full]; draw(); });
  wrap.title = "Drag to zoom · double-click to reset";
  return wrap;
}

// ---------------------------------------------------------------- styles (works with the app's and Obsidian's theme variables)
// Styles for attachments are in plugin-styles.css.
