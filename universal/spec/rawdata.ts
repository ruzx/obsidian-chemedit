// ─────────────────────────────────────────────────────────────
//  Finds the original Bruker data behind a .mnova document.
// ─────────────────────────────────────────────────────────────
import { AbsoluteSource, DiskApi, FileSource, baseName, dirName, joinPath } from './source';
import { brukerParams } from './vendors';
import type { MnovaRecord } from './mnova';

export interface RawPlace { src: FileSource; dir: string; }

const isDisk = (p: string) => /^([A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(p);
const slash = (p: string) => p.trim().replace(/\\/g, '/').replace(/\/+$/, '');

export const dataRoots = (setting: string) => setting.split(/[\n;,]/).map(slash).filter((p) => p);

/** Same experiment? The folder name alone can be reused, so the acquisition time is compared too. */
async function matches(src: FileSource, dir: string, r: MnovaRecord): Promise<boolean> {
    if (!(await src.exists(joinPath(dir, 'acqus')).catch(() => false))) return false;
    const want = r.acqus.get('DATE'); if (!want) return true;
    try { const have = brukerParams(await src.read(joinPath(dir, 'acqus'))).get('DATE'); return !have || have === want; } catch { return false; }
}

/** Folders "name/expno" below the root, looking at most `depth` levels down. */
async function below(src: FileSource, root: string, r: MnovaRecord, depth: number): Promise<string | null> {
    let level = [root];
    for (let d = 0; d <= depth && level.length; d++) {
        for (const p of level) { const c = `${p}/${r.name}/${r.expno}`; if (await matches(src, c, r)) return c; }
        if (d === depth) break;
        const next: string[] = [];
        for (const p of level) {
            const l = await src.list(p).catch(() => ({ folders: [] as string[], files: [] as string[] }));
            // an experiment folder is not worth entering; its number alone says nothing, "400" and "500" are often instruments
            if (l.files.some((f) => /^(acqus?|fid|ser)$/.test(baseName(f)))) continue;
            next.push(...l.folders.filter((f) => !baseName(f).startsWith('.')));
            if (next.length > 400) break;
        }
        level = next.slice(0, 400);
    }
    return null;
}

/**
 * Looks next to the document, then (desktop app) in the folders from the settings, then at the recorded
 * place. A recorded network share is only opened when it lies inside a folder the user listed: a document from
 * somebody else must not be able to make the computer contact an unknown server.
 */
export async function findRawData(src: FileSource, docPath: string, r: MnovaRecord, roots: string[], api?: DiskApi): Promise<RawPlace | null> {
    let up = dirName(docPath);
    for (let i = 0; i < 4; i++) {
        for (const c of [up, joinPath(up, r.expno), joinPath(up, `${r.name}/${r.expno}`)]) {
            const p = c.split('/').filter((q) => q);
            if (p.slice(-1)[0] === r.expno && await matches(src, c, r)) return { src, dir: c };
        }
        if (!up) break; up = dirName(up);
    }
    if (!api) return null;
    const disk = new AbsoluteSource(api);
    const folder = slash(r.folder);
    const listed = roots.filter(isDisk);
    const allowed = /^[A-Za-z]:\//.test(folder) || listed.some((q) => (folder + '/').toLowerCase().startsWith(q.toLowerCase() + '/'));
    if (folder && allowed) { const d = AbsoluteSource.encode(folder); if (await matches(disk, d, r)) return { src: disk, dir: d }; }
    for (const q of listed) { const hit = await below(disk, AbsoluteSource.encode(q), r, 2); if (hit) return { src: disk, dir: hit }; }
    return null;
}
