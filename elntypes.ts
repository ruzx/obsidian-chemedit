// elntypes.ts
// What the lab-notebook blocks hold. The notes are written by hand, so a field can be missing there: the calculators
// fill in the lists and the results, and the code that reads a field checks it first.

import type { Role } from './universal/chem/eln';

/** What a field of a block can hold. */
export type FieldValue = string | number | boolean | null | undefined;
type Fields = Record<string, unknown>;

/** Writes one edited field into the data of a block. "root": a field of the block itself; else a row of the list `type`. An empty value removes the field. */
export function setField(yaml: object, type: string | null, idx: number, key: string, value: FieldValue) {
    const root = yaml as Fields;
    let at = root;
    if (type && type !== 'root') {
        const rows = (root[type] ||= []) as Fields[];
        at = (rows[idx] ||= {});
    }
    if (value === undefined) delete at[key]; else at[key] = value;
}

/** What was typed into a field, as it is saved: a number, a text, or nothing. */
export function typedValue(text: string, inputType: string): string | number | undefined {
    if (inputType !== 'number') return text === '' ? undefined : text;
    const num = parseFloat(text);
    return isNaN(num) ? undefined : num;
}

// --- bio-eln ---
export interface BioComponent { name?: string; stock?: string | number; final?: string | number; volume_ul: number; mm_volume_ul: number; add_to_mm_separately?: boolean; target_M?: number; target_mg_ml?: number; mw?: number; mass_g: number }
export interface BioSample { name?: string; conc_ng_ul?: number; length_bp?: number; conc_nM: number; pool_vol_ul: number; A280?: number; ext_coeff?: number; conc_M: number; conc_uM: number; conc_mg_ml: number; mw?: number }
export interface BioData {
    type: string; title?: string; code?: string;
    components: BioComponent[]; samples: BioSample[]; steps: Array<{ text?: string; done?: boolean | string }>;
    reactions?: number; overage_percent?: number; total_volume_ul?: number; calculated_reactions?: number;
    volume_L?: number; ph?: string | number;
    current_cells_per_ml?: number; target_cells_per_well?: number; wells?: number; vol_per_well_ml?: number; total_cells_needed: number; total_media_needed_ml: number; cell_suspension_vol_ml: number; media_to_add_ml: number;
    target_fmol_per_sample?: number; total_pool_vol_ul: number; path_length_cm?: number;
    sequence?: string; length: number; gc_percent: number; tm: number; mw: number; rev_comp: string; translation: string;
    vector_kb?: number; vector_ng?: number; insert_kb?: number; ratio?: number; insert_ng_needed: number;
    progress: number;
}

// --- polymer-eln ---
export interface PolymerRow { name?: string; smiles?: string; mw: number; eq: number; phr?: number; mass_g: number; mass_mg: number; mmol: number; volume_ml: number; density?: number; wt_frac: number; mol_ratio: number; ratio_to_monomer?: number }
export type PolymerList = 'components' | 'monomers' | 'initiators' | 'agents';
export interface PolymerData {
    type?: string; title?: string; code?: string; status?: string;
    components: PolymerRow[]; monomers: PolymerRow[]; initiators: PolymerRow[]; agents: PolymerRow[];
    target_mass_g?: number; target_mass_mg?: number; target_dp?: number; total_mass_g: number; theoretical_mn: number;
    characterization?: Record<string, string | number | undefined>;
}

// --- analytical-eln ---
export interface AnalyticalData {
    type: string; title?: string; units?: string;
    standards: Array<{ name?: string; conc: number; area: number; added_conc: number; exclude?: boolean }>;
    samples: Array<{ name?: string; area?: number; dilution_factor?: number; vial_conc: number; original_conc: number }>;
    targets: Array<{ target_conc: number; target_vol: number; stock_vol: number; diluent_vol: number }>;
    gradient?: Array<{ time?: number; b_percent?: number }>;
    slope: number | null; intercept: number | null; r_squared: number | null; calculated_unknown_conc: number | null;
    stock_conc: number; stock_units?: string; diluent?: string; reagent?: string; density?: number; mw?: number; w_w_percent?: number; stock_molarity: number; target_molarity?: number; target_volume_ml?: number; volume_to_dispense_ml: number;
    column?: string; detection?: string; flow_rate?: string | number; temp?: string | number;
}

// --- hte-matrix ---
export type MatrixCell = { name?: string } & Record<string, string | number | undefined>;
export interface MatrixData {
    title?: string; strategy?: string;
    fixed_components: Array<{ name?: string; eq?: number; mw?: number; total_mmol: number; total_mass_mg: number }>;
    variables: Record<string, Array<string | MatrixCell>>;
    matrix: Array<Record<string, string | MatrixCell>>;
    yields: Array<number | null>;
    scale_mmol?: number; vol_per_vial_ul?: number; overage_percent?: number; total_reactions: number; calc_reactions: number; total_master_vol_ul: number;
}

// --- org-helper ---
type OrganicNumber = 'atom_economy' | 'catalyst_mmol' | 'column_diameter_cm' | 'column_volume_ml' | 'concentration' | 'crude_mass_mg' | 'current_mA' | 'delta_cv' | 'e_factor' | 'electrons_z' | 'faradaic_efficiency' | 'molarity' | 'pmi' | 'product_integral' | 'product_mass_g' | 'product_mass_mg' | 'product_mmol' | 'product_mw' | 'product_protons' | 'recovered_mass_mg' | 'recovery_percent' | 'rf_impurity' | 'rf_product' | 'silica_height_cm' | 'solvent_vol_ml' | 'standard_integral' | 'standard_mass_mg' | 'standard_mw' | 'standard_protons' | 'stoichiometry_ratio' | 'target_product_mw' | 'theory_max_mmol' | 'theory_mmol' | 'time_hours' | 'titrant_vol_ml' | 'tof' | 'ton' | 'total_coulombs' | 'total_reactants_mw' | 'total_reagents_mass_g' | 'total_solvent_mass_g' | 'yield_percent';
export type OrganicData = Record<OrganicNumber, number> & { type: string; title?: string; difficulty?: string; solvent_name?: string; standard_name?: string; titrant_name?: string };

/** A SMILES with a backslash, a quote or a # is put in quotes, so that YAML can read it. */
export function quoteSmiles(source: string): string {
    return source.replace(/smiles:\s*(.*)$/gm, (match: string, p1: string) => {
        let s = p1.trim();
        if (!s) return match;
        let comment = "";
        const commentMatch = s.match(/(\s+#.*)$/);
        if (commentMatch) { comment = commentMatch[1]; s = s.substring(0, s.length - comment.length).trim(); }
        if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.substring(1, s.length - 1);
        s = s.replace(/\\"/g, '"').replace(/'/g, "''");
        return `smiles: '${s}'${comment}`;
    });
}

// --- chem-eln ---
export interface ElnRow {
    name?: string; smiles?: string; formula?: string; role?: Role; is_limiting?: boolean; ghs?: string[];
    eq?: number; mw?: number; mass?: number; mmol?: number; volume?: number; density?: number; molarity?: number; purity?: number;
    theory_mmol?: number; theory_mass?: number; mass_isolated?: number; mmol_isolated?: number; yield?: number | string;
    [k: string]: unknown;
}
export interface ElnData {
    title?: string; code?: string; project?: string; status?: string; date?: string; locked?: boolean; changes?: unknown;
    reactants: ElnRow[]; products: ElnRow[];
    solvent?: string; solvent_volume?: string | number; temperature?: string; duration?: string; atmosphere?: string;
    [k: string]: unknown;
}
