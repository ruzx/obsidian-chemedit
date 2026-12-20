// utils.ts
import { App, MarkdownView, sanitizeHTMLToDom } from 'obsidian';
import { createRoot as reactCreateRoot } from 'react-dom/client';

// React 18 root factory (kept as an exported variable for backwards compatibility)
export const createRoot: any = reactCreateRoot || null;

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
    } catch (e) { return svgStr; }
}

export function extractDataFromSvg(svgStr: string): { format: string, data: string } | null {
    const match = svgStr.match(/<desc id="ketcher-data" data-format="([^"]+)">([\s\S]*?)<\/desc>/i);
    if (match) { try { return { format: match[1], data: base64ToUtf8(match[2].trim()) }; } catch (e) { return null; } }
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
export function parseSvg(svg: string, doc: Document = document): SVGSVGElement | null {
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
    const out = document.createDocumentFragment();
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

export function getKetcherStyleSettings(styleName: string): any {
    switch (styleName) {
        case 'acs1996':
            return { bondThickness: 1.2, bondLength: 20, stereoBondWidth: 3.0, fontsz: 10, fontszsub: 7, hashSpacing: 1.5 };
        case 'totalsynthesis':
            return { bondThickness: 1.6, bondLength: 24, stereoBondWidth: 3.5, fontsz: 12, fontszsub: 8, hashSpacing: 2.0 };
        case 'rsc':
            return { bondThickness: 1.0, bondLength: 18, stereoBondWidth: 2.5, fontsz: 9, fontszsub: 6, hashSpacing: 1.2 };
        case 'wiley':
            return { bondThickness: 1.1, bondLength: 21, stereoBondWidth: 2.8, fontsz: 11, fontszsub: 7, hashSpacing: 1.6 };
        default:
            return {}; 
    }
}

export function applyCDXMLStyle(cdxml: string, styleName: string): string {
    let styleAttrs = "";
    
    // Using exact measurements from ChemDraw's native templates
    switch (styleName) {
        case 'acs1996':
            styleAttrs = ` BondLength="14.40" BondSpacing="18" LineWidth="0.60" BoldWidth="2.01" MarginWidth="1.59" HashSpacing="2.49" LabelSize="10" CaptionSize="10" LabelFont="3" CaptionFont="3" `;
            break;
        case 'totalsynthesis':
            styleAttrs = ` BondLength="14.40" BondSpacing="18" LineWidth="1.13" BoldWidth="2.27" MarginWidth="1.59" HashSpacing="2.49" LabelSize="12" CaptionSize="12" LabelFont="3" CaptionFont="3" `;
            break;
        case 'rsc':
            styleAttrs = ` BondLength="14.40" BondSpacing="18" LineWidth="0.60" BoldWidth="2.01" MarginWidth="1.59" HashSpacing="2.49" LabelSize="9" CaptionSize="9" LabelFont="3" CaptionFont="3" `;
            break;
        case 'wiley':
            styleAttrs = ` BondLength="14.40" BondSpacing="18" LineWidth="0.80" BoldWidth="2.20" MarginWidth="1.59" HashSpacing="2.49" LabelSize="12" CaptionSize="12" LabelFont="3" CaptionFont="3" `;
            break;
        default:
            return cdxml; 
    }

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
