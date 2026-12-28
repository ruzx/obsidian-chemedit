// ```chem-units block: one quantity per line, results beside it; units convert and uncertainties propagate.
import { runCalc } from "./calc";

export const UNITS_BLOCK = `\`\`\`chem-units
# value ± uncertainty unit; 2.245(5) means 2.245 ± 0.005
m = 125.3 ± 0.2 mg
M1 = 180.16 g/mol
n = m/M1 -> µmol
V = 2.00 ± 0.02 mL
c = n/V -> mM
\`\`\`
`;

export function renderUnits(host: HTMLElement, src: string) {
  const rows = new Map(runCalc(src).map((r) => [r.line, r]));
  const table = host.createEl("table", { cls: "ce-units" });
  src.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const r = rows.get(i + 1), tr = table.createEl("tr");
    if (!r || r.kind === "comment") { tr.createEl("td", { cls: "ce-units-note", text: line.replace(/^\s*(#|\/\/)\s*/, ""), attr: { colspan: "2" } }); return; }
    tr.createEl("td", { cls: "ce-units-in", text: line.trim() });
    const td = tr.createEl("td", { cls: r.kind === "error" ? "ce-units-err" : "ce-units-out", text: r.kind === "error" ? r.error ?? "?" : `${r.text ?? ""} ${r.unit ?? ""}`.trim() });
    if (r.rel) td.createSpan({ cls: "ce-units-rel", text: ` (${r.rel})` });
  });
}
