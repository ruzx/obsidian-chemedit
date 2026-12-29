// The only file of ChemEdit that goes online. Every request passes askOnline(): it is refused when online lookup is off,
// and it is written into a list on this device that the user can read. net-check.mjs fails the build when another file
// uses the network. (The Ketcher library inside ChemEdit with Ketcher is not our code and is not covered.)
import { App, Modal, Notice, requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";
import { describeRequest, sentText, type Sent } from "../chem/sent";

const KEY = "chemedit-sent", KEEP = 200;
type LocalStore = { loadLocalStorage?(k: string): unknown; saveLocalStorage?(k: string, v: unknown): void };
let app: App | null = null, allowed = () => true, told = 0;

/** Call once when the plugin loads. on = the setting "Online name lookup". */
export function setupOnline(a: App, on: () => boolean) { app = a; allowed = on; }

export function sentList(): Sent[] {
  try {
    const v = (app as unknown as LocalStore | null)?.loadLocalStorage?.(KEY), l: unknown = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(l) ? (l as Sent[]).filter((x) => x && typeof x.host === "string") : [];
  } catch { return []; }
}
function keep(l: Sent[]) { try { (app as unknown as LocalStore | null)?.saveLocalStorage?.(KEY, l.length ? JSON.stringify(l.slice(0, KEEP)) : null); } catch { /* storage full: the lookup still works */ } }
function note(s: Sent) { keep([{ ...s, what: s.what.slice(0, 500) }, ...sentList()]); }

/** Like Obsidian's requestUrl, but refused when online lookup is off, and always listed. A time stamp has its own switch. */
export async function askOnline(req: RequestUrlParam | string): Promise<RequestUrlResponse> {
  const p = typeof req === "string" ? { url: req } : req, stamp = p.contentType === "application/timestamp-query";
  if (!stamp && !allowed()) {
    if (Date.now() - told > 5000) { told = Date.now(); new Notice("Online lookup is off in the settings of ChemEdit. Nothing was sent."); }
    throw new Error("Online lookup is off");
  }
  const s: Sent = { at: Date.now(), ...describeRequest(p.url, p) };
  try { const r = await requestUrl(p); s.status = r.status; return r; }
  catch (e) { s.status = (e as { status?: number } | null)?.status ?? 0; throw e; }
  finally { note(s); }
}

/** A page in the user's browser, after a click. */
export function openOnline(url: string) {
  note({ at: Date.now(), ...describeRequest(url, { browser: true }) });
  window.open(url, "_blank");
}

export class SentModal extends Modal {
  onOpen() { this.titleEl.setText("What was sent online"); this.modalEl.addClass("ce-sent-modal"); this.draw(); }
  private draw() {
    const c = this.contentEl, l = sentList();
    c.empty();
    c.createEl("p", { text: "Every request that ChemEdit made, newest first. The list stays on this device and keeps the last 200." });
    if (!l.length) c.createEl("p", { cls: "ce-lab-muted", text: "Nothing has been sent." });
    else {
      const t = c.createDiv({ cls: "ce-sent-wrap" }).createEl("table", { cls: "ce-sent" }), h = t.createEl("thead").createEl("tr"), b = t.createEl("tbody");
      for (const x of ["Time", "Service", "Purpose", "Sent"]) h.createEl("th", { text: x });
      for (const s of l) {
        const r = b.createEl("tr");
        r.createEl("td").append(new Date(s.at).toLocaleString());
        r.createEl("td").append(s.host);
        r.createEl("td", { text: s.why });
        r.createEl("td").createEl("code").append(s.what); // the user's own data: never translated
      }
    }
    const row = c.createDiv({ cls: "chemedit-modal-buttons ce-modal-row-end" });
    if (l.length) {
      row.createEl("button", { text: "Clear the list" }).onclick = () => { keep([]); this.draw(); };
      row.createEl("button", { text: "Copy as text" }).onclick = async () => { await navigator.clipboard.writeText(sentText(l)); new Notice("Copied"); };
    }
    row.createEl("button", { text: "Close", cls: "mod-cta" }).onclick = () => this.close();
  }
  onClose() { this.contentEl.empty(); }
}
