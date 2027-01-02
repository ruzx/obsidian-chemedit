// Checks an Obsidian plugin the way the community website does, and a little stricter. Changes nothing.
// node check.mjs <plugin folder> [more folders] [--list] [--only=part-of-a-path]
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const need = createRequire(import.meta.url);
const { ESLint } = need("eslint");
const tseslint = (await import("typescript-eslint")).default, obsidianmd = (await import("eslint-plugin-obsidianmd")).default;
const args = process.argv.slice(2), list = args.includes("--list"), only = args.find((a) => a.startsWith("--only="))?.slice(7);
const SKIP = new Set(["node_modules", "test", "tests", "tools", "ignore", "docs", "types", "gh", ".git", "dist"]);
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => SKIP.has(e.name) || e.name.startsWith(".") ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
/** comments out, so that a word in a comment is no finding; line numbers stay */
const bare = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
// what the website reports and the published ESLint rules do not (seen on 2 January 2027)
const WARN = [[/\bglobalThis\b/, "globalThis: use window or activeWindow"], [/\.createElement\(/, "createElement: use createEl()"],
  [/["'](node:)?fs(\/promises)?["']/, "Node fs: files outside the vault API"], [/["'](node:)?child_process["']/, "child_process: starts other programs"],
  [/\beval\(|\bnew Function\(/, "runs text as code (weighs heavily)"], [/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\(/, "HTML from text"]];
const NOTE = [[/\.(getFiles|getMarkdownFiles|getAllLoadedFiles)\(/, "lists all vault files (recommendation)"], [/navigator\.clipboard/, "clipboard (recommendation)"], [/\blocalStorage\b/, "localStorage: prefer app.loadLocalStorage"]];
let failed = false;
for (const dir of args.filter((a) => !a.startsWith("--"))) {
  const root = path.resolve(dir), out = [], notes = {}, name = path.basename(root);
  const files = walk(root).filter((f) => !only || f.includes(only)), rel = (f) => path.relative(root, f);
  const ts = files.filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
  for (const f of ts) bare(fs.readFileSync(f, "utf8")).split("\n").forEach((l, i) => {
    for (const [re, what] of WARN) if (re.test(l)) out.push(`${rel(f)}:${i + 1}  website  ${what}`);
    for (const [re, what] of NOTE) if (re.test(l)) notes[what] = (notes[what] ?? 0) + 1;
  });
  const targets = [...ts.map(rel), ...(only ? [] : ["manifest.json", "package.json"])];
  const lint = new ESLint({ cwd: root, overrideConfigFile: true, baseConfig: [...obsidianmd.configs.recommended,
    { files: ["**/*.ts", "**/*.tsx"], languageOptions: { parser: tseslint.parser, parserOptions: { project: "./tsconfig.json", tsconfigRootDir: root } } }] });
  for (const r of targets.length ? await lint.lintFiles(targets) : []) for (const m of r.messages) out.push(`${rel(r.filePath)}:${m.line}  ${m.severity === 2 ? "error" : "warning"}  ${m.ruleId}  ${m.message.split("\n")[0].slice(0, 200)}`);
  if (!only) {
    const has = (f) => fs.existsSync(path.join(root, f)), json = (f) => JSON.parse(fs.readFileSync(path.join(root, f), "utf8"));
    for (const f of ["README.md", "LICENSE", "CONTRIBUTING.md", "manifest.json", "versions.json", "package-lock.json"]) if (!has(f)) out.push(`${f}  missing`);
    const m = json("manifest.json");
    if (json("package.json").version !== m.version) out.push("package.json and manifest.json have different versions");
    if (json("versions.json")[m.version] !== m.minAppVersion) out.push(`versions.json has no line for ${m.version}`);
    if (has("styles.css")) { const n = (fs.readFileSync(path.join(root, "styles.css"), "utf8").match(/!important/g) ?? []).length; if (n) out.push(`styles.css  !important ${n} times`); if (/(^|[\s;{])all\s*:/m.test(fs.readFileSync(path.join(root, "styles.css"), "utf8"))) out.push('styles.css  website  property "all"'); }
    if (has("main.js") && fs.statSync(path.join(root, "main.js")).size > 5e6) notes["main.js is over 5 MB: the website gives one warning (Obsidian Sync Standard cannot sync it)"] = 1;
    if (has("main.js")) { const s = fs.readFileSync(path.join(root, "main.js"), "utf8"); for (const [re, what] of [[/require\(.(node:)?fs.\)/, "fs"], [/child_process/, "child_process"], [/\beval\(/, "eval"], [/new Function\(/, "new Function"]]) if (re.test(s)) out.push(`main.js  holds ${what}`); }
    try { const a = JSON.parse(execFileSync("npm", ["audit", "--omit=dev", "--json"], { cwd: root, encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "ignore"] })); if (a.metadata?.vulnerabilities?.total) out.push("npm audit: vulnerable packages"); }
    catch (e) { try { const a = JSON.parse(e.stdout); out.push(`npm audit: ${Object.keys(a.vulnerabilities).join(", ")}`); } catch { out.push("npm audit could not run (internet?)"); } }
  }
  failed ||= out.length > 0;
  console.log(`\n=== ${name}: ${out.length ? out.length + " findings" : "no errors, no warnings"}`);
  const by = {}; for (const o of out) { const k = o.split("  ").slice(1, 3).join("  ") || o; by[k] = (by[k] ?? 0) + 1; }
  if (list || out.length < 40) console.log(out.join("\n")); else console.log(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n}  ${k}`).join("\n") + "\n(--list shows each one)");
  for (const [k, n] of Object.entries(notes)) console.log(`note: ${k}, ${n} places`);
}
process.exitCode = failed ? 1 : 0;
