// Window with the calculation behind every number of an experiment.
import { App, Modal, Notice, TFile } from "obsidian";
import { calculateEln, type ElnCalc, type ElnData } from "../chem/eln";
import { explainEln, explainMarkdown } from "../chem/explain";
import { str } from "../chem/util";
import { readEln } from "./eln";

export class ExplainModal extends Modal {
  constructor(app: App, private d: ElnData, private calc: ElnCalc) { super(app); }
  onOpen() {
    const c = this.contentEl, all = explainEln(this.d, this.calc), code = str(this.d.code);
    this.modalEl.addClass("ce-sent-modal");
    this.titleEl.setText("How these numbers were calculated");
    if (!all.length) { c.createEl("p", { text: "Enter a mass, volume or mmol for the limiting reagent first." }); return; }
    c.createEl("p", { cls: "ce-lab-muted", text: "Each result is calculated a second time here and compared with the table. Numbers are shown with 6 digits; the calculation uses all of them." });
    const wrong = all.flatMap((g) => g.steps).filter((s) => !s.ok).length;
    if (wrong) c.createEl("p", { cls: "chemedit-error", text: "Some values differ from the table (marked ⚠). Please report this." });
    for (const g of all) {
      c.createEl("h4").append(g.title);
      const t = c.createDiv({ cls: "ce-sent-wrap" }).createEl("table", { cls: "ce-sent" }), b = t.createEl("tbody");
      for (const s of g.steps) {
        const r = b.createEl("tr");
        r.createEl("th", { text: s.what });
        const how = r.createEl("td");
        how.createDiv({ text: s.rule });
        if (s.numbers) how.createEl("code").append(s.numbers);
        r.createEl("td", { cls: "ce-sent-result" }).append(`${s.result}${s.ok ? "" : " ⚠"}`);
      }
    }
    const row = c.createDiv({ cls: "chemedit-modal-buttons ce-modal-row-end" });
    row.createEl("button", { text: "Copy as Markdown" }).onclick = async () => { await navigator.clipboard.writeText(explainMarkdown(all, `Calculation${code ? " of " + code : ""}`)); new Notice("Copied"); };
    row.createEl("button", { text: "Close", cls: "mod-cta" }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}

export async function explainFile(app: App, f: TFile) {
  const d = await readEln(app, f);
  if (d) new ExplainModal(app, d, calculateEln(d)).open(); else new Notice("This note has no experiment table");
}
