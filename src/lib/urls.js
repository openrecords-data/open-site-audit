// URL helpers: cleaning user input, comparing pages, and telling pages from files.

const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1?\]?|\[?f[cd][0-9a-f]{2}:.*\]?|\[?fe80:.*\]?)$/i;

/** File types that are never HTML pages, so the crawler does not queue them. */
const ASSET_EXT = /\.(?:jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|pdf|zip|gz|tgz|rar|7z|tar|mp3|mp4|m4a|m4v|mov|avi|wmv|webm|ogg|wav|flac|woff2?|ttf|otf|eot|css|js|mjs|json|xml|rss|atom|txt|csv|xlsx?|docx?|pptx?|exe|dmg|apk|iso|bin)$/i;

/** Turn user text into a clean http(s) URL string, or null if it is not a public web address. */
export function normalizeUrl(raw, { allowPrivate = false } = {}) {
    if (typeof raw !== 'string') return null;
    let s = raw.trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
    let u;
    try {
        u = new URL(s);
    } catch {
        return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (!allowPrivate && (!u.hostname.includes('.') || PRIVATE_HOST.test(u.hostname))) return null;
    u.hash = '';
    return u.href;
}

/** Resolve a link found on a page. Returns an absolute http(s) URL without the #fragment, or null. */
export function resolveLink(href, base) {
    if (typeof href !== 'string') return null;
    const h = href.trim();
    if (!h || h.startsWith('#') || /^(?:mailto|tel|sms|javascript|data|about|blob|file|ftp):/i.test(h)) return null;
    let u;
    try {
        u = new URL(h, base);
    } catch {
        return null;
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.hash = '';
    return u.href;
}

export function originOf(url) {
    try {
        return new URL(url).origin;
    } catch {
        return null;
    }
}

/** Same site for crawling: same host, treating "www." and the bare domain as one site. */
export function sameSite(a, b) {
    try {
        const ha = new URL(a).hostname.replace(/^www\./i, '').toLowerCase();
        const hb = new URL(b).hostname.replace(/^www\./i, '').toLowerCase();
        return ha === hb;
    } catch {
        return false;
    }
}

export function looksLikeAsset(url) {
    try {
        return ASSET_EXT.test(new URL(url).pathname);
    } catch {
        return true;
    }
}

/** Compare two URLs the way a search engine would for "is this the same page". */
export function samePage(a, b) {
    try {
        const ua = new URL(a);
        const ub = new URL(b);
        const strip = (u) => `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
        return strip(ua) === strip(ub);
    } catch {
        return false;
    }
}

export function dedupe(list) {
    const seen = new Set();
    const out = [];
    for (const u of list) {
        if (u && !seen.has(u)) {
            seen.add(u);
            out.push(u);
        }
    }
    return out;
}
