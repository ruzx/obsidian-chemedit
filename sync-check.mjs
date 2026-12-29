// Compares the code shared by ChemEdit (universal/) and ChemEdit Universal (src/). It only reads, unless --copy is used.
//
//   node sync-check.mjs                       list the shared files that differ
//   node sync-check.mjs --copy plugin/eln.ts  copy one file from Universal into ChemEdit (the old one is kept as .old in the temp folder)
//   node sync-check.mjs --universal <folder>  when Universal is not in "../ChemEdit Universal"
//
// Rule: change shared code in ChemEdit Universal first, then copy it here. Files in KNOWN already differed when
// this check was written (2026-12-28): make the same change in both by hand, or merge them and take them off the list. Exit code 1 = a file that should be the same differs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const KNOWN = new Set([
  "attach/annotate.ts",
  "attach/view.ts",
  "chem/calcs.ts",
  "chem/formats.ts",
  "chem/office.ts",
  "chem/plan.ts",
  "chem/richtext.ts",
  "plugin/contextpanel.ts",
  "plugin/embeds.ts",
  "plugin/feedback.ts",
  "plugin/hteview.ts",
  "plugin/inserts.ts",
  "plugin/lab.ts",
  "plugin/main.ts",
  "plugin/nmrview.ts",
  "plugin/plateview.ts",
  "plugin/synthplan.ts",
  "spec/docio.ts",
  "spec/inflate.ts",
]);

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const mine = path.join(here, "universal");
const root = opt("--universal") ?? ["../ChemEdit Universal", "../chemedit-universal", "../ChemEdit-Universal"].map((p) => path.join(here, p)).find((p) => fs.existsSync(p));
if (!root || !fs.existsSync(path.join(root, "src"))) { console.error("ChemEdit Universal not found. Use --universal <folder>."); process.exit(2); }
const theirs = path.join(root, "src");
const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n"); // line endings do not count

const one = opt("--copy");
if (args.includes("--copy")) {
  const rel = (one ?? "").replace(/\\/g, "/");
  const from = path.join(theirs, rel), to = path.join(mine, rel);
  if (!rel || rel.split("/").includes("..") || !fs.existsSync(from)) { console.error(`Not in ChemEdit Universal: ${rel}`); process.exit(2); }
  if (KNOWN.has(rel)) { console.error(`${rel} is on the KNOWN list. Merge it by hand.`); process.exit(2); }
  if (fs.existsSync(to)) {
    const old = path.join(os.tmpdir(), "chemedit-sync", `${rel.replace(/\//g, "_")}.${Date.now()}.old`);
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.copyFileSync(to, old);
    console.log(`Old copy: ${old}`);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  console.log(`Copied ${rel}`);
  process.exit(0);
}

const walk = (dir, base = "") => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base + e.name + "/") : /\.ts$/.test(e.name) || base.startsWith("i18n/") ? [base + e.name] : []));
const same = [], differ = [], known = [], only = [];
for (const f of walk(mine)) {
  const o = path.join(theirs, f);
  if (!fs.existsSync(o)) only.push(f);
  else if (read(path.join(mine, f)) === read(o)) same.push(f);
  else (KNOWN.has(f) ? known : differ).push(f);
}
console.log(`Same: ${same.length}\nKnown to differ: ${known.length}${known.length ? "\n  " + known.join("\n  ") : ""}\nOnly in ChemEdit: ${only.length}${only.length ? "\n  " + only.join("\n  ") : ""}`);
console.log(differ.length ? `OUT OF SYNC: ${differ.length}\n  ${differ.join("\n  ")}` : "All other shared files are in sync.");
process.exit(differ.length ? 1 : 0);
