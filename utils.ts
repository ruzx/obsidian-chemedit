// utils.ts
import { Notice, App, MarkdownView, TFile, normalizePath, sanitizeHTMLToDom } from 'obsidian';
import { Section, blocksOf, locate } from './universal/chem/block';
import { JOURNAL_STYLES, JournalId } from './universal/chem/journals';
import { createRoot as reactCreateRoot } from 'react-dom/client';

// React 18 root factory (kept as an exported variable for backwards compatibility)
export const createRoot = reactCreateRoot;

/** Coordinate files: shown in 3D, in notes and in a tab of their own. */
export const EXTS_3D = ['xyz', 'pdb', 'ent', 'cif', 'mmcif', 'mol2'];

/** New text file; makes its folder first (a new vault has none of them yet). */
export async function createFile(app: App, path: string, text: string): Promise<TFile> {
    const p = normalizePath(path), dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    if (dir && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir).catch(() => {});
    return app.vault.create(p, text);
}

/** Colours of drawings for the Obsidian theme of now. A dark-on-dark or white-on-white choice becomes its readable partner. */
export function readableTheme(s: { lightTheme: string; darkTheme: string }): string {
    const dark = activeDocument.body.hasClass('theme-dark');
    const swap: Record<string, string> = dark ? { light: 'dark', oldschool: 'dark', solarized: 'solarized-dark' } : { dark: 'light', 'solarized-dark': 'solarized' };
    const t = dark ? s.darkTheme : s.lightTheme;
    return swap[t] ?? t;
}

/** Bonds and carbon in the text colour of the note instead of fixed white or black: a PDF from a dark vault stays readable. */
export function inkOfNote(svg: SVGElement, theme: string): void {
    const ink = ({ dark: '#ffffff', light: '#222222', oldschool: '#000000' } as Record<string, string>)[theme];
    if (!ink) return;
    svg.querySelectorAll('*').forEach((el) => {
        if (el.closest('mask')) return; // there, white means "visible"
        for (const a of ['stroke', 'fill', 'stop-color']) if (el.getAttribute(a)?.toLowerCase() === ink) el.setAttribute(a, 'currentColor');
        const st = el.getAttribute('style');
        if (st?.toLowerCase().includes(ink)) el.setAttribute('style', st.replace(new RegExp(ink, 'gi'), 'currentColor'));
    });
}

/** Class of a single drawing in a note: on the left (frame as wide as the drawing) or in the middle. */
export const drawingClass = (position: string): string => position === 'center' ? 'chemedit-drawing-center' : 'chemedit-drawing-left';

// ---------------------------------------------------------------------------
// Unicode-safe base64 (replaces deprecated escape/unescape)
// ---------------------------------------------------------------------------
export function utf8ToBase64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000)));
    return btoa(bin);
}
export function base64ToUtf8(b64: string): string {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
}

export function embedDataInSvg(svgStr: string, data: string, format: string): string {
    try {
        const base64Data = utf8ToBase64(data);
        const injection = `\n<desc id="ketcher-data" data-format="${format}">${base64Data}</desc>\n`;
        if (svgStr.includes('id="ketcher-data"')) return svgStr.replace(/<desc id="ketcher-data"[^>]*>.*?<\/desc>/is, injection);
        return svgStr.replace(/(<svg[^>]*>)/i, `$1${injection}`);
    } catch  { return svgStr; }
}

export function extractDataFromSvg(svgStr: string): { format: string, data: string } | null {
    const match = svgStr.match(/<desc id="ketcher-data" data-format="([^"]+)">([\s\S]*?)<\/desc>/i);
    if (match) { try { return { format: match[1], data: base64ToUtf8(match[2].trim()) }; } catch  { return null; } }
    return null;
}

