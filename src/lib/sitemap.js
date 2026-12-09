// Sitemap reading: plain sitemaps, sitemap indexes and .xml.gz files.
import { gunzipSync } from 'node:zlib';
import { normalizeUrl } from './urls.js';
import { politeFetch } from './http.js';

/** Pull every <loc> out of a sitemap or sitemap index. */
export function parseSitemap(xml) {
    const isIndex = /<sitemapindex[\s>]/i.test(xml);
    const isUrlset = /<urlset[\s>]/i.test(xml);
    const locs = [];
    for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)) {
        locs.push(decodeXml(m[1]));
    }
    return { isIndex, isUrlset, locs };
}

function decodeXml(s) {
    return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
}

/**
 * Read a sitemap (and the children of an index) until `limit` page URLs are found.
 * Returns { urls, sitemapsRead, warnings, valid }.
 */
export async function readSitemap(sitemapUrl, limit, { fetchOptions = {}, maxChildren = 25, maxDepth = 2, allowPrivate = false } = {}) {
    const warnings = [];
    const urls = [];
    let children = 0;
    let sitemapsRead = 0;
    let valid = false;

    async function load(url) {
        const res = await politeFetch(url, { ...fetchOptions, accept: 'application/xml,text/xml,*/*;q=0.5', maxBytes: 50 * 1024 * 1024, asBuffer: true });
        if (!res.ok) throw new Error(res.error ?? `answered HTTP ${res.status}`);
        const buf = res.body;
        const gz = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
        return (gz ? gunzipSync(buf) : buf).toString('utf8');
    }

    async function walk(url, depth) {
        if (urls.length >= limit) return;
        let xml;
        try {
            xml = await load(url);
            sitemapsRead++;
        } catch (err) {
            warnings.push(`Could not read sitemap ${url}: ${err.message}`);
            return;
        }
        const { isIndex, isUrlset, locs } = parseSitemap(xml);
        if (!isIndex && !isUrlset) {
            warnings.push(`${url} is not a sitemap (no <urlset> or <sitemapindex>).`);
            return;
        }
        valid = true;
        if (isIndex) {
            if (depth >= maxDepth) {
                warnings.push(`Skipped nested sitemap index ${url} (too deep).`);
                return;
            }
            for (const child of locs) {
                if (urls.length >= limit) break;
                if (children >= maxChildren) {
                    warnings.push(`Stopped after ${maxChildren} child sitemaps.`);
                    break;
                }
                children++;
                await walk(child, depth + 1);
            }
        } else {
            for (const l of locs) {
                if (urls.length >= limit) break;
                const n = normalizeUrl(l, { allowPrivate });
                if (n) urls.push(n);
            }
        }
    }

    await walk(sitemapUrl, 0);
    return { urls, sitemapsRead, warnings, valid };
}
