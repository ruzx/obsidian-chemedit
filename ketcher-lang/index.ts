// Texts of Ketcher's own drawing window. ketcher-react has a language system, but its npm package holds English only.
// zh.json = the official Chinese texts from the Ketcher 3.21.0 source (packages/*/src/locales/zh-CN, Apache License 2.0, EPAM Systems).
// A text that is missing here is shown in English. When Ketcher is updated, take the files of the same version again.
import { i18n } from "ketcher-react";
import zh from "./zh.json";

const BUNDLES: Record<string, { code: string; texts: Record<string, unknown> }> = { zh: { code: "zh-CN", texts: zh } };

/** Language of the drawing window; a language without texts gives English. Never throws. */
export function setKetcherLanguage(language: string): void {
	try {
		const b = BUNDLES[language], code = b?.code ?? "en";
		if (b && !i18n.hasResourceBundle(code, "common")) for (const [ns, texts] of Object.entries(b.texts)) i18n.addResourceBundle(code, ns, texts, true, true);
		if (i18n.language !== code) void i18n.changeLanguage(code);
	} catch (e) { console.error("ChemEdit: language of the drawing window", e); }
}