export function namespaceSvgIds(svgText: string): string {
    const uniquePrefix = `k-${Math.random().toString(36).substring(2, 9)}-`;
    return svgText
        .replace(/\bid="(?!ketcher-data)([^"]+)"/g, `id="${uniquePrefix}$1"`)
        .replace(/\bid='(?!ketcher-data)([^']+)'/g, `id='${uniquePrefix}$1'`)
        .replace(/(xlink:href|href)="#([^"]+)"/g, `$1="#${uniquePrefix}$2"`)
        .replace(/(xlink:href|href)='#([^']+)'/g, `$1='#${uniquePrefix}$2'`)
        .replace(/url\(#([^)]+)\)/g, `url(#${uniquePrefix}$1)`);
}

/**
 * New ids for the gradients, masks and arrowheads inside `el`. Two drawings with the same ids share the first one;
 * when that one is hidden (the other view of a note), the bonds and arrowheads of the second one disappear.
 */
export function uniqueIds<T extends Element>(el: T): T {
    const ids = new Map<string, string>(), prefix = `c${Math.random().toString(36).substring(2, 9)}-`;
    el.querySelectorAll('svg [id]').forEach(n => { if (/^ketcher-data/.test(n.id)) return; ids.set(n.id, prefix + n.id); n.id = prefix + n.id; });
    if (!ids.size) return el;
    el.querySelectorAll('svg, svg *').forEach(n => {
        for (const a of Array.from(n.attributes)) {
            if (a.value.includes('url(')) a.value = a.value.replace(/url\((["']?)#([^"')]+)\1\)/g, (all: string, _q: string, id: string) => ids.has(id) ? `url(#${ids.get(id)})` : all);
            else if (/href$/.test(a.name) && a.value[0] === '#' && ids.has(a.value.slice(1))) a.value = `#${ids.get(a.value.slice(1))}`;
        }
    });
    return el;
}

// ---------------------------------------------------------------------------
// Safe DOM helpers (no innerHTML / outerHTML anywhere in the plugin)
// ---------------------------------------------------------------------------
const SVG_NS = 'http://www.w3.org/2000/svg';

function stripActiveContent(root: Element) {
    root.querySelectorAll('script, foreignObject, iframe, object, embed').forEach(n => n.remove());
    const walk = (e: Element) => {
        for (const a of Array.from(e.attributes)) {
            if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) e.removeAttribute(a.name);
        }
        for (const c of Array.from(e.children)) walk(c);
    };
    walk(root);
}

/** Parse an SVG string (e.g. from Ketcher) into a detached element owned by `doc`. */
export function parseSvg(svg: string, doc: Document = activeDocument): SVGSVGElement | null {
    if (!svg) return null;
    let text = svg.trim().replace(/^<\?xml[^>]*>\s*/i, '').replace(/^<!DOCTYPE[^>]*>\s*/i, '');
    if (!/^<svg\b[^>]*\sxmlns=/i.test(text)) text = text.replace(/^<svg\b/i, `<svg xmlns="${SVG_NS}"`);
    if (/xlink:/.test(text) && !/\sxmlns:xlink=/.test(text)) text = text.replace(/^<svg\b/i, '<svg xmlns:xlink="http://www.w3.org/1999/xlink"');
    const parsed = new DOMParser().parseFromString(text, 'image/svg+xml');
    const root = parsed.documentElement;
    if (!root || root.nodeName.toLowerCase() !== 'svg' || parsed.getElementsByTagName('parsererror').length) return null;
    stripActiveContent(root);
    return doc.importNode(root, true) as unknown as SVGSVGElement;
}

/** Replace the content of `el` with an SVG string. Returns the inserted <svg> (or null). */
export function setSvg(el: Element, svg: string): SVGSVGElement | null {
    el.empty();
    const node = parseSvg(svg, el.ownerDocument);
    if (node) el.appendChild(node);
    return node;
}

/** Sanitised HTML -> nodes, parsed in the right context for table elements. */
export function htmlToFragment(html: string, contextTag = 'div'): DocumentFragment {
    const tag = contextTag.toLowerCase();
    let wrapped = html; let path: string[] = [];
    if (tag === 'table') { wrapped = `<table>${html}</table>`; path = ['table']; }
    else if (tag === 'tbody' || tag === 'thead' || tag === 'tfoot') { wrapped = `<table><${tag}>${html}</${tag}></table>`; path = ['table', tag]; }
    else if (tag === 'tr') { wrapped = `<table><tbody><tr>${html}</tr></tbody></table>`; path = ['table', 'tbody', 'tr']; }
    const frag = sanitizeHTMLToDom(wrapped);
    if (!path.length) return frag;
    let node: Element | null = frag.querySelector(path[0]);
    for (const p of path.slice(1)) node = node ? node.querySelector(`:scope > ${p}`) : null;
    const out = createFragment();
    if (node) while (node.firstChild) out.appendChild(node.firstChild);
    return out;
}

/** Replace the content of `el` with sanitised HTML. */
export function setHtml(el: Element, html: string): void {
    el.empty();
    el.appendChild(htmlToFragment(String(html ?? ''), el.tagName));
}

/** Append sanitised HTML to `el`. */
export function appendHtml(el: Element, html: string): void {
    el.appendChild(htmlToFragment(String(html ?? ''), el.tagName));
}

export function createErrorCard(msg: string): HTMLElement {
    const div = createDiv({ cls: 'chemedit-error-card' });
    div.appendText('🧪 ');
    div.createEl('b', { text: msg });
    div.createEl('br');
    div.createSpan({ cls: 'color-text-muted chemedit-error-card-hint', text: 'Double-click to open editor' });
    return div;
}

/** Drawing options of Ketcher for a style of chem/journals.ts, at the scale used for ACS so far (ACS itself is unchanged). */
export function getKetcherStyleSettings(styleName: string): Record<string, string | number> {
    if (styleName === 'acs1996') return { bondThickness: 1.2, bondLength: 20, stereoBondWidth: 3.0, fontsz: 10, fontszsub: 7, hashSpacing: 1.5 };
    const st = JOURNAL_STYLES[styleName as JournalId]?.style;
    if (!st) return {};
    const acs = JOURNAL_STYLES.acs1996.style;
    const k = (v: number, ofAcs: number, shown: number) => +(shown * (v / st.bondLength) / (ofAcs / acs.bondLength)).toFixed(2);
    return {
        bondThickness: k(st.lineWidth, acs.lineWidth, 1.2), bondLength: 20, stereoBondWidth: k(st.boldWidth, acs.boldWidth, 3), bondSpacing: st.bondSpacing,
        fontsz: k(st.labelSize, acs.labelSize, 10), fontszsub: k(st.labelSize, acs.labelSize, 7), hashSpacing: k(st.hashSpacing, acs.hashSpacing, 1.5),
    };
}

export function applyCDXMLStyle(cdxml: string, styleName: string): string {
    const st = JOURNAL_STYLES[styleName as JournalId]?.style;
    if (!st) return cdxml;
    const n = (v: number) => v.toFixed(2);
    const styleAttrs = ` BondLength="${n(st.bondLength)}" BondSpacing="${st.bondSpacing}" LineWidth="${n(st.lineWidth)}" BoldWidth="${n(st.boldWidth)}" MarginWidth="${n(st.marginWidth)}" HashSpacing="${n(st.hashSpacing)}" LabelSize="${st.labelSize}" CaptionSize="${st.captionSize}" LabelFont="3" CaptionFont="3" `;

    // 1. Force the root tags to uppercase (ChemDraw gets very angry if it's <cdxml>)
    let fixedCdxml = cdxml.replace(/<cdxml/i, '<CDXML').replace(/<\/cdxml>/i, '</CDXML>');
    
    // 2. Inject styles into the root tag safely
    const cdxmlTagRegex = /<CDXML([^>]*)>/i;
    const match = fixedCdxml.match(cdxmlTagRegex);
    
    if (match) {
        let attrs = match[1];
        // Strip out existing conflicting attributes
        attrs = attrs.replace(/\s*(BondLength|BondSpacing|LineWidth|BoldWidth|MarginWidth|HashSpacing|LabelSize|CaptionSize|LabelFont|CaptionFont)=["'][^"']*["']/gi, '');
        // Inject our style settings
        const newTag = `<CDXML ${styleAttrs} ${attrs}>`;
        fixedCdxml = fixedCdxml.replace(cdxmlTagRegex, newTag);
    }

    // 3. Ensure mandatory tables exist to prevent ChemDraw "nullptr" assertion crashes
    if (!fixedCdxml.includes('<fonttable>')) {
        const fontTable = `\n<fonttable>\n<font id="3" charset="utf-8" name="Arial"/>\n</fonttable>\n`;
        fixedCdxml = fixedCdxml.replace(/(<CDXML[^>]*>)/i, `$1${fontTable}`);
    }
    if (!fixedCdxml.includes('<colortable>')) {
        const colorTable = `\n<colortable>\n<color r="1" g="1" b="1"/>\n<color r="0" g="0" b="0"/>\n<color r="1" g="0" b="0"/>\n<color r="1" g="1" b="0"/>\n<color r="0" g="1" b="0"/>\n<color r="0" g="1" b="1"/>\n<color r="0" g="0" b="1"/>\n<color r="1" g="0" b="1"/>\n</colortable>\n`;
        fixedCdxml = fixedCdxml.replace(/(<CDXML[^>]*>)/i, `$1${colorTable}`);
    }
    
    return fixedCdxml;
}
/**
 * Returns the Markdown view that shows `sourcePath` (preferring the active one), so inline edits
 * are always written into the note that contains the code block, never into another open note.
 */
export function getMarkdownViewForPath(app: App, sourcePath: string): MarkdownView | null {
    const active = app.workspace.getActiveViewOfType(MarkdownView);
    if (active && (!sourcePath || active.file?.path === sourcePath)) return active;
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
        const v = leaf.view;
        if (v instanceof MarkdownView && v.file?.path === sourcePath) return v;
    }
    return null;
}

/**
 * Is the code block of `info` still in the note, and where? The note may have changed since the block was drawn, or since
 * a drawing window was opened: `info` is then moved to the lines of now. False (with a message): do not write.
 * exact = the whole block is replaced, so its text must still be the one that was shown.
 */
export function sameBlock(view: MarkdownView, ctx: { sourcePath: string }, info: Section, exact = false): boolean {
    if (view.file?.path === ctx.sourcePath) {
        const now = view.editor.getValue(), all = blocksOf(now), shown = blocksOf(info.text);
        const mine = shown.find((b) => b.start >= info.lineStart && b.end <= info.lineEnd + 1);
        const at = locate(now, info)
            // only its text changed (an earlier edit of this table): it is read again before writing
            ?? (!exact && mine && all.length === shown.length ? all.find((b) => b.start === mine.start && b.open === mine.open) : undefined);
        if (at) { info.lineStart = at.start; info.lineEnd = at.end; return true; }
    }
    new Notice("The note changed at the same time, so nothing was written. Please try again.");
    return false;
}

const BLACK = /^\s*(#000|#000000|black|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))\s*$/i;
const WHITE = /^\s*(#fff|#ffffff|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))\s*$/i;

/**
 * Recolour a rendered structure so it follows the theme: pure-black strokes/fills become
 * `currentColor` (heteroatom colours are kept) and a full-size white background rect is removed.
 */
export function makeSvgThemeAware(svg: SVGSVGElement): void {
    const vb = svg.viewBox?.baseVal;
    svg.querySelectorAll('rect').forEach((r) => {
        const fill = r.getAttribute('fill') || r.style.fill || '';
        if (!WHITE.test(fill)) return;
        const w = parseFloat(r.getAttribute('width') || '0'), h = parseFloat(r.getAttribute('height') || '0');
        const full = (r.getAttribute('width') || '').endsWith('%') || (vb && vb.width > 0 && w >= vb.width * 0.95 && h >= vb.height * 0.95);
        if (full) r.remove();
    });
    const all = [svg, ...Array.from(svg.querySelectorAll('*'))] as SVGElement[];
    for (const el of all) {
        for (const attr of ['fill', 'stroke']) {
            const v = el.getAttribute(attr);
            if (v && BLACK.test(v)) el.setAttribute(attr, 'currentColor');
        }
        const st = el.getAttribute('style');
        if (st && /(fill|stroke)\s*:\s*(#000\b|#000000|black|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))/i.test(st)) {
            el.setAttribute('style', st.replace(/(fill|stroke)(\s*:\s*)(#000000|#000\b|black|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\))/gi, '$1$2currentColor'));
        }
    }
    svg.addClass('chemedit-theme-aware');
}

/** SMILES from a PubChem property record. PubChem renamed IsomericSMILES to SMILES in 2025, so take whichever name is there. */
/** Properties of a note as text; empty, 0 and missing ones are left out. */
export function textProps(fm: Record<string, unknown> | undefined): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(fm ?? {})) {
        if (!v) continue;
        if (typeof v === 'string') out[k] = v;
        else if (typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
        else if (Array.isArray(v)) out[k] = v.join(', ');
    }
    return out;
}

/** True when a note has this tag in its properties. */
export function hasTagProp(fm: Record<string, unknown> | undefined, tag: string): boolean {
    const tags: unknown = fm?.tags;
    return Array.isArray(tags) ? tags.includes(tag) : tags === tag;
}

/** The first row of a property answer of PubChem. */
export const pubchemRow = (json: unknown): Record<string, unknown> | undefined =>
    (json as { PropertyTable?: { Properties?: Array<Record<string, unknown>> } } | null)?.PropertyTable?.Properties?.[0];

export function pubchemSmiles(props: Record<string, unknown> | undefined): string {
    for (const key of ['SMILES', 'IsomericSMILES', 'ConnectivitySMILES', 'CanonicalSMILES']) {
        const v = props?.[key];
        if (typeof v === 'string' && v) return v;
    }
    return '';
}

/** The SVG text of a picture made by Ketcher: a Blob, a data address or plain text, depending on its version. */
export async function svgTextOf(img: unknown): Promise<string> {
    if (typeof img === 'string') {
        if (img.startsWith('data:image/svg+xml;base64,')) return atob(img.split(',')[1]);
        if (img.startsWith('data:image/svg+xml;utf8,')) return decodeURIComponent(img.split(',')[1]);
        return img;
    }
    return img instanceof Blob ? img.text() : '';
}
