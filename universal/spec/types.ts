// ─────────────────────────────────────────────────────────────
//  ChemSpec – core types (ported from the ChemSpec Obsidian plugin)
// ─────────────────────────────────────────────────────────────
import type { Mol } from './mol';

export type SpecKind = 'NMR' | 'IR' | 'RAMAN' | 'UVVIS' | 'MS' | 'XRD' | 'CV' | 'CHROM' | 'XY';
export type PlotStyle = 'auto' | 'paper';

export interface ChemSpecSettings {
    plotStyle: PlotStyle;
    lineColor: string;
    integralColor: string;
    multipletColor: string;
    peakColor: string;
    lineWidth: number;
    numTicks: number;
    peakDecimals: number;
    showPeakLabels: boolean;
    showIntegrals: boolean;
    showMultiplets: boolean;
    showGrid: boolean;
    showLegend: boolean;
    pdataSubpath: string;
    brukerPreferFid: boolean;
    defaultLB: number;
    defaultZF: number;
    hotkeyPan: string;
    hotkeyZoom: string;
    hotkeyIntegrate: string;
    hotkeyMultiplet: string;
    hotkeyPeak: string;
    defaultNmrRangeMax: number;
    defaultNmrRangeMin: number;
    peakSensitivity: number;
    /** folders searched for the raw Bruker data behind a .mnova document (one per line) */
    nmrDataFolders: string;
    predictField: number;
}

export const DEFAULT_SPEC_SETTINGS: ChemSpecSettings = {
    plotStyle: 'auto', lineColor: '#1d4ed8', integralColor: '#16a34a', multipletColor: '#b45309', peakColor: '#be123c',
    lineWidth: 1.1, numTicks: 10, peakDecimals: 2, showPeakLabels: true, showIntegrals: true, showMultiplets: true, showGrid: false, showLegend: true,
    pdataSubpath: 'pdata/1', brukerPreferFid: false, defaultLB: 0.3, defaultZF: 2,
    hotkeyPan: 'p', hotkeyZoom: 'z', hotkeyIntegrate: 'i', hotkeyMultiplet: 'm', hotkeyPeak: 'k',
    defaultNmrRangeMax: 12, defaultNmrRangeMin: -1, peakSensitivity: 8, nmrDataFolders: '', predictField: 400,
};

/** Raw complex time-domain data (Bruker / Varian FID). */
export interface FidData {
    re: Float64Array;
    im: Float64Array;
    swHz: number;
    sfo1: number;
    sf: number;
    grpdly: number;
    conjugate?: boolean;
}

export interface Spectrum {
    kind: SpecKind;
    title: string;
    source: string;
    format: string;
    x: Float64Array;
    y: Float64Array;
    yi?: Float64Array;
    fid?: FidData;
    xLabel: string;
    yLabel: string;
    xReversed: boolean;
    stick?: boolean;
    peaksDown?: boolean;
    nucleus?: string;
    solvent?: string;
    sf?: number;
    meta: [string, string][];
    cycleBreaks?: number[];
    channels?: { name: string; y: Float64Array }[];
    /** results stored in the file by other programs (applied when the document is created) */
    attached?: { integrals?: [number, number, number][]; nmrkit?: string };
}

export interface ProcParams {
    lb: number; zf: number; ph0: number; ph1: number; pivot: number; baseline: number; ref: number; cycle: number; channel: number;
}

export const DEFAULT_PROC: ProcParams = { lb: 0.3, zf: 2, ph0: 0, ph1: 0, pivot: NaN, baseline: 0, ref: 0, cycle: 0, channel: 0 };

export interface Integral { from: number; to: number; }
export interface Multiplet { from: number; to: number; center: number; mult: string; J: number[]; peaks: number[]; }
export interface Mark { x: number; y: number; label: string; }
export interface AssignLabel { x: number; atoms: number[]; label: string; pred?: number; kind: 'mult' | 'peak'; }

export interface StructureInfo {
    data: string;
    molfile: string | null;
    name?: string;
    pos: { fx: number; fy: number; fw: number };
    numbers: boolean;
}

export interface Annotations {
    peaks: number[];
    integrals: Integral[];
    multiplets: Multiplet[];
    marks: Mark[];
    assign: AssignLabel[];
    intRef: { kind: 'int' | 'mult'; index: number; value: number } | null;
}

