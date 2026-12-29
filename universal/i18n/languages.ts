// One line per language. The code is the one Obsidian uses; the name is written in the language itself.
import es from "./es.json";
import hi from "./hi.json";
import ja from "./ja.json";
import zh from "./zh.json";

export const LANGUAGES: Record<string, { name: string; texts: Record<string, string> }> = {
  zh: { name: "中文", texts: zh },
  es: { name: "Español", texts: es },
  ja: { name: "日本語", texts: ja },
  hi: { name: "हिन्दी", texts: hi },
};
