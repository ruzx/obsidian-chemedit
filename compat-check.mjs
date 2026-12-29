// Does this version still have every command, code block, setting and file type of the earlier versions?
//   node tools/compat-check.mjs            stops the build when something of compat.json is gone
//   node tools/compat-check.mjs --update   adds what is new in the code to compat.json (do this at each release)
// Removed on purpose? Move the entry to "replaced" in compat.json and say what replaces it.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url)), root = existsSync(join(here, "compat.json")) && existsSync(join(here, "package.json")) ? here : join(here, "..");
const listFile = join(here, "compat.json");
const files = [];
(function walk(dir) {
  for (const n of readdirSync(dir)) {
    if (/^(node_modules|test|tests|docs|tools|dist|\.)/.test(n)) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n) && !/\.d\.ts$/.test(n)) files.push(p);
  }
})(root);
const src = files.map((f) => readFileSync(f, "utf8")).join("\n").replace(/^\s*\/\/.*$/gm, "");
const list = JSON.parse(readFileSync(listFile, "utf8"));

const all = (re, k = 1) => [...src.matchAll(re)].map((m) => m[k]);
const found = {
  commands: new Set(all(/addCommand\(\s*\{\s*id:\s*(['"])([^'"]+)\1/g, 2)),
  blocks: new Set(all(/(?:registerMarkdownCodeBlockProcessor|\breg)\(\s*(['"`])([\w-]+)\1/g, 2)),
  settings: new Set(all(/DEFAULT_\w*SETTINGS[^=\n]*=\s*\{([\s\S]*?)\n\};?/g).concat(all(/DEFAULTS[^=\n]*=\s*\{([\s\S]*?)\n\s*\};?/g)).flatMap((b) => [...b.matchAll(/(?:^|[,{])\s*(\w+)\s*:/gm)].map((m) => m[1]))),
  extensions: new Set(),
};
// ids made from a pattern, such as `open-lab-${id}`: the start is in the pattern, the rest is a text of the code
const patterns = all(/\bid:\s*`([\w-]+)\$\{/g);
const quoted = (s) => new RegExp(`(['"\`])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`).test(src);
const has = {
  commands: (id) => found.commands.has(id) || patterns.some((p) => id.startsWith(p) && quoted(id.slice(p.length))),
  blocks: (id) => found.blocks.has(id) || quoted(id) || new RegExp(`\\b${id}:\\s*"`).test(src),
  settings: (id) => found.settings.has(id) || new RegExp(`\\bs(?:ettings)?\\.${id}\\b`).test(src),
  extensions: (id) => quoted(id) || new RegExp(`['",\\s]${id}[,'"]`).test(src),
};

if (process.argv.includes("--update")) {
  let n = 0;
  for (const k of Object.keys(has)) for (const id of found[k]) if (!list[k].includes(id) && !list.replaced[id]) { list[k].push(id); n++; }
  for (const k of Object.keys(has)) list[k].sort();
  writeFileSync(listFile, JSON.stringify(list, null, 1) + "\n");
  console.log(`compat: ${n} new entries added to compat.json`);
}
const gone = Object.keys(has).flatMap((k) => list[k].filter((id) => !has[k](id)).map((id) => `${k}: ${id}`));
if (gone.length) {
  console.error(`compat: ${gone.length} thing(s) of earlier versions are missing:\n  ${gone.join("\n  ")}\nBring them back, or move them to "replaced" in compat.json with what replaces them.`);
  process.exit(1);
}
console.log(`compat: all ${list.commands.length} commands, ${list.blocks.length} blocks, ${list.settings.length} settings and ${list.extensions.length} file types of earlier versions are still there`);
