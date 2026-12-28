// Problem reports: pure helpers shared by the Obsidian plugin's feedback window and the app's (no DOM, no Obsidian).

export const REPORT_KINDS = { bug: "Bug", suggestion: "Suggestion", question: "Question" } as const;
export type ReportKind = keyof typeof REPORT_KINDS;

export function reportTitle(kind: ReportKind, text: string): string {
  const first = (text.trim().split(/\r?\n/)[0] ?? "").trim();
  return `[${REPORT_KINDS[kind]}] ${first.slice(0, 80) || "(no title)"}`;
}

/** Prefilled “new issue” URL; the body is cut so that the whole URL stays below `maxLen` characters. */
export function issueUrl(repo: string, title: string, body: string, maxLen = 7000): { url: string; truncated: boolean } {
  const base = `${repo.replace(/\/$/, "")}/issues/new?title=${encodeURIComponent(title)}&body=`;
  const max = maxLen - base.length;
  const enc = (s: string) => encodeURIComponent(s.replace(/[\uD800-\uDBFF]$/, "")); // a cut can split a character pair
  let b = body, truncated = false;
  const note = "\n\n[…truncated — full text was copied to the clipboard]";
  while (enc(b).length > max && b.length > 20) { b = b.slice(0, Math.floor(b.length * 0.9)); truncated = true; }
  if (truncated) { while (enc(b + note).length > max && b.length > 20) b = b.slice(0, b.length - 20); b = b.replace(/[\uD800-\uDBFF]$/, "") + note; }
  return { url: base + enc(b), truncated };
}

/** Error messages often quote file names; a public report should not: every path becomes “<path>”. */
export function scrubPaths(s: string): string {
  return s
    // quoted text can be a structure, a compound name or a line of a note
    .replace(/“[^”\n]*”|"[^"\n]*"|`[^`\n]*`/g, "<text>")
    .replace(/(?:[A-Za-z]:|\\\\[^\\\s"']+)[\\/][^\n"'<>|:]*/g, "<path>")
    .replace(/(^|[\s("'])\/(?:home|Users|mnt|media|Volumes|tmp|var|private)\/[^\n"'<>:)]*/g, "$1<path>")
    // SMILES, InChI and other long strings without spaces that are not words
    .replace(/(^|\s)InChI\S*/g, "$1<text>")
    .replace(/(^|[\s:(])(?=\S*[=#@\[\]()\d])(?=\S*[A-Za-z]\S*[=#@()\[\]\d]\S*)[A-Za-z0-9@+\-\[\]()=#%\\/.*]{8,}(?=$|[\s,;:])/g, "$1<text>")
    .replace(/[^\s/\\"'(]+\.(?:cdxml?|mol|sdf?|rxn|ket|smi|svg|md|chemedit|nmr|jdx|mnova|xlsx?|csv|pdf|png|jpe?g)\b/gi, "<file>");
}
