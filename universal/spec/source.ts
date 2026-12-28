// File sources for spectra: files picked from the device (single files or a whole Bruker/Varian folder),
// or the app's own storage (folder on disk or browser).
export interface FileSource {
    readonly kind: 'store' | 'local';
    read(path: string): Promise<string>;
    readBinary(path: string): Promise<ArrayBuffer>;
    exists(path: string): Promise<boolean>;
    list(path: string): Promise<{ files: string[]; folders: string[] }>;
    isFolder(path: string): Promise<boolean>;
}

export const normalizePath = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\.?\/|\/$/g, '');
export const baseName = (p: string) => p.split('/').filter((s) => s).pop() || p;
export const dirName = (p: string) => { const i = p.lastIndexOf('/'); return i > 0 ? p.substring(0, i) : ''; };
export const extOf = (p: string) => { const b = baseName(p); const i = b.lastIndexOf('.'); return i > 0 ? b.substring(i + 1).toLowerCase() : ''; };
export const joinPath = (a: string, b: string) => normalizePath(a ? `${a}/${b}` : b);

/** Files chosen with <input type=file> (optionally a whole folder via webkitdirectory). */
export class LocalSource implements FileSource {
    readonly kind = 'local' as const;
    private files = new Map<string, File>();
    /** Files, or files with their path inside a dropped folder. */
    constructor(list: Array<File | { file: File; path: string }>) {
        for (const it of list) {
            const f = it instanceof File ? it : it.file;
            const rel = it instanceof File ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name) : it.path;
            this.files.set(normalizePath(rel), f);
        }
    }
    get paths() { return [...this.files.keys()]; }
    private get(p: string) {
        const f = this.files.get(normalizePath(p));
        if (!f) throw new Error(`File not found: ${p}`);
        return f;
    }
    read(p: string) { return this.get(p).text(); }
    readBinary(p: string) { return this.get(p).arrayBuffer(); }
    async exists(p: string) { return this.files.has(normalizePath(p)); }
    async isFolder(p: string) { const pre = normalizePath(p) + '/'; return [...this.files.keys()].some((k) => k.startsWith(pre)); }
    async list(p: string) {
        const pre = p ? normalizePath(p) + '/' : '';
        const files: string[] = [], folders = new Set<string>();
        for (const k of this.files.keys()) {
            if (!k.startsWith(pre)) continue;
            const rest = k.substring(pre.length);
            const slash = rest.indexOf('/');
            if (slash < 0) files.push(k); else folders.add(pre + rest.substring(0, slash));
        }
        return { files, folders: [...folders] };
    }
}

/** Minimal view of the app store (folder on disk / IndexedDB). */
export interface AppStoreLike {
    list(dir: string): Promise<{ name: string; path: string; kind: 'file' | 'dir' }[]>;
    read(path: string): Promise<string>;
    readBlob(path: string): Promise<Blob>;
    stat(path: string): Promise<{ kind: 'file' | 'dir' } | null>;
}

export class StoreSource implements FileSource {
    readonly kind = 'store' as const;
    constructor(private s: AppStoreLike) {}
    read(p: string) { return this.s.read(normalizePath(p)); }
    async readBinary(p: string) { return (await this.s.readBlob(normalizePath(p))).arrayBuffer(); }
    async exists(p: string) { return !!(await this.s.stat(normalizePath(p)).catch(() => null)); }
    async isFolder(p: string) { const st = await this.s.stat(normalizePath(p)).catch(() => null); return !!st && st.kind === 'dir'; }
    async list(p: string) {
        const e = await this.s.list(normalizePath(p));
        return { files: e.filter((x) => x.kind === 'file').map((x) => x.path), folders: e.filter((x) => x.kind === 'dir').map((x) => x.path) };
    }
}

