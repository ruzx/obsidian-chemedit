# Check for the Obsidian rating

Double-click **CHECK.cmd**. It needs Node.js and, the first time, internet. It checks the ChemEdit folders and writes `report.txt`. It never changes the plugins.

Good result: `no errors, no warnings` for each folder. Lines that start with `note:` are only recommendations.

Other use: `node check.mjs <plugin folder> [--list] [--only=part-of-a-path]`. The plugin needs its own `node_modules` and `tsconfig.json`.

The rules themselves are in `RULES.md`.

What it does: the official rules (`eslint-plugin-obsidianmd`, recommended), plus what the website reported and those rules did not (2 January 2027: `globalThis`, `.createElement(`, `fs`, `child_process`), plus files, versions, `!important`, the built `main.js` and `npm audit`.

The website can find more than this check. The final proof is **Review branch** in the Obsidian developer dashboard, before the release.
