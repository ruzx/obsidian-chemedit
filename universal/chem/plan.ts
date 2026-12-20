// Synthesis-plan mind map: parse "A -> B -> C" lines into a graph and lay it out in layers.
//
// Language (all optional, backwards compatible):
//   A -> B                     step                 A -[cond]-> B        step with conditions
//   A ..> B   A --> B          planned (dashed)     A -[cond]..> B
//   A -x> B                    tried, failed        A -[cond]x> B
//   A <=> B   A ⇌ B            equilibrium          A <-[cond]-> B
//   A ==> B   A ⇒ B            retrosynthetic       A -[cond]=> B
//   A -> {B, C, D}             fan-out (also {A, B} -> C)
//   -[smiles:CCN(CC)CC + Et3N, CH2Cl2 @47%]->        reagent structures, conditions, yield badge
//   SMILES|caption {status: done, prio: A, tag: scope, note: "why"}   node attributes
//   note: [[node]] "text"                              note on a node
//   group P1 "Substitution core" {  …lines…  }        group / swimlane (color: …, collapsed: yes inside)
// Cycles are allowed (back edges are drawn as loops).

export type PlanKind = "link" | "smiles" | "text" | "group" | "embed";
export type EdgeKind = "normal" | "dashed" | "failed" | "equil" | "retro";
export interface PlanNode {
  id: string; kind: PlanKind; text: string; alias?: string; order: number;
  /** free attributes: status, prio, tag(s), note, color, … (lower-case keys) */
  attrs: Record<string, string>;
  group?: string;
  /** for collapsed-group summary nodes */
  members?: string[];
}
export interface PlanEdge {
  from: string; to: string; label?: string; back?: boolean; kind: EdgeKind;
  /** derived from kind; kept for older callers */
  dashed?: boolean;
  yield?: string; reagents?: string[];
  /** index in the source graph (display copies) */
  src?: number;
}
export interface PlanGroup { id: string; title: string; color?: string; collapsed?: boolean; order: number }
export interface PlanGraph {
  nodes: Map<string, PlanNode>; edges: PlanEdge[]; errors: string[];
  pos: Map<string, { x: number; y: number }>; comments: string[];
  groups: Map<string, PlanGroup>;
}

// order matters: longer / labelled forms first
// labels may contain one level of [...] (bracket atoms in reagent SMILES: smiles:[Na+].[S-]c1ccccc1)
const LAB = String.raw`((?:[^\[\]]|\[[^\[\]]*\])*)`;
const ARROW = new RegExp(String.raw`\s*(?:<-\[` + LAB + String.raw`\]->|-\[` + LAB + String.raw`\](->|\.\.>|x>|=>)|<=>|⇌|-x>|==>|⇒|-->|->|→|=>|\.\.>)\s*`, "g");
const SMILES_CHARS = /^[A-Za-z0-9@+\-[\]()=#$%./\\:*]+$/;

/** Heuristic SMILES test (a real parse is done by the caller via `isSmiles`). */
export function smilesLike(t: string): boolean {
  if (!t || /\s/.test(t) || !SMILES_CHARS.test(t) || /^\d+$/.test(t)) return false;
  return /[\d()=#[\]@]/.test(t) || /^(?:Cl|Br|[BCNOSPFI])+$/.test(t);
}

// ------------------------------------------------------------------ status vocabulary

export const STATUS_ORDER = ["idea", "planned", "running", "done", "failed", "onhold"] as const;
export type PlanStatus = typeof STATUS_ORDER[number];
const STATUS_ALIASES: Record<string, PlanStatus> = {
  idea: "idea", maybe: "idea", "?": "idea", proposed: "idea",
  planned: "planned", plan: "planned", todo: "planned", "to do": "planned", next: "planned", queued: "planned",
  running: "running", ongoing: "running", inprogress: "running", "in progress": "running", active: "running", workup: "running", "work-up": "running", purification: "running", wip: "running",
  done: "done", completed: "done", complete: "done", ok: "done", success: "done", finished: "done", isolated: "done", "✓": "done",
  failed: "failed", fail: "failed", "no reaction": "failed", nr: "failed", dead: "failed", "✗": "failed", x: "failed",
  onhold: "onhold", "on hold": "onhold", hold: "onhold", paused: "onhold", parked: "onhold", cancelled: "onhold", canceled: "onhold",
};
/** Map any status word (ELN or free text) to the plan vocabulary. */
export function normStatus(s: string | undefined | null): PlanStatus | undefined {
  if (!s) return undefined;
  const k = s.toLowerCase().trim();
  return STATUS_ALIASES[k] ?? STATUS_ALIASES[k.replace(/[\s_-]+/g, "")] ?? undefined;
}
export const STATUS_LABEL: Record<PlanStatus, string> = { idea: "Idea", planned: "Planned", running: "Running", done: "Done", failed: "Failed", onhold: "On hold" };

// ------------------------------------------------------------------ small parsers

/** Split at top-level separators (outside [], (), {}, quotes). */
function splitTop(s: string, seps: string): string[] {
  const out: string[] = []; let depth = 0, q = false, cur = "";
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (!q) { if ("[({".includes(ch)) depth++; else if ("])}".includes(ch)) depth--; }
    if (!q && depth === 0 && seps.includes(ch)) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}

/** `{status: done, prio: A, note: "text"}` → record (keys lower-cased; `tags` → `tag`). */
export function parseAttrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of splitTop(s, ",;")) {
    const m = /^([A-Za-z_][\w-]*)\s*[:=]\s*(.*)$/.exec(part);
    if (!m) continue;
    let k = m[1].toLowerCase(); const v = m[2].trim().replace(/^"(.*)"$/, "$1");
    if (k === "tags") k = "tag";
    if (k === "priority") k = "prio";
    out[k] = v;
  }
  return out;
}
const ATTR_SUFFIX = /\s+\{\s*([A-Za-z_][\w-]*\s*[:=][^{}]*)\}\s*$/;

