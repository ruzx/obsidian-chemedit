// Drawing styles (ChemDraw style sheets). Used for drawings that do not carry their own
// ChemDraw document style (SMILES, Molfile, new drawings); ChemDraw files always keep their own.
// Values: the style sheet table of the ChemDraw User Guide ("Publishing Documents"), in points.
// "Totally Synthetic" is read from the style sheet of that blog (Paul Docherty), as shared by Nessa Carson.
import type { DocStyle } from "./model";

const CM = 72 / 2.54; // points per cm

export type JournalId = "acs1996" | "rsc" | "totalsynthesis" | "wiley" | "synthesis" | "asc" | "hca";

/** bond length, line, bold line, hash distance, margin, distance of double-bond lines (%), label size */
const style = (bondLength: number, lineWidth: number, boldWidth: number, hashSpacing: number, marginWidth: number, bondSpacing: number, size: number): DocStyle =>
  ({ bondLength, lineWidth, boldWidth, hashSpacing, marginWidth, bondSpacing, labelSize: size, captionSize: size });

export const JOURNAL_STYLES: Record<JournalId, { label: string; style: DocStyle }> = {
  acs1996: { label: "ACS Document 1996", style: style(14.4, 0.6, 2, 2.5, 1.6, 18, 10) },
  // the table of the guide gives RSC in cm, and no font size: labels keep the proportions of ACS (about 8.5 pt)
  rsc: { label: "RSC", style: style(0.43 * CM, 0.016 * CM, 0.056 * CM, 0.062 * CM, 0.044 * CM, 20, 8.5) },
  totalsynthesis: { label: "Totally Synthetic", style: style(14.4, 1.134, 2.268, 2.5, 1.6, 18, 10) },
  wiley: { label: "Wiley", style: style(17, 0.75, 2.6, 2.6, 2, 18, 12) },
  synthesis: { label: "Synthesis, Synlett (Thieme)", style: style(17, 0.8, 2, 2.5, 1.3, 18, 10) },
  asc: { label: "Adv. Synth. Catal.", style: style(17, 1, 2, 2.5, 1.6, 18, 10) },
  hca: { label: "Helvetica Chimica Acta", style: style(17, 0.54, 2.9, 2, 2, 14, 10) },
};

let current: JournalId = "acs1996";

/** Set the default style for drawings without their own ChemDraw style (plugin setting). */
export function setJournalStyle(id: string | undefined) { current = id && Object.prototype.hasOwnProperty.call(JOURNAL_STYLES, id) ? (id as JournalId) : "acs1996"; }
export function journalStyle(): DocStyle { return JOURNAL_STYLES[current].style; }
export function journalId(): JournalId { return current; }
