// Languages for both ChemEdit plugins. The source stays in English: while esbuild bundles the plugin, every place that
// puts text on the screen (createEl({ text }), setText, new Notice, menu titles, tooltips …) is wrapped in t(), which looks the
// finished text up in <code>.json. Notes, files and data never pass through t().
//   used by esbuild.config.mjs;  see README.md in this folder
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const TEXT = new Set(["text", "title", "placeholder", "aria-label", "alt", "data-tooltip"]);
const FIRST = new Set(["setText", "appendText", "setTitle", "setTooltip", "setName", "setDesc", "setPlaceholder", "setButtonText", "setWarningText"]);
const MAKE = new Set(["createEl", "createDiv", "createSpan"]);
const ASSIGN = new Set(["textContent", "innerText", "title", "placeholder", "ariaLabel"]);
/** `d.title = …` on these names changes data, not the screen. */
const DATA = /^(d|x|gr|curGroup|s|spec|data|this|m|r|c\.data|this\.data)$/;

/** Source code with t() around everything that is shown. Lines keep their numbers. */
export function wrapTexts(code, file, runtime) {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const ins = []; // [position, text]
  const wrap = (n, f = "__t") => { if (ts.isNumericLiteral(n) || n.kind === ts.SyntaxKind.NullKeyword || (ts.isStringLiteralLike(n) && !/[A-Za-z]{2}/.test(n.text))) return; ins.push([n.getStart(), f + "("], [n.end, ")"]); };
  const inProc = /procview\.ts$|(^|[\\/])main\.ts$/.test(file); // procview: its text box is read back into the note; main: writes files
  const key = (p) => (ts.isStringLiteralLike(p.name) || ts.isIdentifier(p.name) ? p.name.text : "");
  const object = (o) => { for (const p of o.properties) {
    if (ts.isShorthandPropertyAssignment(p) && TEXT.has(p.name.text)) ins.push([p.end, `: __t(${p.name.text})`]);
    else if (ts.isPropertyAssignment(p)) { if (TEXT.has(key(p))) wrap(p.initializer); else if (key(p) === "attr" && ts.isObjectLiteralExpression(p.initializer)) object(p.initializer); }
  } };
  const visit = (n) => {
    if (ts.isCallExpression(n)) {
      const e = n.expression, name = ts.isPropertyAccessExpression(e) ? e.name.text : ts.isIdentifier(e) ? e.text : "", a = n.arguments;
      if (MAKE.has(name)) a.forEach((x) => { if (ts.isObjectLiteralExpression(x)) object(x); });
      else if (FIRST.has(name) && a.length === 1) wrap(a[0]);
      else if (name === "addOption" && a.length === 2) wrap(a[1]);
      else if (name === "addOptions" && a.length === 1) wrap(a[0], "__o");
      else if (name === "addRibbonIcon" && a.length > 1) wrap(a[1]);
      else if (/^(setHtml|appendHtml|appendRich)$/.test(name) && a.length === 2) wrap(a[1], "__h");
      else if (name === "append" && /editor\.ts$/.test(file)) a.forEach((x) => { if (ts.isBinaryExpression(x) || ts.isStringLiteralLike(x) || ts.isTemplateExpression(x)) wrap(x); });
      else if (name === "addCommand" && a[0] && ts.isObjectLiteralExpression(a[0])) for (const p of a[0].properties) { if (ts.isPropertyAssignment(p) && key(p) === "name") wrap(p.initializer); else if (ts.isShorthandPropertyAssignment(p) && p.name.text === "name") ins.push([p.end, ": __t(name)"]); }
      else if ((name === "setAttribute" || name === "setAttr") && a.length === 2 && ts.isStringLiteralLike(a[0]) && TEXT.has(a[0].text)) wrap(a[1]);
    } else if (ts.isNewExpression(n) && n.expression.getText() === "Notice" && n.arguments?.length) wrap(n.arguments[0]);
    else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && ASSIGN.has(n.left.name.text)) {
      if (!(n.left.name.text === "title" && DATA.test(n.left.expression.getText())) && !(inProc && n.left.name.text === "textContent")) wrap(n.right);
    } else if (ts.isMethodDeclaration(n) && n.name.getText() === "getDisplayText") {
      const ret = (m) => { if (ts.isReturnStatement(m) && m.expression) wrap(m.expression); else ts.forEachChild(m, ret); }; ret(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!ins.length) return code;
  // at one position: closing brackets first, and the outer t( before the inner one (visit order)
  const sorted = ins.map((x, i) => [...x, i]).sort((p, q) => p[0] - q[0] || (p[1] === ")" ? 0 : 1) - (q[1] === ")" ? 0 : 1) || p[2] - q[2]);
  let out = "", at = 0;
  for (const [pos, s] of sorted) { out += code.slice(at, pos) + s; at = pos; }
  return `import { t as __t, tOptions as __o, tHtml as __h } from ${JSON.stringify(runtime)}; ` + out + code.slice(at);
}

/** esbuild plugin. dirs: source folders to translate; runtime: path of i18n.ts; skip: files left alone. */
export const i18nPlugin = ({ dirs, runtime, skip = /[\\/](chem|spec|tlc|render|i18n)[\\/]/ }) => ({
  name: "chemedit-i18n",
  setup(build) {
    const roots = dirs.map((d) => path.resolve(d) + path.sep), rt = path.resolve(runtime);
    // the English keys are stored once for all languages: zh.json … become lists of translations in the order of the keys
    const dir = path.dirname(rt), isLang = (f) => path.dirname(f) === dir && f !== path.join(dir, "not-text.json");
    const keys = [...new Set(fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "not-text.json").flatMap((f) => Object.keys(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")))))];
    build.onResolve({ filter: /^chemedit-i18n-keys$/ }, () => ({ path: "keys", namespace: "chemedit-i18n" }));
    build.onLoad({ filter: /^keys$/, namespace: "chemedit-i18n" }, () => ({ contents: `export default ${JSON.stringify(keys)}`, loader: "js" }));
    build.onLoad({ filter: /\.json$/ }, (a) => {
      if (!isLang(a.path)) return null;
      const d = JSON.parse(fs.readFileSync(a.path, "utf8"));
      return { contents: `import K from "chemedit-i18n-keys"; const v = ${JSON.stringify(keys.map((k) => d[k] ?? ""))}; export default Object.fromEntries(K.map((k, i) => [k, v[i]]));`, loader: "js", resolveDir: dir };
    });
    build.onLoad({ filter: /\.tsx?$/ }, (a) => {
      if (a.path.includes("node_modules") || a.path === rt || !roots.some((r) => a.path.startsWith(r)) || skip.test(a.path.slice(process.cwd().length))) return null;
      return { contents: wrapTexts(fs.readFileSync(a.path, "utf8"), a.path, rt.replace(/\\/g, "/")), loader: a.path.endsWith("x") ? "tsx" : "ts" };
    });
  },
});
