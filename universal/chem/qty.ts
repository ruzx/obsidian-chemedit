// Amounts typed and shown in the ELN table. Stored values never change unit: mass mg, volume mL, amount mmol.

export type QtyKind = "mass" | "volume" | "amount";
export type MassUnit = "auto" | "mg" | "g" | "kg";
export const MASS_UNITS: MassUnit[] = ["auto", "mg", "g", "kg"];

const UNITS: Record<QtyKind, Array<[string, number]>> = {
  mass: [["kg", 1e6], ["g", 1000], ["mg", 1], ["µg", 1e-3]],
  volume: [["L", 1000], ["mL", 1], ["µL", 1e-3]],
  amount: [["mol", 1000], ["mmol", 1], ["µmol", 1e-3]],
};
const BASE: Record<QtyKind, string> = { mass: "mg", volume: "mL", amount: "mmol" };
const norm = (u: string) => u.toLowerCase().replace(/[μµ]/g, "u");

const factor = (kind: QtyKind, unit: string): number | null => UNITS[kind].find(([u]) => norm(u) === norm(unit))?.[1] ?? null;

/** Number with a decimal comma or point. "1,250.5" and other mixed forms are refused rather than guessed. */
function readNumber(s: string): number | null {
  if (!/^\d*[.,]?\d+(e[+-]?\d+)?$|^\d+[.,]$/i.test(s)) return null;
  const n = Number(s.replace(",", "."));
  return isFinite(n) ? n : null;
}

/** "2.5 g" → 2500 (mg). A number without a unit is in `unit`, the unit the cell shows. null = not readable. */
export function parseQty(text: string, kind: QtyKind, unit: string = BASE[kind]): number | null {
  const m = /^([\d.,]+(?:e[+-]?\d+)?)\s*([a-zµμ]*)$/i.exec(text.trim());
  if (!m) return null;
  const n = readNumber(m[1]), f = factor(kind, m[2] || unit);
  return n === null || f === null ? null : +(n * f).toPrecision(12);
}

/** The unit a stored value is shown in: the chosen one, or the one that suits its size. */
export function unitFor(value: number | null, kind: QtyKind, chosen: string = "auto"): string {
  if (chosen !== "auto" && factor(kind, chosen) !== null) return chosen;
  if (value === null || !isFinite(value) || value === 0) return BASE[kind];
  const a = Math.abs(value);
  if (kind === "mass") return a >= 1e6 ? "kg" : a >= 1000 ? "g" : a >= 0.1 ? "mg" : "µg";
  return a >= 1000 ? UNITS[kind][0][0] : a >= 1 ? BASE[kind] : UNITS[kind][2][0];
}

/** Text for the edit box: the value in the shown unit, with the unit, so it is clear what a new number will mean. */
export function editQty(value: number | null, kind: QtyKind, unit: string): string {
  if (value === null || !isFinite(value)) return "";
  return `${+(value / (factor(kind, unit) ?? 1)).toPrecision(6)} ${unit}`;
}

/** Mass in a fixed unit, without rounding small amounts to zero. */
export function showMass(mg: number | null, unit: string): string {
  if (mg === null || !isFinite(mg)) return "–";
  const v = mg / (factor("mass", unit) ?? 1), a = Math.abs(v);
  return `${a === 0 ? "0" : a >= 100 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : String(+v.toPrecision(3))} ${unit}`;
}
