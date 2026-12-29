# Languages

ChemEdit is written in English. While the plugin is built, `i18n-plugin.mjs` puts `t()` around every text that goes on the screen (buttons, menus, messages, tooltips, settings, command names). `t()` looks the finished text up in the file of the chosen language, for example `zh.json`.

- A text that is missing in a file is shown in English. A mistake in a language file cannot stop the plugin.
- Notes, structures, files and data are never translated. Headings and statuses that are written into notes stay English, so notes work the same in every language.
- The language follows Obsidian. The setting *Language* overrides it.

## Correct a translation

Open `<code>.json` and change the text on the right. `{0}`, `{1}` … stand for values that are filled in; keep them, in any order. Then build and look at it in Obsidian.

## Add a language

1. `node src/i18n/texts.mjs --missing new src > src/i18n/xx.json` lists all English texts with empty translations. Use the code that Obsidian uses (`fr`, `ko`, `pt-br` …) for `xx`.
2. Fill in the translations. An empty one is shown in English.
3. Add one line to `languages.ts`.
4. `node src/i18n/texts.mjs src` checks every file: missing texts and wrong placeholders.

## After changing English texts

Run `node src/i18n/texts.mjs src` (for ChemEdit with Ketcher: `node universal/i18n/texts.mjs .`). It lists new texts that have no translation yet. Texts that need none go into `not-text.json`.

The folder is the same in ChemEdit Universal (`src/i18n/`) and in ChemEdit (`universal/i18n/`). Change it in Universal first, then copy it.

The first translations were made with AI help. Corrections by native speakers are welcome.
