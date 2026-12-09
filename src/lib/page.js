// Reads one HTML page into plain facts. No network here, so it is easy to test.
import * as cheerio from 'cheerio';
import { resolveLink, sameSite } from './urls.js';

const clean = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Count words; CJK text has no spaces, so roughly every 2 CJK characters count as one word. */
export function countWords(text) {
    const words = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? [];
    let n = 0;
    for (const w of words) {
        const cjk = w.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/gu);
        n += cjk ? Math.max(1, Math.round(cjk.length / 2)) + (w.length - cjk.length > 0 ? 1 : 0) : 1;
    }
    return n;
}

function collectJsonLdTypes(node, out) {
    if (Array.isArray(node)) {
        for (const n of node) collectJsonLdTypes(n, out);
        return;
    }
    if (!node || typeof node !== 'object') return;
    const t = node['@type'];
    if (typeof t === 'string') out.add(t);
    else if (Array.isArray(t)) for (const x of t) if (typeof x === 'string') out.add(x);
    if (node['@graph']) collectJsonLdTypes(node['@graph'], out);
    for (const [k, v] of Object.entries(node)) {
        if (k !== '@graph' && v && typeof v === 'object') collectJsonLdTypes(v, out);
    }
}

function findDates(node, out) {
    if (Array.isArray(node)) return node.forEach((n) => findDates(n, out));
    if (!node || typeof node !== 'object') return;
    for (const k of ['dateModified', 'datePublished', 'uploadDate']) if (typeof node[k] === 'string') out.push(node[k]);
    for (const v of Object.values(node)) if (v && typeof v === 'object') findDates(v, out);
}

const INLINE_TAGS = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'font', 'i', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr', 'label']);
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'canvas', 'head']);

/** Text nodes joined with spaces, so "<p>a</p><p>b</p>" reads as "a b", not "ab". */
function visibleText(node) {
    const parts = [];
    const walk = (n) => {
        if (!n) return;
        if (n.type === 'text') parts.push(n.data);
        else if ((n.type === 'tag' || n.type === 'root') && !SKIP_TAGS.has(n.name)) {
            const block = n.type === 'tag' && !INLINE_TAGS.has(n.name);
            if (block) parts.push(' ');
            for (const c of n.children ?? []) walk(c);
            if (block) parts.push(' ');
        }
    };
    walk(node);
    return parts.join('');
}

/**
 * Extract facts from HTML.
 * @param {string} html
 * @param {string} pageUrl final URL of the page (used to resolve links)
 */