/** Pull reagent structures (`smiles:…`) and a yield badge (`@47%`) out of an arrow label. */
export function parseEdgeLabel(raw: string | undefined): { label?: string; reagents?: string[]; yield?: string } {
  if (!raw) return {};
  let s = raw;
  const reagents: string[] = [];
  s = s.replace(/(?:^|\s|\+)smiles:(\S+?)(?=[\s,;]|$)/gi, (_m: string, x: string) => { reagents.push(x); return " "; });
  let y: string | undefined;
  s = s.replace(/(?:^|\s)@\s*([<>≥≤~]?\s*\d+(?:[.,]\d+)?\s*%?|[^\s,;]+)/, (_m: string, x: string) => { y = x.replace(/\s+/g, ""); return " "; });
  const label = s.replace(/^[\s,;+]+|[\s,;+]+$/g, "").replace(/\s{2,}/g, " ").replace(/\s*\+\s*(?=[,;]|$)/g, "");
  return { ...(label ? { label } : {}), ...(reagents.length ? { reagents } : {}), ...(y ? { yield: y } : {}) };
}

function arrowKind(m: RegExpExecArray): { kind: EdgeKind; raw?: string } {
  if (m[1] !== undefined) return { kind: "equil", raw: m[1] };
  if (m[2] !== undefined) return { kind: m[3] === "..>" ? "dashed" : m[3] === "x>" ? "failed" : m[3] === "=>" ? "retro" : "normal", raw: m[2] };
  const a = m[0].trim();
  if (a === "<=>" || a === "⇌") return { kind: "equil" };
  if (a === "-x>") return { kind: "failed" };
  if (a === "==>" || a === "⇒") return { kind: "retro" };
  if (a === "-->" || a === "..>") return { kind: "dashed" };
  return { kind: "normal" };
}

// ------------------------------------------------------------------ parse

