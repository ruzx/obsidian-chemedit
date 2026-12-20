// Journal drawing styles (ChemDraw style sheets). Used for drawings that do not carry their own
// ChemDraw document style (SMILES, Molfile, new drawings); ChemDraw files always keep their own.
// Values from the ChemDraw User Guide (style sheets "ACS Document 1996" and "RSC").
import type { DocStyle } from "./model";

const CM = 72 / 2.54; // points per cm

export type JournalId = "acs1996" | "rsc";

export const JOURNAL_STYLES: Record<JournalId, { label: string; style: DocStyle }> = {
  acs1996: {
    label: "ACS Document 1996",
    style: { bondLength: 14.4, lineWidth: 0.6, boldWidth: 2, hashSpacing: 2.5, marginWidth: 1.6, bondSpacing: 18, labelSize: 10, captionSize: 10 },
  },
  rsc: {
    label: "RSC",
    // 0.43 cm bonds, 0.016 cm lines, 0.056 cm bold, 0.044 cm margin, 0.062 cm hash, 20 % spacing.
    // The style sheet's font size is not part of these values; labels keep ACS proportions (≈ 8.5 pt).
    style: {
      bondLength: 0.43 * CM, lineWidth: 0.016 * CM, boldWidth: 0.056 * CM, hashSpacing: 0.062 * CM, marginWidth: 0.044 * CM, bondSpacing: 20,
      labelSize: +(10 * (0.43 * CM) / 14.4).toFixed(1), captionSize: +(10 * (0.43 * CM) / 14.4).toFixed(1),
    },
  },
};

let current: JournalId = "acs1996";

/** Set the default style for drawings without their own ChemDraw style (plugin setting). */
export function setJournalStyle(id: string | undefined) { current = id && id in JOURNAL_STYLES ? (id as JournalId) : "acs1996"; }
export function journalStyle(): DocStyle { return JOURNAL_STYLES[current].style; }
export function journalId(): JournalId { return current; }
