// Fails when a source file other than net.ts goes online or opens a web page by itself.
//   ChemEdit Universal:     node src/plugin/net-check.mjs src
//   ChemEdit with Ketcher:  node universal/plugin/net-check.mjs .
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const NAMES = new Set(["requestUrl", "request", "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "sendBeacon", "importScripts"]);
const SKIP = new Set(["node_modules", ".git", "docs", "test", "tools"]);
const root = process.argv[2] ?? "src", bad = [];
let files = 0;
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
  const p = path.join(d, e.name);
  if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p); continue; }
  if (!/\.tsx?$/.test(e.name) || /\.d\.ts$/.test(e.name) || /[\\/]plugin[\\/]net\.ts$/.test(p)) continue;
  files++;
  const sf = ts.createSourceFile(p, fs.readFileSync(p, "utf8"), ts.ScriptTarget.Latest, true);
  const say = (n, what) => bad.push(`${p}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}  ${what}`);
  const visit = (n) => {
    if (ts.isImportSpecifier(n) && /^(requestUrl|request)$/.test((n.propertyName ?? n.name).text)) say(n, "import of requestUrl");
    if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
      const e = n.expression, name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) && /^(window|globalThis|self|navigator|activeWindow|obsidian)$/.test(e.expression.getText()) ? e.name.text : "";
      if (NAMES.has(name)) say(n, name);
      if (ts.isPropertyAccessExpression(e) && name === "open") say(n, "window.open");
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
} };
walk(root);
if (bad.length) { console.error(`Only plugin/net.ts may go online. Use askOnline() or openOnline():\n  ${bad.join("\n  ")}`); process.exit(1); }
console.log(`Network check: ${files} files, all online access is in plugin/net.ts`);