export function parsePlan(lines: string[], isSmiles: (t: string) => boolean = smilesLike): PlanGraph {
  const nodes = new Map<string, PlanNode>();
  const edges: PlanEdge[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  const pos = new Map<string, { x: number; y: number }>();
  const comments: string[] = [];
  const groups = new Map<string, PlanGroup>();
  let curGroup: PlanGroup | null = null;

  const tokenId = (raw: string): { id: string; kind: PlanKind; text: string; alias?: string; attrs: Record<string, string> } | null => {
    let t = raw.trim();
    if (!t) return null;
    let attrs: Record<string, string> = {};
    const am = ATTR_SUFFIX.exec(t);
    if (am) { attrs = parseAttrs(am[1]); t = t.slice(0, am.index).trim(); }
    let kind: PlanKind = "text", text = t, alias: string | undefined;
    const link = /^(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]$/.exec(t);
    // ![[file.png|300]], ![[scheme.cdxml|caption]] embed the file; [[note]] links an experiment
    if (link) { kind = link[1] ? "embed" : "link"; text = link[2].trim(); alias = link[3]?.trim(); }
    else if (/^".*"$/.test(t)) text = t.slice(1, -1);
    else if (/^smiles:/i.test(t)) { kind = "smiles"; const b = t.replace(/^smiles:\s*/i, ""), i = b.indexOf("|"); text = i >= 0 ? b.slice(0, i).trim() : b; alias = i >= 0 ? b.slice(i + 1).trim() || undefined : undefined; }
    else if (smilesLike(t) && isSmiles(t)) kind = "smiles";
    else if (t.includes("|")) {
      // SMILES with a caption:  CCO|Ethanol
      const i = t.indexOf("|"), sm = t.slice(0, i).trim(), cap = t.slice(i + 1).trim();
      if (sm && smilesLike(sm) && isSmiles(sm)) { kind = "smiles"; text = sm; alias = cap || undefined; }
    }
    if (!text) return null;
    return { id: kind + ":" + (kind === "link" || kind === "embed" ? text.toLowerCase() : text), kind, text, alias, attrs };
  };
  const node = (raw: string): string | null => {
    const t = tokenId(raw);
    if (!t) return null;
    let n = nodes.get(t.id);
    if (!n) { n = { id: t.id, kind: t.kind, text: t.text, alias: t.alias, order: nodes.size, attrs: {} }; nodes.set(t.id, n); }
    else if (t.alias && !n.alias) n.alias = t.alias;
    for (const [k, v] of Object.entries(t.attrs)) if (k === "group") { if (!n.group) n.group = v; } else n.attrs[k] = v;
    if (curGroup && !n.group) n.group = curGroup.id;
    return t.id;
  };
  /** a part may be a fan-out list {A, B, C} */
  const partIds = (p: string): Array<string | null> => {
    const t = p.trim();
    if (/^\{[\s\S]*\}$/.test(t) && !/^\{\s*[A-Za-z_][\w-]*\s*[:=]/.test(t)) return splitTop(t.slice(1, -1), ",;").map(node);
    return [node(t)];
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    const pm = /^%%\s*@(.+?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$/.exec(trimmed);
    if (pm) { const t = tokenId(pm[1]); if (t) pos.set(t.id, { x: +pm[2], y: +pm[3] }); continue; }
    if (/^(#|\/\/)/.test(trimmed)) { comments.push(trimmed); continue; }
    const line = raw.replace(/\s+%%.*$/, "").trim();
    if (!line || /^%%/.test(line)) continue;
    // groups
    const gm = /^group\b\s*(?:([^\s"{]+)\s*)?(?:"([^"]*)"\s*)?\{\s*$/i.exec(line);
    if (gm) {
      const id = gm[1] ?? (gm[2] ?? `G${groups.size + 1}`).toLowerCase().replace(/[^\w]+/g, "-").replace(/^-|-$/g, "");
      curGroup = groups.get(id) ?? { id, title: gm[2] ?? gm[1] ?? id, order: groups.size };
      if (gm[2]) curGroup.title = gm[2];
      groups.set(id, curGroup);
      continue;
    }
    if (line === "}") { if (curGroup) curGroup = null; else errors.push("Unmatched }"); continue; }
    if (curGroup) {
      const gopt = /^(color|colour|collapsed|title)\s*:\s*(.*)$/i.exec(line);
      if (gopt) {
        const k = gopt[1].toLowerCase(), v = gopt[2].trim().replace(/^"(.*)"$/, "$1");
        if (k === "title") curGroup.title = v; else if (k === "collapsed") curGroup.collapsed = /^(yes|true|on|1)$/i.test(v); else curGroup.color = v;
        continue;
      }
    }
    // notes
    const nm = /^note\s*:\s*(.+?)\s+"([^"]*)"\s*$/i.exec(line);
    if (nm) { const id = node(nm[1]); if (id) nodes.get(id)!.attrs.note = nm[2]; continue; }
    // routes
    const parts: string[] = []; const arrows: Array<{ kind: EdgeKind; raw?: string }> = [];
    let last = 0; let m: RegExpExecArray | null;
    ARROW.lastIndex = 0;
    while ((m = ARROW.exec(line))) { parts.push(line.slice(last, m.index)); arrows.push(arrowKind(m)); last = m.index + m[0].length; }
    parts.push(line.slice(last));
    const ids = parts.map(partIds);
    if (ids.length === 1) { if (!ids[0].length || ids[0].some((x) => !x)) errors.push(`Cannot read “${line}”`); continue; }
    for (let i = 0; i + 1 < ids.length; i++) {
      const lab = parseEdgeLabel(arrows[i].raw);
      for (const a of ids[i]) for (const b of ids[i + 1]) {
        if (!a || !b) { errors.push(`Missing node in “${line}”`); continue; }
        const key = a + "→" + b;
        if (a === b || seen.has(key)) continue;
        seen.add(key);
        edges.push({ from: a, to: b, kind: arrows[i].kind, dashed: arrows[i].kind === "dashed", ...lab });
      }
    }
  }
  if (curGroup) errors.push(`Group “${curGroup.title}” is missing its closing }`);
  for (const k of [...pos.keys()]) if (!nodes.has(k)) pos.delete(k);
  for (const n of nodes.values()) if (n.group && !groups.has(n.group)) groups.set(n.group, { id: n.group, title: n.group, order: groups.size });
  return { nodes, edges, errors, pos, comments, groups };
}

// ------------------------------------------------------------------ serialise

const OPT_KEYS = /^(path|folder|title|height|direction|layout|rank|columns|legend|filter|edges|density|structures|notes|note|group|color|collapsed)\s*:/i;
/** The text token that parses back to this node. */
export function nodeToken(n: { kind: PlanKind; text: string; alias?: string }): string {
  if (n.kind === "link") return `[[${n.text}${n.alias ? "|" + n.alias : ""}]]`;
  if (n.kind === "embed") return `![[${n.text}${n.alias ? "|" + n.alias : ""}]]`;
  if (n.kind === "smiles") return (smilesLike(n.text) ? n.text : "smiles:" + n.text) + (n.alias ? "|" + n.alias.replace(/->|→|=>|\.\.>|<=>|⇌|-x>/g, "→") : "");
  const t = n.text.replace(/"/g, "'");
  return /->|→|=>|\.\.>|<=>|⇌|-x>|-\[|^\[\[|^%%|^#|^\/\/|^\{|\s\{|^group\b|^}$/.test(t) || OPT_KEYS.test(t) || smilesLike(t) || /^smiles:/i.test(t) || t.includes("|") ? `"${t}"` : t;
}

const attrText = (a: Record<string, string>) => {
  const ks = Object.keys(a).filter((k) => a[k] !== undefined && a[k] !== "");
  if (!ks.length) return "";
  return " {" + ks.map((k) => `${k}: ${/[,;{}:"]/.test(a[k]) || /^\s|\s$/.test(a[k]) ? `"${a[k].replace(/"/g, "'")}"` : a[k]}`).join(", ") + "}";
};

export function edgeArrow(e: Pick<PlanEdge, "kind" | "label" | "reagents" | "yield">): string {
  const lab = [...(e.reagents ?? []).map((s) => "smiles:" + s), e.label?.replace(/\n/g, " ").replace(/\[([^\[\]]*)\]|[\[\]]/g, (m: string, inner?: string) => inner !== undefined ? m : " ")].filter(Boolean).join(" + ") + (e.yield ? ` @${e.yield}` : "");
  const L = lab.trim();
  switch (e.kind) {
    case "dashed": return L ? ` -[${L}]..> ` : " ..> ";
    case "failed": return L ? ` -[${L}]x> ` : " -x> ";
    case "equil": return L ? ` <-[${L}]-> ` : " <=> ";
    case "retro": return L ? ` -[${L}]=> ` : " ==> ";
    default: return L ? ` -[${L}]-> ` : " -> ";
  }
}

/** Serialise a plan back to block text: options, comments, groups (with their routes), routes, lone nodes, positions. */
export function serializePlan(g: PlanGraph, opts: Record<string, string>, optKeys: string[] = ["path", "title", "height", "layout", "rank", "legend", "filter", "edges", "density", "structures", "notes"]): string {
  const out: string[] = [];
  for (const k of optKeys) if (opts[k]) out.push(`${k}: ${opts[k]}`);
  out.push(...g.comments);
  // aliases and attributes are written at the first mention; later mentions use the bare token
  const named = new Set<string>();
  const tok = (id: string) => {
    const n = g.nodes.get(id)!;
    if (named.has(id)) return nodeToken({ ...n, alias: n.kind === "link" || n.kind === "embed" ? n.alias : undefined });
    named.add(id);
    return nodeToken(n) + attrText(n.attrs);
  };
  const chains = (edges: PlanEdge[], members: string[], indent = "") => {
    const lines: string[] = [];
    const outs = new Map<string, PlanEdge[]>(), ins = new Map<string, number>();
    for (const e of edges) { (outs.get(e.from) ?? outs.set(e.from, []).get(e.from)!).push(e); ins.set(e.to, (ins.get(e.to) ?? 0) + 1); }
    const used = new Set<PlanEdge>();
    // fan-outs: same source + identical arrow onto ≥2 leaf targets → A -[…]-> {B, C, D}
    const fans = new Map<string, PlanEdge[][]>();
    for (const [from, es] of outs) {
      const byArrow = new Map<string, PlanEdge[]>();
      for (const e of es) if (ins.get(e.to) === 1 && !(outs.get(e.to)?.length)) (byArrow.get(edgeArrow(e)) ?? byArrow.set(edgeArrow(e), []).get(edgeArrow(e))!).push(e);
      for (const fan of byArrow.values()) if (fan.length >= 2) { fan.forEach((e) => used.add(e)); (fans.get(from) ?? fans.set(from, []).get(from)!).push(fan); }
    }
    const emitFans = (from: string) => { for (const fan of fans.get(from) ?? []) lines.push(indent + tok(from) + edgeArrow(fan[0]) + "{" + fan.map((e) => tok(e.to)).join(", ") + "}"); fans.delete(from); };
    const order = [...new Set([...members, ...edges.flatMap((e) => [e.from, e.to])])].sort((a, b) => (ins.get(a) ? 1 : 0) - (ins.get(b) ? 1 : 0) || g.nodes.get(a)!.order - g.nodes.get(b)!.order);
    for (const start of order) for (const e0 of [...(outs.get(start) ?? []), null]) {
      if (!e0) { emitFans(start); continue; }
      if (used.has(e0)) continue;
      let line = tok(start), e: PlanEdge | undefined = e0;
      while (e && !used.has(e)) {
        used.add(e);
        line += edgeArrow(e) + tok(e.to);
        const nx: PlanEdge[] = (outs.get(e.to) ?? []).filter((x) => !used.has(x));
        e = ins.get(e.to) === 1 && nx.length === 1 ? nx[0] : undefined;
      }
      lines.push(indent + line);
      emitFans(start);
    }
    for (const id of members) if (!named.has(id)) lines.push(indent + tok(id));
    return lines;
  };
  const inGroup = (id: string) => g.nodes.get(id)?.group;
  const handled = new Set<PlanEdge>();
  for (const gr of [...g.groups.values()].sort((a, b) => a.order - b.order)) {
    const members = [...g.nodes.values()].filter((n) => n.group === gr.id).sort((a, b) => a.order - b.order).map((n) => n.id);
    if (!members.length) continue;
    const head = /^[\w.-]+$/.test(gr.id) ? `${gr.id} ` : "";
    out.push(`group ${head}"${gr.title.replace(/"/g, "'")}" {`);
    if (gr.color) out.push(`  color: ${gr.color}`);
    if (gr.collapsed) out.push(`  collapsed: yes`);
    const internal = g.edges.filter((e) => inGroup(e.from) === gr.id && inGroup(e.to) === gr.id);
    internal.forEach((e) => handled.add(e));
    out.push(...chains(internal, members, "  "));
    out.push("}");
  }
  const rest = g.edges.filter((e) => !handled.has(e));
  out.push(...chains(rest, [...g.nodes.values()].filter((n) => !n.group).map((n) => n.id)));
  for (const [id, p] of g.pos) if (g.nodes.has(id)) out.push(`%% @${nodeToken({ ...g.nodes.get(id)!, alias: undefined })} ${Math.round(p.x)} ${Math.round(p.y)}`);
  return out.join("\n");
}

// ------------------------------------------------------------------ view transforms (filter, collapse)

/** `prio=A,B; status=done` → predicate. Keys: status, prio, tag, group, kind, or any attribute. */
export function makeFilter(expr: string | undefined): ((n: PlanNode) => boolean) | null {
  if (!expr?.trim()) return null;
  const conds = splitTop(expr, ";&").map((c) => /^\s*([\w-]+)\s*(!?=)\s*(.+)$/.exec(c)).filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ k: m[1].toLowerCase(), neg: m[2] === "!=", vs: m[3].split(/[,|]/).map((v) => v.trim().toLowerCase()).filter(Boolean) }));
  if (!conds.length) return null;
  return (n) => conds.every(({ k, neg, vs }) => {
    let have: string[];
    if (k === "status") have = [normStatus(n.attrs.status) ?? ""];
    else if (k === "group") have = [n.group ?? ""];
    else if (k === "kind") have = [n.kind];
    else if (k === "tag" || k === "tags") have = (n.attrs.tag ?? "").split(/[,\s]+/);
    else have = [n.attrs[k === "priority" ? "prio" : k] ?? ""];
    const hit = have.some((h) => vs.includes(h.toLowerCase()) || vs.includes(normStatus(h) ?? "\u0000"));
    return neg ? !hit : hit;
  });
}

/** A display copy of the graph with hidden nodes removed and collapsed groups folded into one summary node each. */
export function viewGraph(g: PlanGraph, o: { collapsed?: Set<string>; filter?: (n: PlanNode) => boolean } = {}): PlanGraph {
  const nodes = new Map<string, PlanNode>();
  const remap = new Map<string, string>();
  for (const n of g.nodes.values()) {
    if (o.filter && !o.filter(n)) continue;
    if (n.group && o.collapsed?.has(n.group)) {
      const gid = "group:" + n.group, gr = g.groups.get(n.group)!;
      let s = nodes.get(gid);
      if (!s) { s = { id: gid, kind: "group", text: gr.title, order: n.order, attrs: {}, group: n.group, members: [] }; nodes.set(gid, s); }
      s.members!.push(n.id);
      remap.set(n.id, gid);
    } else { nodes.set(n.id, { ...n, attrs: { ...n.attrs } }); remap.set(n.id, n.id); }
  }
  const edges: PlanEdge[] = []; const seen = new Set<string>();
  g.edges.forEach((e, src) => {
    const a = remap.get(e.from), b = remap.get(e.to);
    if (!a || !b || a === b) return;
    const key = a + "→" + b;
    if (seen.has(key) && (a.startsWith("group:") || b.startsWith("group:"))) return;
    seen.add(key);
    edges.push({ ...e, src, from: a, to: b, back: undefined, ...(a !== e.from || b !== e.to ? { label: undefined, reagents: undefined, yield: undefined } : {}) });
  });
  const pos = new Map([...g.pos].filter(([k]) => nodes.has(k)));
  return { nodes, edges, errors: g.errors, pos, comments: g.comments, groups: g.groups };
}

// ------------------------------------------------------------------ reaction SMILES

/** Reaction SMILES for the step that makes `target`: all forward inputs (not failed) >> target. */
export function stepReactionSmiles(g: PlanGraph, target: string, smilesOf: (n: PlanNode) => string | undefined): string | null {
  const prod = smilesOf(g.nodes.get(target)!);
  if (!prod) return null;
  const ins = g.edges.filter((e) => e.to === target && e.kind !== "failed" && !e.back);
  const reac = [...new Set(ins.map((e) => smilesOf(g.nodes.get(e.from)!)).filter((s): s is string => !!s))];
  if (!reac.length) return null;
  const agents = [...new Set(ins.flatMap((e) => e.reagents ?? []))];
  return `${reac.join(".")}>${agents.join(".")}>${prod}`;
}

/** All steps leading to `target` (ancestors, topological order), one reaction per entry. */
export function routeReactionSmiles(g: PlanGraph, target: string, smilesOf: (n: PlanNode) => string | undefined, nameOf: (n: PlanNode) => string = (n) => n.alias ?? n.text): Array<{ rxn: string; name: string; label?: string }> {
  const anc = new Set<string>([target]);
  const stack = [target];
  while (stack.length) { const u = stack.pop()!; for (const e of g.edges) if (e.to === u && e.kind !== "failed" && !e.back && !anc.has(e.from)) { anc.add(e.from); stack.push(e.from); } }
  // topological order (Kahn) inside the ancestor set
  const indeg = new Map([...anc].map((i) => [i, 0]));
  for (const e of g.edges) if (anc.has(e.from) && anc.has(e.to) && e.kind !== "failed" && !e.back) indeg.set(e.to, indeg.get(e.to)! + 1);
  const q = [...anc].filter((i) => !indeg.get(i)).sort((a, b) => g.nodes.get(a)!.order - g.nodes.get(b)!.order);
  const order: string[] = [];
  while (q.length) { const u = q.shift()!; order.push(u); for (const e of g.edges) if (e.from === u && anc.has(e.to) && e.kind !== "failed" && !e.back) { indeg.set(e.to, indeg.get(e.to)! - 1); if (!indeg.get(e.to)) q.push(e.to); } }
  const out: Array<{ rxn: string; name: string; label?: string }> = [];
  for (const id of order) {
    const r = stepReactionSmiles(g, id, smilesOf);
    if (!r) continue;
    const labels = g.edges.filter((e) => e.to === id && e.label && e.kind !== "failed").map((e) => e.label!);
    out.push({ rxn: r, name: nameOf(g.nodes.get(id)!), label: labels.join("; ") || undefined });
  }
  return out;
}

// ------------------------------------------------------------------ layout

export interface PlanBand { group?: string; ids: string[]; rows: number; layers: number }
export interface PlanLayout {
  pos: Map<string, { layer: number; row: number; comp: number }>;
  layers: number;
  /** bands: one per group (swimlanes) or per connected component when there are no groups */
  comps: PlanBand[];
  /** column headers when ranked (`rank: prio`) */
  columns?: string[];
  /** bend points (in layout slots) for arrows that span several columns, by edge index */
  bends?: Map<number, Array<{ layer: number; row: number; comp: number }>>;
}

const naturalCmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Layered layout: DFS back-edge removal → longest-path (or attribute-ranked) layers → barycentre ordering; bands stacked. */
export function layoutPlan(g: PlanGraph, opt: { rank?: string } = {}): PlanLayout {
  const ids = [...g.nodes.keys()];
  const out = new Map<string, string[]>(), inn = new Map<string, string[]>();
  ids.forEach((i) => { out.set(i, []); inn.set(i, []); });
  for (const e of g.edges) e.back = false;
  // back edges by DFS in declaration order
  const state = new Map<string, number>();
  const dfs = (u: string) => {
    state.set(u, 1);
    for (const e of g.edges) if (e.from === u) {
      const s = state.get(e.to) ?? 0;
      if (s === 1) e.back = true;
      else if (s === 0) dfs(e.to);
    }
    state.set(u, 2);
  };
  const indeg = new Map(ids.map((i) => [i, 0]));
  for (const e of g.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  for (const i of ids) if (!indeg.get(i) && !state.get(i)) dfs(i);
  for (const i of ids) if (!state.get(i)) dfs(i);
  for (const e of g.edges) if (!e.back) { out.get(e.from)!.push(e.to); inn.get(e.to)!.push(e.from); }
  const layer = new Map<string, number>();
  let columns: string[] | undefined;
  const rankKey = opt.rank?.toLowerCase().trim();
  if (rankKey) {
    // columns by attribute value (e.g. prio, day, status); unranked nodes follow their predecessors
    const val = (n: PlanNode) => rankKey === "status" ? normStatus(n.attrs.status) : rankKey === "group" ? n.group : n.attrs[rankKey === "priority" ? "prio" : rankKey];
    let vals = [...new Set([...g.nodes.values()].map(val).filter((v): v is string => !!v))];
    vals = rankKey === "status" ? vals.sort((a, b) => STATUS_ORDER.indexOf(a as PlanStatus) - STATUS_ORDER.indexOf(b as PlanStatus))
      : rankKey === "group" ? vals.sort((a, b) => (g.groups.get(a)?.order ?? 0) - (g.groups.get(b)?.order ?? 0))
      // priorities and numbers sort naturally (A < B, P1 < P2, 2 < 10); anything else keeps the order it is first written in (Mon, Tue, …)
      : rankKey === "prio" || rankKey === "priority" || vals.every((v) => /^[A-Za-z]{0,2}\s*\d+(\.\d+)?$|^[A-Z]$/i.test(v)) ? vals.sort(naturalCmp) : vals;
    const unrankedRoot = [...g.nodes.values()].some((n) => !val(n) && !inn.get(n.id)!.some((p) => val(g.nodes.get(p)!)));
    const off = unrankedRoot ? 1 : 0;
    const visit = (u: string): number => {
      if (layer.has(u)) return layer.get(u)!;
      const v = val(g.nodes.get(u)!);
      layer.set(u, 0);
      const l = v ? vals.indexOf(v) + off : Math.max(0, ...inn.get(u)!.map((p) => visit(p)));
      layer.set(u, l);
      return l;
    };
    ids.forEach(visit);
    columns = [...(off ? [""] : []), ...vals.map((v) => rankKey === "status" ? STATUS_LABEL[v as PlanStatus] : rankKey === "group" ? g.groups.get(v)?.title ?? v : v)];
  } else {
    const visit = (u: string): number => {
      if (layer.has(u)) return layer.get(u)!;
      layer.set(u, 0);
      const l = Math.max(0, ...inn.get(u)!.map((p) => visit(p) + 1));
      layer.set(u, l);
      return l;
    };
    ids.forEach(visit);
    // pull sources right next to their first child (avoids long dangling edges)
    for (const u of ids) if (!inn.get(u)!.length && out.get(u)!.length) layer.set(u, Math.max(0, Math.min(...out.get(u)!.map((v) => layer.get(v)!)) - 1));
  }
  // bands: groups (ungrouped first) or connected components
  const bands: Array<{ group?: string; ids: string[] }> = [];
  if (g.groups.size && [...g.nodes.values()].some((n) => n.group)) {
    const ung = ids.filter((i) => !g.nodes.get(i)!.group);
    for (const gr of [...g.groups.values()].sort((a, b) => a.order - b.order)) {
      const m = ids.filter((i) => g.nodes.get(i)!.group === gr.id);
      if (m.length) bands.push({ group: gr.id, ids: m });
    }
    if (ung.length) {
      // ungrouped nodes go next to the groups they connect to (before them if they feed in, after if they follow)
      const idx = new Map(bands.map((b, k) => [b.group!, k]));
      const ungSet = new Set(ung);
      let sum = 0, n = 0;
      for (const e of g.edges) {
        if (ungSet.has(e.from) && !ungSet.has(e.to)) { sum += idx.get(g.nodes.get(e.to)!.group!)! - 0.5; n++; }
        else if (ungSet.has(e.to) && !ungSet.has(e.from)) { sum += idx.get(g.nodes.get(e.from)!.group!)! + 0.5; n++; }
      }
      const at = n ? Math.max(0, Math.min(bands.length, Math.round(sum / n + 0.01))) : 0;
      bands.splice(at, 0, { ids: ung });
    }
  } else {
    const comp = new Map<string, number>();
    let nc = 0;
    for (const s of ids) {
      if (comp.has(s)) continue;
      const st = [s]; comp.set(s, nc);
      while (st.length) { const u = st.pop()!; for (const v of [...out.get(u)!, ...inn.get(u)!, ...g.edges.filter((e) => e.back && (e.from === u || e.to === u)).map((e) => (e.from === u ? e.to : e.from))]) if (!comp.has(v)) { comp.set(v, nc); st.push(v); } }
      nc++;
    }
    for (let c = 0; c < nc; c++) bands.push({ ids: ids.filter((i) => comp.get(i) === c) });
  }
  const maxL = Math.max(0, ...ids.map((i) => layer.get(i)!)) + 1;
  // long arrows (spanning several columns) get a virtual node in every column they cross, so the ordering
  // keeps them clear of real nodes and they can be routed through those slots (Sugiyama "dummy nodes")
  const oo = new Map([...out].map(([k, v]) => [k, [...v]])), ii = new Map([...inn].map(([k, v]) => [k, [...v]]));
  const order = new Map(ids.map((i) => [i, g.nodes.get(i)!.order]));
  const via = new Map<number, string[]>();
  const bandOf = new Map<string, number>();
  bands.forEach((b, k) => b.ids.forEach((i) => bandOf.set(i, k)));
  g.edges.forEach((e, ei) => {
    if (e.back) return;
    const la = layer.get(e.from)!, lb = layer.get(e.to)!;
    if (lb - la < 2) return;
    const chain: string[] = [];
    let prev = e.from;
    oo.set(e.from, oo.get(e.from)!.filter((x) => x !== e.to));
    ii.set(e.to, ii.get(e.to)!.filter((x) => x !== e.from));
    for (let l = la + 1; l < lb; l++) {
      const d = `~${ei}~${l}`;
      layer.set(d, l); order.set(d, (order.get(e.from) ?? 0) + 0.5);
      oo.set(d, []); ii.set(d, [prev]); oo.get(prev)!.push(d);
      bands[bandOf.get(e.from) ?? 0].ids.push(d);
      chain.push(d); prev = d;
    }
    oo.get(prev)!.push(e.to); ii.get(e.to)!.push(prev);
    via.set(ei, chain);
  });
  const pos = new Map<string, { layer: number; row: number; comp: number }>();
  const comps: PlanBand[] = [];
  bands.forEach((band, c) => {
    const cid = band.ids;
    const L = Math.max(...cid.map((i) => layer.get(i)!)) + 1;
    const rows: string[][] = Array.from({ length: maxL }, () => []);
    for (const i of cid) rows[layer.get(i)!].push(i);
    const ord = new Map<string, number>();
    rows.forEach((r) => r.sort((a, b) => order.get(a)! - order.get(b)!).forEach((i, k) => ord.set(i, k)));
    const inBand = new Set(cid);
    const nbs = (i: string, m: Map<string, string[]>) => m.get(i)!.filter((x) => inBand.has(x));
    const bary = (i: string, nb: string[]) => (nb.length ? nb.reduce((s, x) => s + ord.get(x)!, 0) / nb.length : ord.get(i)!);
    for (let sweep = 0; sweep < 6; sweep++) {
      const down = sweep % 2 === 0;
      const seq = down ? [...rows.keys()] : [...rows.keys()].reverse();
      for (const l of seq) {
        rows[l].sort((a, b) => bary(a, down ? nbs(a, ii) : nbs(a, oo)) - bary(b, down ? nbs(b, ii) : nbs(b, oo)) || ord.get(a)! - ord.get(b)!);
        rows[l].forEach((i, k) => ord.set(i, k));
      }
    }
    const W = Math.max(...rows.map((r) => r.length));
    rows.forEach((r, l) => {
      const want = r.map((i) => { const p = nbs(i, ii).filter((x) => pos.has(x)); return p.length ? p.reduce((s, x) => s + pos.get(x)!.row, 0) / p.length : (W - r.length) / 2 + ord.get(i)!; });
      let prev = -1;
      r.forEach((i, k) => { const row = Math.max(prev + 1, Math.round(want[k] * 2) / 2); prev = row; pos.set(i, { layer: l, row, comp: c }); });
    });
    const r0 = Math.min(...cid.map((i) => pos.get(i)!.row));
    for (const i of cid) pos.get(i)!.row -= r0;
    const rowsN = Math.max(...cid.map((i) => pos.get(i)!.row)) + 1;
    comps.push({ group: band.group, ids: cid.filter((i) => !i.startsWith("~")), rows: rowsN, layers: L });
  });
  // virtual nodes are not part of the result: return them as bend points per arrow
  const bends = new Map<number, Array<{ layer: number; row: number; comp: number }>>();
  for (const [ei, chain] of via) bends.set(ei, chain.map((d) => pos.get(d)!));
  for (const k of [...pos.keys()]) if (k.startsWith("~")) pos.delete(k);
  return { pos, layers: maxL, comps, columns, bends };
}