/** Everything dropped on the page, with folders walked (a whole Bruker/Varian experiment folder can be dropped). */
export async function filesFromDrop(dt: DataTransfer): Promise<{ items: Array<{ file: File; path: string }>; folder: boolean }> {
    type Entry = { isFile: boolean; isDirectory: boolean; name: string; file?: (ok: (f: File) => void, err: (e: unknown) => void) => void; createReader?: () => { readEntries: (ok: (e: Entry[]) => void, err: (e: unknown) => void) => void } };
    const entries: Entry[] = [];
    for (const it of Array.from(dt.items ?? [])) {
        const e = (it as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.();
        if (e) entries.push(e);
    }
    if (!entries.length) return { items: Array.from(dt.files ?? []).map((f) => ({ file: f, path: f.name })), folder: false };
    const out: Array<{ file: File; path: string }> = [];
    const walk = async (e: Entry, prefix: string): Promise<void> => {
        const path = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.isFile && e.file) { out.push({ file: await new Promise<File>((ok, err) => e.file!(ok, err)), path }); return; }
        if (e.isDirectory && e.createReader) {
            const r = e.createReader();
            for (;;) { // readEntries returns the folder in chunks
                const batch = await new Promise<Entry[]>((ok, err) => r.readEntries(ok, err));
                if (!batch.length) break;
                for (const c of batch) await walk(c, path);
            }
        }
    };
    for (const e of entries) await walk(e, '');
    return { items: out, folder: entries.some((e) => e.isDirectory) };
}

/** A folder on disk, read on demand through the desktop app (no copying, no browser upload prompt). */
export interface DiskApi {
    list(root: string, rel: string): Promise<Array<{ name: string; dir: boolean }>>;
    read(root: string, rel: string): Promise<Uint8Array>;
}
export class DiskSource implements FileSource {
    readonly kind = 'local' as const;
    /** `parent` = the folder that contains the chosen folder `name`; paths look like "name/1/fid" (as for a picked folder) */
    constructor(private api: DiskApi, private parent: string, readonly name: string) {}
    private async bytes(p: string) { return this.api.read(this.parent, normalizePath(p)); }
    async read(p: string) { return new TextDecoder().decode(await this.bytes(p)); }
    async readBinary(p: string) { const b = await this.bytes(p); return b.slice().buffer as ArrayBuffer; }
    async exists(p: string) {
        const n = normalizePath(p); if (!n) return true;
        const parent = dirName(n);
        if (!parent && n !== this.name) return false;
        try { return (await this.api.list(this.parent, parent)).some((e) => e.name === baseName(n)); } catch { return false; }
    }
    async isFolder(p: string) {
        const n = normalizePath(p); if (!n || n === this.name) return true;
        try { return (await this.api.list(this.parent, dirName(n))).some((e) => e.name === baseName(n) && e.dir); } catch { return false; }
    }
    async list(p: string) {
        const n = normalizePath(p);
        if (!n) return { files: [], folders: [this.name] };
        const rows = await this.api.list(this.parent, n);
        return { files: rows.filter((r) => !r.dir).map((r) => joinPath(n, r.name)), folders: rows.filter((r) => r.dir).map((r) => joinPath(n, r.name)) };
    }
}

/**
 * Any place on disk by its full path (desktop app, read-only), used to find the raw data behind a .mnova document.
 * Paths are encoded, because normalizePath() would strip the leading slashes of a share or a Unix path.
 */
export class AbsoluteSource implements FileSource {
    readonly kind = 'local' as const;
    constructor(private api: DiskApi) {}
    static encode(p: string) { return p.replace(/\\/g, '/').replace(/^\/\//, 'UNC:/').replace(/^\//, 'ROOT:/'); }
    private at(p: string): [string, string] {
        const u = /^UNC:\/([^/]+\/[^/]+)\/?(.*)$/.exec(p); if (u) return ['//' + u[1] + '/', u[2]];
        const r = /^ROOT:\/(.*)$/.exec(p); if (r) return ['/', r[1]];
        const d = /^([A-Za-z]:)\/?(.*)$/.exec(p); if (d) return [d[1] + '/', d[2]];
        throw new Error('Not a full path: ' + p);
    }
    async readBinary(p: string) { const b = await this.api.read(...this.at(p)); return b.slice().buffer as ArrayBuffer; }
    async read(p: string) { return new TextDecoder().decode(await this.readBinary(p)); }
    async list(p: string) {
        const rows = await this.api.list(...this.at(p)); const base = p.replace(/\/$/, '');
        return { files: rows.filter((r) => !r.dir).map((r) => `${base}/${r.name}`), folders: rows.filter((r) => r.dir).map((r) => `${base}/${r.name}`) };
    }
    async exists(p: string) { const l = await this.list(dirName(p)).catch(() => null); return !!l && [...l.files, ...l.folders].includes(p); }
    async isFolder(p: string) { return this.list(p).then(() => true, () => false); }
}