export const emptyAnnotations = (): Annotations => ({ peaks: [], integrals: [], multiplets: [], marks: [], assign: [], intRef: null });

export interface ViewState { x0: number; x1: number; ys: number; yOff: number; yMin: number; yMax: number; }

export interface DocCache { fftKey?: string; re?: Float64Array; im?: Float64Array; x?: Float64Array; hilbert?: Float64Array; }

export interface SpecDoc {
    id: string;
    spec: Spectrum;
    proc: ProcParams;
    ann: Annotations;
    useFid: boolean;
    saveTarget: string;
    originPath: string;
    view?: ViewState;
    dirty: boolean;
    color?: string;
    structure?: StructureInfo;
    mol?: Mol | null;
    predicted?: boolean;
    px: Float64Array;
    py: Float64Array;
    yMaxAbs: number;
    /** height that fills the plot: the tallest line that is not solvent or water */
    yDisp: number;
    cache: DocCache;
}

export interface SolventRef { name: string; aliases: string[]; h: number[]; c: number[]; }

export const SOLVENTS: SolventRef[] = [
    { name: 'CDCl₃', aliases: ['cdcl3', 'chloroform'], h: [7.26], c: [77.16] },
    { name: 'DMSO-d₆', aliases: ['dmso'], h: [2.50], c: [39.52] },
    { name: 'CD₃OD', aliases: ['cd3od', 'meod', 'methanol'], h: [3.31], c: [49.00] },
    { name: 'CD₃CN', aliases: ['cd3cn', 'acetonitrile', 'acn'], h: [1.94], c: [118.26, 1.32] },
    { name: 'Acetone-d₆', aliases: ['acetone'], h: [2.05], c: [29.84, 206.26] },
    { name: 'D₂O', aliases: ['d2o', 'h2o+d2o'], h: [4.79], c: [] },
    { name: 'C₆D₆', aliases: ['c6d6', 'benzene'], h: [7.16], c: [128.06] },
    { name: 'CD₂Cl₂', aliases: ['cd2cl2', 'dcm', 'methylene'], h: [5.32], c: [53.84] },
    { name: 'THF-d₈', aliases: ['thf'], h: [3.58, 1.72], c: [67.21, 25.31] },
    { name: 'Toluene-d₈', aliases: ['tol', 'toluene'], h: [2.08], c: [20.43] },
    { name: 'Pyridine-d₅', aliases: ['pyr', 'pyridine'], h: [8.74], c: [150.35] },
    { name: 'TMS', aliases: ['tms'], h: [0], c: [0] },
    { name: 'DMF-d₇', aliases: ['dmf'], h: [8.03, 2.92, 2.75], c: [163.15, 34.89, 29.76] },
];

export const KIND_LABEL: Record<SpecKind, string> = {
    NMR: 'NMR', IR: 'IR', RAMAN: 'Raman', UVVIS: 'UV-Vis', MS: 'MS', XRD: 'XRD', CV: 'CV', CHROM: 'LC/GC', XY: 'XY',
};

/** Residual water, ¹H (Fulmer et al., Organometallics 2010, 29, 2176). */
export const WATER: Record<string, number> = { 'CDCl₃': 1.56, 'DMSO-d₆': 3.33, 'CD₃OD': 4.87, 'CD₃CN': 2.13, 'Acetone-d₆': 2.84, 'C₆D₆': 0.40, 'CD₂Cl₂': 1.52, 'THF-d₈': 2.46, 'Toluene-d₈': 0.43, 'Pyridine-d₅': 4.96, 'D₂O': 4.79, 'DMF-d₇': 3.49 };

export function solventByName(name: string | undefined): SolventRef | undefined {
    const n = (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return n ? SOLVENTS.find((q) => q.name !== 'TMS' && q.aliases.some((a) => n.includes(a.replace(/[^a-z0-9]/g, '')))) : undefined;
}

/** "¹H · 400 MHz · CDCl₃" for headings and lists. */
export function nmrLabel(s: Spectrum, withField = true): string {
    const nuc = (s.nucleus || '').replace(/^\d+/, (n) => [...n].map((c) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+c]).join(''));
    return [nuc, withField && s.sf ? `${s.sf.toFixed(0)} MHz` : '', solventByName(s.solvent)?.name || s.solvent || ''].filter((q) => q).join(' · ');
}
