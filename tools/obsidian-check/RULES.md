# Rules for a good rating in the Obsidian directory

Obsidian checks every release. Warnings lower the rating. Before each release run `node tools/obsidian-check/check.mjs .`: it must say "no errors, no warnings".

- No `fs`, `child_process` or other Node modules. Files only through the vault API. Never start another program.
- No `eval` and no `new Function`. Obsidian says that running text as code weighs heavily.
- No `globalThis`, also not in a type (`typeof window` has the same type). Use `window` or `activeWindow`.
- No `document.createElement`, also not on `ownerDocument`. Use `createEl`, `createDiv`, `createSpan`, `createSvg`.
- No `innerHTML`. No `any`: give data from notes and libraries a type. Remove unused imports and needless `as`.
- Fixed styles go into the CSS file as classes, not into `style` or `setCssStyles`. No `!important`, no property `all`.
- `npm audit` finds nothing. Settings are described with `getSettingDefinitions()`.
- README, LICENSE and CONTRIBUTING.md exist. Issues get an answer: closed issues and regular releases also count.
- The release is built by GitHub Actions from the tagged commit, with attestation, so that Obsidian can rebuild `main.js` byte for byte.
- `main.js` over 5 MB gives one warning (Obsidian Sync Standard cannot sync it). ChemEdit with Ketcher cannot avoid it: Ketcher alone is larger.
- Listing vault files and using the clipboard are only "recommendations". Keep them few and explained in the README.

## Tips from the clean-up of ChemEdit
- Types: `parseYaml`, `JSON.parse`, `res.json` and `frontmatter` give `any`. Put a small type or helper there, and most findings disappear.
- Strict types need `"strict": true` in tsconfig.json; without it many rules report nonsense.
- XML documents: use `createElementNS(null, "t")`, because `createEl` is for HTML only.
- Settings before Obsidian 1.13 use `display()`, later ones `getSettingDefinitions()`. Fill both from one list.
- A library can hold `new Function` (Paper.js did). Use its build without it, for example `paper-core.js`, by an alias in esbuild. Do not only rename the call.
- Fix findings really. Do not hide them with `eslint-disable`.

Sources: https://obsidian.md/help/community-directory, https://obsidian.md/blog/future-of-plugins/, https://forum.obsidian.md/t/plugin-review-summary-seems-a-bit-misleading/122043
The exact weights are not public.
