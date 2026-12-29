// Lists the English texts of the plugins and compares them with the language files.
//   node src/i18n/texts.mjs <source folder> […]          what is missing or no longer used in each *.json
//   node src/i18n/texts.mjs --missing zh <folder> […]    the missing texts as JSON, ready to translate
// {0}, {1} … stand for values that are filled in.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
const here = path.dirname(fileURLToPath(import.meta.url));
const SKIP_DIR = new Set(["node_modules", ".git", "docs", "test", "ignore", "i18n", "txt", "spec", "tlc", "render", "nmr", "src-old"]);
const SKIP_FILE = /(elements|abbrev|formats|formats3d|planexport|cdx|office|pdf|ocr|ocrweights|names|svgmeta|noteexport|smiles|molfile|layout|idcode|timestamp|xlsx|jcamp|NmrPredict|NmrSpectrum|NmrMol|Mol3D|ScriptEngine|utils|i18n)\.ts$/;
const walk = (d) => (fs.statSync(d).isFile() ? [d] : fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (SKIP_DIR.has(e.name) ? [] : walk(path.join(d, e.name))) : /\.tsx?$/.test(e.name) && !SKIP_FILE.test(e.name) ? [path.join(d, e.name)] : [])));
const NOKEY = /^(cls|type|icon|id|style|key|code|href|smiles|cas|formula|mw|src|format|value|view|color|background|display|command|example|query|field|font\w*|border\w*|padding\w*|margin\w*|width|height|position|cursor|align\w*|justify\w*|flex\w*|grid\w*|overflow\w*|gap|transform|transition|boxShadow|opacity|box\w*|max\w*|min\w*|white\w*|text\w+|user\w*|z\w*|top|left|right|bottom|gridTemplateColumns)$/;
const NOCALL = /^(createElementNS|querySelector|querySelectorAll|closest|matches|getPropertyValue|setProperty|setIcon|addIcon|addClass|removeClass|toggleClass|hasClass|setCssStyles|setCssProps|includes|startsWith|endsWith|indexOf|split|join|replace|replaceAll|test|exec|addEventListener|registerEvent|registerDomEvent|on|off|registerExtensions|registerView|require|console\.\w+|log|warn|error|debug|getItem|setItem|removeItem|has|get|localeCompare|parseFromString|getAttribute|removeAttribute|dispatchEvent|createObjectURL|fetch|requestUrl|toLocaleString|toLocaleDateString)$/;
/** Placeholders counted from {0} again, as t() needs them for a part of a longer text. */
const number = (s) => { let i = 0; return s.replace(/\{\d+\}/g, () => `{${i++}}`); };
export function texts(dirs) {
  const out = new Map();
  const put = (s, f) => { s = s.trim(); if (/<\/?[a-z][^>]*>/i.test(s)) { if (!/<(svg|path|rect|circle|line|text|tspan|marker|polygon|defs|\?xml)\b/.test(s)) for (const m of (">" + s + "<").matchAll(/>([^<>]+)</g)) put(number(m[1]), f); return; } if (!/[A-Za-z]{2}/.test(s.replace(/\{\d+\}/g, "")) || (/^[a-z0-9_.:#/=-]+$/.test(s)) || /^(ce|chem|eln|mod|is|svg)-[\w -]+$/.test(s) || /^(https?:|data:|M\d|\.?\/|var\(|rgb|<svg|application\/|image\/|text\/)/.test(s) || /[;{]\s*[a-z-]+:\s*[^ ]/.test(s.replace(/\{\d+\}/g, "")) || (/^[\w-]+( [\w-]+)*$/.test(s) && /\b(ce|chem|mod|eln)-/.test(s))) return; if (!out.has(s)) out.set(s, new Set()); out.get(s).add(path.basename(f)); };
  for (const f of dirs.flatMap(walk)) {
    const sf = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true);
    const visit = (n) => {
      if (ts.isImportDeclaration(n) || ts.isTypeNode(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isCaseClause(n) && false) return;
      if (ts.isPropertyAssignment(n)) { const k = n.name.getText().replace(/['"]/g, ""); if (NOKEY.test(k)) return; visit(n.initializer); return; }
      if (ts.isElementAccessExpression(n)) { visit(n.expression); return; }
      if (ts.isBinaryExpression(n) && /^(===|!==|==|!=|in)$/.test(n.operatorToken.getText())) { [n.left, n.right].forEach((x) => { if (!ts.isStringLiteralLike(x)) visit(x); }); return; }
      if (ts.isCallExpression(n)) { const e = n.expression, c = ts.isPropertyAccessExpression(e) ? e.name.text : e.getText(); visit(e); if (NOCALL.test(c) || NOCALL.test(e.getText())) { n.arguments.forEach((a) => { if (!ts.isStringLiteralLike(a) && !ts.isTemplateExpression(a)) visit(a); }); return; } n.arguments.forEach((a, i) => { if (/^(createEl|createDiv|createSpan|el|htmlEl|svgEl|createElement)$/.test(c) && ts.isStringLiteralLike(a) && /^[a-z]/.test(a.text) && !a.text.includes(". ")) return; visit(a); }); return; }
      if (ts.isStringLiteralLike(n)) { put(n.text, f); return; }
      if (ts.isTemplateExpression(n)) { put(n.head.text + n.templateSpans.map((t, i) => `{${i}}` + t.literal.text).join(""), f); n.templateSpans.forEach((t) => visit(t.expression)); return; }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let a = process.argv.slice(2), only; if (a[0] === "--missing") { only = a[1]; a = a.slice(2); }
  if (!a.length) { console.error("Give the source folder, for example: node src/i18n/texts.mjs src"); process.exit(2); }
  const all = texts(a), ignore = new Set(JSON.parse(fs.readFileSync(path.join(here, "not-text.json"), "utf8")));
  for (const s of ignore) all.delete(s);
  const read = (f) => JSON.parse(fs.readFileSync(path.join(here, f), "utf8")), files = fs.readdirSync(here).filter((x) => /^[a-z]{2}(-[a-z]+)?\.json$/i.test(x));
  if (only) { const d = files.includes(only + ".json") ? read(only + ".json") : {}; console.log(JSON.stringify(Object.fromEntries([...all.keys()].filter((k) => !d[k]).map((k) => [k, ""])), null, 1)); }
  else { let bad = 0; const holes = (s) => new Set(s.match(/\{\d\}|\{\{\w+\}\}/g) ?? []);
    for (const f of files) { const d = read(f), miss = [...all.keys()].filter((k) => !d[k]), wrong = Object.entries(d).filter(([k, v]) => typeof v !== "string" || [...holes(v)].some((h) => !holes(k).has(h)));
      bad += miss.length + wrong.length;
      console.log(`${f}: ${Object.keys(d).length} texts, ${miss.length} missing, ${wrong.length} with a wrong placeholder` + [...miss.slice(0, 20).map((m) => "\n  missing: " + m.slice(0, 100)), ...wrong.slice(0, 20).map(([k]) => "\n  placeholder: " + k.slice(0, 100))].join("")); }
    process.exitCode = bad ? 1 : 0; }
}