export function extractFacts(html, pageUrl) {
    const $ = cheerio.load(html, { scriptingEnabled: false });
    const baseHref = $('base[href]').first().attr('href');
    let base = pageUrl;
    if (baseHref) {
        try {
            base = new URL(baseHref, pageUrl).href;
        } catch {
            /* keep page URL */
        }
    }
    const meta = (sel) => clean($(sel).first().attr('content'));

    // Head
    const titles = $('head title, title').toArray().map((e) => clean($(e).text()));
    const title = titles[0] ?? '';
    const metaDescription = meta('meta[name="description" i]');
    const metaRobots = $('meta[name="robots" i], meta[name="googlebot" i]').toArray().map((e) => clean($(e).attr('content')).toLowerCase()).filter(Boolean).join(', ');
    const canonicals = $('link[rel~="canonical" i]').toArray().map((e) => clean($(e).attr('href'))).filter(Boolean);
    const lang = clean($('html').attr('lang'));
    const viewport = meta('meta[name="viewport" i]');
    const charsetMeta = clean($('meta[charset]').attr('charset')) || /charset=([\w-]+)/i.exec($('meta[http-equiv="content-type" i]').attr('content') || '')?.[1] || '';
    const hreflangs = $('link[rel~="alternate" i][hreflang]').toArray().map((e) => ({ lang: clean($(e).attr('hreflang')), href: clean($(e).attr('href')) }));
    const og = {
        title: meta('meta[property="og:title" i], meta[name="og:title" i]'),
        description: meta('meta[property="og:description" i], meta[name="og:description" i]'),
        image: meta('meta[property="og:image" i], meta[name="og:image" i]'),
        url: meta('meta[property="og:url" i]'),
        type: meta('meta[property="og:type" i]'),
    };
    const twitter = {
        card: meta('meta[name="twitter:card" i], meta[property="twitter:card" i]'),
        title: meta('meta[name="twitter:title" i]'),
        image: meta('meta[name="twitter:image" i]'),
    };
    const favicon = $('link[rel~="icon" i]').length > 0;

    // Structured data
    const jsonLd = [];
    const types = new Set();
    const dates = [];
    $('script[type="application/ld+json" i]').each((_, e) => {
        const raw = $(e).contents().text().trim();
        if (!raw) return;
        try {
            const data = JSON.parse(raw);
            const t = new Set();
            collectJsonLdTypes(data, t);
            for (const x of t) types.add(x);
            findDates(data, dates);
            jsonLd.push({ valid: true, types: [...t] });
        } catch (err) {
            jsonLd.push({ valid: false, error: String(err.message).slice(0, 120) });
        }
    });
    const microdataCount = $('[itemscope][itemtype]').length;
    $('[itemscope][itemtype]').each((_, e) => {
        const it = $(e).attr('itemtype') || '';
        const name = it.split('/').pop();
        if (name) types.add(name);
    });
    for (const sel of ['meta[property="article:modified_time"]', 'meta[property="article:published_time"]', 'meta[name="last-modified" i]']) {
        const v = meta(sel);
        if (v) dates.push(v);
    }
    const timeTags = $('time[datetime]').length;

    // Headings
    const headings = $('h1, h2, h3, h4, h5, h6').toArray().map((e) => ({ level: Number(e.tagName.slice(1)), text: clean($(e).text()).slice(0, 200) }));
    const h1s = headings.filter((h) => h.level === 1).map((h) => h.text);

    // Images
    const imgs = $('img').toArray();
    const missingAlt = imgs.filter((e) => $(e).attr('alt') === undefined).map((e) => resolveLink($(e).attr('src') || $(e).attr('data-src') || '', base) || '(inline image)');

    // Links
    const internal = new Set();
    const external = new Set();
    let nofollowLinks = 0;
    $('a[href]').each((_, e) => {
        const href = resolveLink($(e).attr('href'), base);
        if (!href) return;
        if (/\bnofollow\b/i.test($(e).attr('rel') || '')) nofollowLinks++;
        (sameSite(href, pageUrl) ? internal : external).add(href);
    });

    // Mixed content: http:// subresources on an https page
    const mixed = [];
    if (pageUrl.startsWith('https:')) {
        const add = (url, kind, active) => {
            if (url && /^http:\/\//i.test(url.trim())) mixed.push({ url: url.trim().slice(0, 300), kind, active });
        };
        $('script[src]').each((_, e) => add($(e).attr('src'), 'script', true));
        $('link[rel~="stylesheet" i][href]').each((_, e) => add($(e).attr('href'), 'stylesheet', true));
        $('iframe[src]').each((_, e) => add($(e).attr('src'), 'iframe', true));
        $('object[data]').each((_, e) => add($(e).attr('data'), 'object', true));
        $('img[src]').each((_, e) => add($(e).attr('src'), 'image', false));
        $('img[srcset], source[srcset]').each((_, e) => {
            for (const part of ($(e).attr('srcset') || '').split(',')) add(part.trim().split(/\s+/)[0], 'image', false);
        });
        $('video[src], audio[src], source[src]').each((_, e) => add($(e).attr('src'), 'media', false));
        $('form[action]').each((_, e) => add($(e).attr('action'), 'form', true));
    }

    // Text as a crawler that does not run JavaScript sees it
    const scripts = $('script[src], script:not([type]), script[type="module"], script[type="text/javascript"]').length;
    const appRootEmpty = ['#root', '#app', '#__next', '#__nuxt', '#svelte', 'app-root', '[ng-app]', '#main-app'].some((sel) => {
        const el = $(sel).first();
        return el.length > 0 && clean(el.text()).length < 20;
    });
    const noscriptText = clean($('noscript').text());
    const text = clean(visibleText($('body').get(0) ?? $.root().get(0)));
    const wordCount = countWords(text);

    return {
        title,
        titleCount: titles.length,
        metaDescription,
        metaRobots,
        canonicals,
        lang,
        viewport,
        charsetMeta,
        hreflangs,
        og,
        twitter,
        favicon,
        jsonLd,
        structuredDataTypes: [...types].slice(0, 30),
        microdataCount,
        dates: dates.slice(0, 5),
        timeTags,
        headings,
        h1s,
        imagesTotal: imgs.length,
        imagesMissingAlt: missingAlt,
        internalLinks: [...internal],
        externalLinks: [...external],
        nofollowLinks,
        mixed,
        scripts,
        appRootEmpty,
        noscriptText: noscriptText.slice(0, 200),
        wordCount,
        textSample: text.slice(0, 300),
    };
}
