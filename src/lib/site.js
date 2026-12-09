// Site-level facts, loaded once per origin: robots.txt, AI crawler rules, sitemap, llms.txt.
import { politeFetch } from './http.js';
import { RobotsPolicy, AI_CRAWLERS } from './robots.js';
import { readSitemap } from './sitemap.js';
import { normalizeUrl } from './urls.js';

export async function loadRobots(origin, fetchOptions) {
    const url = `${origin}/robots.txt`;
    const res = await politeFetch(url, { ...fetchOptions, accept: 'text/plain,*/*;q=0.5', maxBytes: 512 * 1024, maxRedirects: 5 });
    if (res.ok) {
        const text = res.body ?? '';
        // Some sites answer /robots.txt with their HTML home page. Treat that as "no robots.txt".
        if (/^\s*<(!doctype|html)/i.test(text)) return new RobotsPolicy({ state: 'missing', url, httpStatus: res.status, error: 'robots.txt returned an HTML page' });
        return new RobotsPolicy({ state: 'ok', text, url, httpStatus: res.status });
    }
    if (res.status != null && res.status >= 400 && res.status < 500) return new RobotsPolicy({ state: 'missing', url, httpStatus: res.status });
    // RFC 9309: a server error or no answer means "assume everything is disallowed".
    return new RobotsPolicy({ state: 'unreachable', url, httpStatus: res.status, error: res.error ?? `HTTP ${res.status}` });
}

/** Check /llms.txt: a Markdown file that points language models to a site's key pages (llmstxt.org). */
export async function checkLlmsTxt(origin, fetchOptions) {
    const url = `${origin}/llms.txt`;
    const res = await politeFetch(url, { ...fetchOptions, accept: 'text/markdown,text/plain,*/*;q=0.5', maxBytes: 2 * 1024 * 1024, maxRedirects: 5 });
    const full = await politeFetch(`${origin}/llms-full.txt`, { ...fetchOptions, method: 'HEAD', readBody: false, maxRedirects: 5, retries: 0 });
    const fullFound = full.ok && !/text\/html/i.test(full.headers.get('content-type') || '');
    const base = { url, httpStatus: res.status, llmsFullTxt: fullFound };
    if (!res.ok) {
        return {
            ...base,
            status: 'missing',
            message: 'No llms.txt (optional; no AI engine has confirmed using it yet).',
            fix: 'Optional: publish /llms.txt, a short Markdown file with your site name, a one-line summary and links to your key pages. It helps AI coding agents and tools; search engines have not confirmed using it.',
        };
    }
    const text = res.body ?? '';
    const type = res.headers.get('content-type') || '';
    if (/^\s*<(!doctype|html)/i.test(text) || /text\/html/i.test(type)) {
        return { ...base, status: 'html-instead-of-text', message: '/llms.txt returns an HTML page, not a text file.', fix: 'Your server answers /llms.txt with an HTML page (often the app shell). Either publish a real plain-text llms.txt or return a 404 for that address.' };
    }
    const links = (text.match(/\]\(\s*[^)\s]+/g) ?? []).length;
    const h1 = /^\s*#\s+\S/m.test(text);
    if (text.trim().length < 50 || !h1) {
        return { ...base, status: 'weak', links, sizeBytes: res.bytes, message: `llms.txt found but ${!h1 ? 'it has no "# Title" heading' : 'it is almost empty'}.`, fix: 'Start llms.txt with "# Your Site Name", a one-line "> summary", then Markdown links to your most useful pages.' };
    }
    return { ...base, status: 'valid', links, sizeBytes: res.bytes, message: `llms.txt found with ${links} link(s)${fullFound ? ', plus llms-full.txt' : ''}.` };
}

/** Find the sitemap: robots.txt "Sitemap:" lines first, then /sitemap.xml and /sitemap_index.xml. */
export async function discoverSitemap(origin, robots, fetchOptions, { maxUrls = 20000, allowPrivate = false } = {}) {
    const candidates = [...robots.sitemaps.map((s) => normalizeUrl(s, { allowPrivate })).filter(Boolean), `${origin}/sitemap.xml`, `${origin}/sitemap_index.xml`];
    const tried = [];
    for (const c of [...new Set(candidates)].slice(0, 6)) {
        tried.push(c);
        const r = await readSitemap(c, maxUrls, { fetchOptions, allowPrivate });
        if (r.valid) {
            return { found: true, url: c, source: robots.sitemaps.length && tried.length <= robots.sitemaps.length ? 'robots.txt' : 'default location', urlCount: r.urls.length, capped: r.urls.length >= maxUrls, urls: r.urls, warnings: r.warnings };
        }
    }
    return { found: false, url: null, source: null, urlCount: 0, capped: false, urls: [], warnings: [`No sitemap found (tried ${tried.join(', ')}).`] };
}

/** AI crawler verdicts for the whole site. */
export function crawlerTable(robots, origin) {
    return AI_CRAWLERS.map((b) => ({ crawler: b.token, owner: b.owner, purpose: b.purpose, usedFor: b.note, ...robots.siteVerdict(b.token, origin) }));
}
