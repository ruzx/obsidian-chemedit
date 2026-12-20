// Image annotator for lab photos and TLC plates: arrows, circles, boxes, free pen, text and numbered spots.
// The original stays untouched; the result is saved as a new PNG. Plain DOM + canvas (no libraries).

type Tool = "arrow" | "circle" | "box" | "pen" | "text" | "number";
interface Shape { tool: Tool; color: string; width: number; pts: { x: number; y: number }[]; text?: string }

const COLORS = ["#e03131", "#1c7ed6", "#2f9e44", "#f08c00", "#000000", "#ffffff"];
const TOOLS: { id: Tool; label: string; title: string }[] = [
  { id: "arrow", label: "↗", title: "Arrow" },
  { id: "circle", label: "◯", title: "Circle / ellipse (e.g. a TLC spot)" },
  { id: "box", label: "▭", title: "Box" },
  { id: "pen", label: "✎", title: "Free pen" },
  { id: "text", label: "T", title: "Text: click where it goes" },
  { id: "number", label: "①", title: "Numbered label: 1, 2, 3 … on each click" },
];

export interface Annotator { toBlob(): Promise<Blob>; destroy(): void; changed(): boolean }

export async function mountAnnotator(host: HTMLElement, image: Blob, ask: (label: string) => Promise<string | null>): Promise<Annotator> {
  const url = URL.createObjectURL(image);
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
  const W = Math.round(img.naturalWidth * scale), H = Math.round(img.naturalHeight * scale);
  const shapes: Shape[] = [];
  let tool: Tool = "arrow", color = COLORS[0], width = Math.max(3, Math.round(Math.max(W, H) / 300));
  let cur: Shape | null = null;

  host.replaceChildren();
  host.classList.add("ce-ann");
  const bar = document.createElement("div"); bar.className = "ce-ann-bar";
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H; canvas.className = "ce-ann-canvas";
  const holder = document.createElement("div"); holder.className = "ce-ann-holder"; holder.append(canvas);
  host.append(bar, holder);
  const ctx = canvas.getContext("2d")!;

  const toolBtns = new Map<Tool, HTMLButtonElement>();
  for (const t of TOOLS) {
    const b = document.createElement("button"); b.textContent = t.label; b.title = t.title; b.className = "ce-ann-b";
    b.onclick = () => { tool = t.id; toolBtns.forEach((x, k) => x.classList.toggle("on", k === tool)); };
    toolBtns.set(t.id, b); bar.append(b);
  }
  toolBtns.get(tool)!.classList.add("on");
  bar.append(sep());
  const colBtns: HTMLButtonElement[] = [];
  for (const c of COLORS) {
    const b = document.createElement("button"); b.className = "ce-ann-c"; b.style.background = c; b.title = c;
    b.onclick = () => { color = c; colBtns.forEach((x) => x.classList.toggle("on", x === b)); };
    colBtns.push(b); bar.append(b);
  }
  colBtns[0].classList.add("on");
  bar.append(sep());
  const wsel = document.createElement("select"); wsel.className = "ce-ann-w"; wsel.title = "Line width";
  for (const [l, v] of [["thin", width * 0.6], ["medium", width], ["thick", width * 1.8]] as const) wsel.add(new Option(l, String(Math.round(v))));
  wsel.value = String(width); wsel.onchange = () => { width = +wsel.value; };
  bar.append(wsel, sep());
  const undo = document.createElement("button"); undo.className = "ce-ann-b"; undo.textContent = "↶ Undo"; undo.onclick = () => { shapes.pop(); paint(); };
  bar.append(undo);

  function sep() { const s = document.createElement("span"); s.className = "ce-ann-sep"; return s; }
  const pos = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H }; };
  const nextNumber = () => shapes.filter((s) => s.tool === "number").length + 1;

  function drawShape(s: Shape) {
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = s.width; ctx.lineCap = "round"; ctx.lineJoin = "round";
    const [a, b] = [s.pts[0], s.pts[s.pts.length - 1]];
    if (s.tool === "arrow") {
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      const ang = Math.atan2(b.y - a.y, b.x - a.x), hl = s.width * 4.5;
      ctx.beginPath(); ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - hl * Math.cos(ang - 0.45), b.y - hl * Math.sin(ang - 0.45));
      ctx.lineTo(b.x - hl * Math.cos(ang + 0.45), b.y - hl * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
    } else if (s.tool === "circle") {
      ctx.beginPath(); ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2 || 1, Math.abs(b.y - a.y) / 2 || 1, 0, 0, 2 * Math.PI); ctx.stroke();
    } else if (s.tool === "box") {
      ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    } else if (s.tool === "pen") {
      ctx.beginPath(); s.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.stroke();
    } else if (s.tool === "text" || s.tool === "number") {
      const fs = s.width * (s.tool === "number" ? 5 : 6);
      ctx.font = `600 ${fs}px system-ui, sans-serif`;
      ctx.textBaseline = "middle";
      const t = s.text ?? "";
      if (s.tool === "number") {
        const r = fs * 0.75;
        ctx.beginPath(); ctx.arc(a.x, a.y, r, 0, 2 * Math.PI); ctx.fill();
        ctx.fillStyle = s.color === "#ffffff" ? "#000" : "#fff"; ctx.textAlign = "center"; ctx.fillText(t, a.x, a.y + 1);
      } else {
        ctx.textAlign = "left";
        ctx.lineWidth = Math.max(2, fs / 6); ctx.strokeStyle = s.color === "#ffffff" || s.color === "#f08c00" ? "rgba(0,0,0,.6)" : "rgba(255,255,255,.85)";
        ctx.strokeText(t, a.x, a.y); ctx.fillText(t, a.x, a.y);
      }
    }
  }
  function paint() {
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    for (const s of shapes) drawShape(s);
    if (cur) drawShape(cur);
  }
  paint();

  canvas.addEventListener("pointerdown", async (e) => {
    const p = pos(e);
    if (tool === "number") { shapes.push({ tool, color, width, pts: [p], text: String(nextNumber()) }); paint(); return; }
    if (tool === "text") {
      const t = await ask("Text");
      if (t) { shapes.push({ tool, color, width, pts: [p], text: t }); paint(); }
      return;
    }
    cur = { tool, color, width, pts: [p, p] };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!cur) return;
    const p = pos(e);
    if (cur.tool === "pen") cur.pts.push(p); else cur.pts[1] = p;
    paint();
  });
  canvas.addEventListener("pointerup", () => {
    if (!cur) return;
    const [a, b] = [cur.pts[0], cur.pts[cur.pts.length - 1]];
    if (cur.tool === "pen" ? cur.pts.length > 2 : Math.hypot(b.x - a.x, b.y - a.y) > 4) shapes.push(cur);
    cur = null; paint();
  });
  const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); shapes.pop(); paint(); } };
  document.addEventListener("keydown", onKey);

  return {
    changed: () => shapes.length > 0,
    toBlob: () => new Promise((ok, err) => { cur = null; paint(); canvas.toBlob((b) => (b ? ok(b) : err(new Error("Could not encode the image"))), "image/png"); }),
    destroy: () => { document.removeEventListener("keydown", onKey); URL.revokeObjectURL(url); },
  };
}

// Styles for the annotate dialog are in plugin-styles.css.
