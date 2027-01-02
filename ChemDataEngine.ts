// ChemDataEngine.ts
// NOTICE: We removed the top-level import of 'openchemlib'.
// It is now loaded dynamically in the background to prevent Obsidian startup lag.

import type * as OclModule from 'openchemlib';
export type Ocl = typeof OclModule;
export type OclMolecule = OclModule.Molecule;

export class ChemDataEngine {
    private static OCL: Ocl | null = null;
    private static resourcesOk = false;

    /**
     * Non-blocking background loader. 
     * Call `ChemDataEngine.init()` in your main.ts `onload()` without awaiting it.
     */
    private static loading: Promise<void> | null = null;
    static init(): Promise<void> {
        if (!ChemDataEngine.loading) ChemDataEngine.loading = ChemDataEngine.load();
        return ChemDataEngine.loading;
    }
    private static async load() {
        if (!ChemDataEngine.OCL) {
            try {
                // Dynamically import the heavy library off the main startup thread
                const OCL: Ocl = await import('openchemlib');
                // OpenChemLib >= 9 needs its static resources registered before MoleculeProperties /
                // ToxicityPredictor / conformers work; without this every property call throws and the
                // ELN falls back to the slow headless-Ketcher path ("Calculating..." for ~5 s).
                ChemDataEngine.OCL = OCL;
                if (!ChemDataEngine.resourcesOk) {
                    try {
                        const res = await import('./node_modules/openchemlib/dist/resources.json');
                        OCL.Resources.register(res.default ?? res);
                        ChemDataEngine.resourcesOk = true;
                    } catch (e) { console.error("ChemEdit: OpenChemLib resources not loaded", e); }
                }
            } catch (e) {
                console.error("ChemEdit: Failed to lazy-load OpenChemLib", e);
            }
        }
    }

    /** The lazily-loaded OpenChemLib module (null until init() resolved). */
    static getOCL(): Ocl | null { return ChemDataEngine.OCL; }

    static getPropertiesFromSmiles(smiles: string) {
        if (!ChemDataEngine.OCL) { void ChemDataEngine.init(); return null; }
        try {
            let cleanSmiles = smiles.split(' |')[0].trim();
            const s = cleanSmiles.includes('>>') ? cleanSmiles.split('>>')[1] : cleanSmiles;
            
            // OCL Bug #4 Patch: Strip directional stereo bonds before calculating properties 
            // so OpenChemLib doesn't add implicit hydrogens to conjugated rings.
            const sForMw = s.replace(/[/\\]/g, '');
            
            const mol = ChemDataEngine.OCL.Molecule.fromSmiles(sForMw);
            return ChemDataEngine.extractProps(ChemDataEngine.OCL, mol);
        } catch  {
            return null; // Fails gracefully if it hits complex transition metals like Pd/Fe
        }
    }

    static getPropertiesFromMolblock(molblock: string) {
        if (!ChemDataEngine.OCL) { void ChemDataEngine.init(); return null; }
        try {
            const mol = ChemDataEngine.OCL.Molecule.fromMolfile(molblock);
            return ChemDataEngine.extractProps(ChemDataEngine.OCL, mol);
        } catch  {
            return null;
        }
    }

    private static extractProps(OCL: Ocl, mol: OclMolecule) {
        const formulaObj = mol.getMolecularFormula();
        const props = new OCL.MoleculeProperties(mol);
        
        let alerts: string[] = [];
        {
            const toxicity = new OCL.ToxicityPredictor();
            if (toxicity.assessRisk(mol, OCL.ToxicityPredictor.TYPE_MUTAGENIC) > 0) alerts.push("Mutagenic");
            if (toxicity.assessRisk(mol, OCL.ToxicityPredictor.TYPE_TUMORIGENIC) > 0) alerts.push("Tumorigenic");
            if (toxicity.assessRisk(mol, OCL.ToxicityPredictor.TYPE_IRRITANT) > 0) alerts.push("Irritant");
            if (toxicity.assessRisk(mol, OCL.ToxicityPredictor.TYPE_REPRODUCTIVE_EFFECTIVE) > 0) alerts.push("Reproductive");
        }

        return {
            mw: formulaObj.absoluteWeight,
            formula: formulaObj.formula,
            logp: props.logP,
            tpsa: props.polarSurfaceArea,
            hbd: props.donorCount,
            hba: props.acceptorCount,
            rotatableBonds: props.rotatableBondCount,
            alerts: alerts.length > 0 ? alerts.join(", ") : "None"
        };
    }

    static isSubstructureMatch(targetSmiles: string, querySmilesOrSmarts: string): boolean {
        if (!ChemDataEngine.OCL) return false;
        try {
            if (!targetSmiles || !querySmilesOrSmarts) return false;
            const smilesList = targetSmiles.includes('>>') ? targetSmiles.split('>>').flatMap((s: string) => s.split('.')) : targetSmiles.split('.');

            const OCL = ChemDataEngine.OCL;
            let queryMol: OclMolecule;
            try { 
                const qForMatch = querySmilesOrSmarts.replace(/[/\\]/g, '');
                queryMol = ChemDataEngine.OCL.Molecule.fromSmiles(qForMatch); 
            } 
            catch { 
                queryMol = new OCL.SmilesParser({ smartsMode: 'smarts' }).parseMolecule(querySmilesOrSmarts); 
            }
            
            queryMol.setFragment(true); 
            const searcher = new OCL.SSSearcher();
            searcher.setFragment(queryMol);

            for (let smi of smilesList) {
                if (!smi) continue;
                try {
                    const cleanSmi = smi.split(' |')[0].trim();
                    const sForMatch = cleanSmi.replace(/[/\\]/g, '');
                    const targetMol = OCL.Molecule.fromSmiles(sForMatch);
                    searcher.setMolecule(targetMol);
                    if (searcher.isFragmentInMolecule()) return true;
                } catch { /* not needed here */ }
            }
            return false;
        } catch  { 
            return false; 
        }
    }

    static molToSmiles(molBlock: string): string {
        if (!ChemDataEngine.OCL) return "";
        try {
            const mol = ChemDataEngine.OCL.Molecule.fromMolfile(molBlock);
            return mol.toIsomericSmiles();
        } catch  { 
            return ""; 
        }
    }
}