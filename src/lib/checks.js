// The page checks. Each returns { id, name, category, weight, status, message, fix }.
// status: pass | warn | fail (scored), info | na (not scored).
import { AI_CRAWLERS } from './robots.js';
import { samePage } from './urls.js';

const SEARCH_BOTS = AI_CRAWLERS.filter((b) => b.purpose === 'search');
const TRAINING_BOTS = AI_CRAWLERS.filter((b) => b.purpose === 'training');
const HREFLANG = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;

const kb = (n) => Math.round(n / 1024);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (arr, max = 3) => arr.slice(0, max).join(', ') + (arr.length > max ? ` and ${arr.length - max} more` : '');

/** Check catalogue. Weight: 3 = high impact, 2 = medium, 1 = low. */
export const CHECKS = [
    { id: 'http-status', name: 'Page loads (HTTP 200)', category: 'seo', weight: 3 },
    { id: 'redirects', name: 'No redirects to reach the page', category: 'seo', weight: 2 },
    { id: 'https', name: 'Served over HTTPS', category: 'seo', weight: 3 },
    { id: 'response-time', name: 'Fast server response', category: 'seo', weight: 2 },
    { id: 'page-size', name: 'HTML size', category: 'seo', weight: 1 },
    { id: 'compression', name: 'Compressed transfer (gzip/brotli)', category: 'seo', weight: 1 },
    { id: 'title', name: 'Title tag present', category: 'seo', weight: 3 },
    { id: 'title-length', name: 'Title length', category: 'seo', weight: 1 },
    { id: 'meta-description', name: 'Meta description present', category: 'seo', weight: 2 },
    { id: 'meta-description-length', name: 'Meta description length', category: 'seo', weight: 1 },
    { id: 'h1', name: 'One H1 heading', category: 'seo', weight: 2 },
    { id: 'heading-order', name: 'Heading levels in order', category: 'seo', weight: 1 },
    { id: 'canonical', name: 'Canonical URL', category: 'seo', weight: 2 },
    { id: 'indexable', name: 'Indexable (no noindex)', category: 'seo', weight: 3 },
    { id: 'lang', name: 'Language declared', category: 'seo', weight: 1 },
    { id: 'viewport', name: 'Mobile viewport', category: 'seo', weight: 1 },
    { id: 'charset', name: 'Character set declared', category: 'seo', weight: 1 },
    { id: 'hreflang', name: 'hreflang tags valid', category: 'seo', weight: 1 },
    { id: 'open-graph', name: 'Open Graph tags', category: 'seo', weight: 1 },
    { id: 'twitter-card', name: 'X/Twitter card', category: 'seo', weight: 1 },
    { id: 'image-alt', name: 'Images have alt text', category: 'seo', weight: 1 },
    { id: 'broken-links', name: 'No broken links', category: 'seo', weight: 2 },
    { id: 'mixed-content', name: 'No mixed content', category: 'seo', weight: 2 },
    { id: 'internal-links', name: 'Links to other pages on the site', category: 'seo', weight: 1 },
    { id: 'url-format', name: 'Clean URL', category: 'seo', weight: 1 },
    { id: 'structured-data', name: 'Structured data (schema.org)', category: 'ai', weight: 2 },
    { id: 'readable-without-js', name: 'Text readable without JavaScript', category: 'ai', weight: 3 },
    { id: 'content-depth', name: 'Enough text to quote', category: 'ai', weight: 1 },
    { id: 'ai-search-crawlers', name: 'AI search crawlers allowed (robots.txt)', category: 'ai', weight: 3 },
    { id: 'ai-training-crawlers', name: 'AI training crawlers (robots.txt)', category: 'ai', weight: 0 },
    { id: 'snippet-allowed', name: 'Snippets allowed (no nosnippet)', category: 'ai', weight: 2 },
    { id: 'in-sitemap', name: 'Listed in the sitemap', category: 'ai', weight: 1 },
    { id: 'llms-txt', name: 'llms.txt', category: 'ai', weight: 0 },
    { id: 'freshness', name: 'Date signals (published/updated)', category: 'ai', weight: 0 },
];
const BY_ID = Object.fromEntries(CHECKS.map((c) => [c.id, c]));

/**
 * Run every page check.
 * @param {object} ctx { url, fetch: { status, finalUrl, redirects, timeMs, bytes, truncated, headers }, facts, robots (RobotsPolicy|null),
 *   sitemap: { found, urls: Set|null }, links: { checked, broken: [{url,status,error}], skipped }|null, llmsTxt: { status, message }|null }
 */
export function runChecks(ctx) {
    const { fetch: f, facts: p } = ctx;
    const out = [];
    const add = (id, status, message, fix = null) => out.push({ ...BY_ID[id], status, message, fix: status === 'pass' || status === 'na' ? null : fix });
    const finalUrl = f.finalUrl;
    const headers = f.headers;
    const xRobots = (headers.get('x-robots-tag') || '').toLowerCase();

    add('http-status', f.status >= 200 && f.status < 300 ? 'pass' : 'fail', `HTTP ${f.status}`, 'Make the page return HTTP 200.');

    const hops = f.redirects.length;
    if (hops === 0) add('redirects', 'pass', 'No redirects.');
    else if (hops === 1) add('redirects', 'warn', `1 redirect (${f.redirects[0].status}) to ${finalUrl}.`, `Link straight to ${finalUrl} instead of the old address, so crawlers skip the redirect.`);
    else add('redirects', 'fail', `${hops} redirects in a row before the page loads.`, `Cut the redirect chain to one hop: send ${f.url} straight to ${finalUrl}.`);

    add('https', finalUrl.startsWith('https:') ? 'pass' : 'fail', finalUrl.startsWith('https:') ? 'Served over HTTPS.' : 'Served over plain HTTP.', 'Serve the page over HTTPS and redirect HTTP to it.');

    const ms = f.timeMs;
    add('response-time', ms <= 1000 ? 'pass' : ms <= 3000 ? 'warn' : 'fail', `HTML downloaded in ${(ms / 1000).toFixed(2)} s.`, `The HTML took ${(ms / 1000).toFixed(1)} s to arrive. Speed up the server (caching, a CDN) so crawlers and visitors get it in under 1 second.`);

    const size = f.bytes;
    add('page-size', f.truncated ? 'fail' : size <= 1024 * 1024 ? 'pass' : size <= 3 * 1024 * 1024 ? 'warn' : 'fail',
        f.truncated ? `HTML is over ${kb(size)} KB and was cut off.` : `HTML is ${kb(size)} KB.`,
        `The HTML is ${kb(size)} KB. Move inline data, SVGs and scripts out of the page; many crawlers stop reading after the first few MB.`);

    const enc = (headers.get('content-encoding') || '').toLowerCase();
    if (size < 10 * 1024) add('compression', 'na', 'Page too small to matter.');
    else add('compression', /gzip|br|zstd|deflate/.test(enc) ? 'pass' : 'warn', enc ? `Compressed with ${enc}.` : 'Sent without compression.', 'Turn on gzip or Brotli compression on the server.');

    // Title
    const t = p.title;
    add('title', t ? (p.titleCount > 1 ? 'warn' : 'pass') : 'fail', t ? (p.titleCount > 1 ? `${p.titleCount} title tags; the first is "${t}".` : `"${t}"`) : 'No title tag.',
        t ? 'Keep one <title> tag and remove the others.' : 'Add a <title> that says what the page is about in about 50 to 60 characters.');
    if (!t) add('title-length', 'na', 'No title.');
    else add('title-length', t.length >= 15 && t.length <= 65 ? 'pass' : 'warn', `${t.length} characters.`,
        t.length < 15 ? 'The title is very short. Describe the page in about 50 to 60 characters.' : 'The title is longer than about 65 characters, so Google will cut it. Put the key words first and shorten it.');

    // Meta description
    const d = p.metaDescription;
    add('meta-description', d ? 'pass' : 'fail', d ? `"${d.slice(0, 160)}"` : 'No meta description.', 'Add a meta description: one or two sentences (about 150 characters) that sum up the page.');
    if (!d) add('meta-description-length', 'na', 'No meta description.');
    else add('meta-description-length', d.length >= 70 && d.length <= 160 ? 'pass' : 'warn', `${d.length} characters.`,
        d.length < 70 ? 'The meta description is short. Aim for about 120 to 160 characters.' : 'The meta description is over 160 characters and will be cut. Trim it to about 150.');

    // Headings
    const h1n = p.h1s.length;
    add('h1', h1n === 1 ? 'pass' : h1n === 0 ? 'fail' : 'warn', h1n === 0 ? 'No H1 heading.' : h1n === 1 ? `"${p.h1s[0].slice(0, 120)}"` : `${h1n} H1 headings.`,
        h1n === 0 ? 'Add one H1 heading that names the page topic.' : 'Use one H1 for the main topic and H2s for sections.');
    let skipped = null;
    let prev = 0;
    for (const h of p.headings) {
        if (prev && h.level > prev + 1) {
            skipped = `H${prev} is followed by H${h.level}`;
            break;
        }
        prev = h.level;
    }
    if (!p.headings.length) add('heading-order', 'na', 'No headings.');
    else add('heading-order', skipped ? 'warn' : 'pass', skipped ? `${skipped}.` : 'Heading levels go in order.', 'Do not skip heading levels (for example H2 to H4). An outline that steps down one level at a time helps search engines and AI tools follow the page.');

    // Canonical
    const canon = p.canonicals;
    if (!canon.length) add('canonical', 'warn', 'No canonical tag.', `Add <link rel="canonical" href="${finalUrl}"> so search engines know the main address of this page.`);
    else if (new Set(canon).size > 1) add('canonical', 'fail', `${canon.length} different canonical tags.`, 'Keep exactly one canonical tag; with several, Google ignores them all.');
    else {
        let abs = null;
        try {
            abs = new URL(canon[0], finalUrl).href;
        } catch {
            /* invalid */
        }
        if (!abs) add('canonical', 'fail', `Invalid canonical: ${canon[0]}`, 'Fix the canonical tag so it holds a full, valid URL.');
        else if (samePage(abs, finalUrl)) add('canonical', /^https?:\/\//i.test(canon[0]) ? 'pass' : 'warn', `Points to itself${/^https?:\/\//i.test(canon[0]) ? '' : ' (relative URL)'}.`, `Use the full URL in the canonical tag: ${abs}`);
        else add('canonical', 'warn', `Points to another URL: ${abs}`, `This page names ${abs} as its main version, so it will not show in search itself. That is right for duplicates; otherwise point the canonical to this page.`);
    }

    // Indexing directives
    const directives = [p.metaRobots, xRobots].filter(Boolean).join(', ');
    const noindex = /\b(noindex|none)\b/.test(directives);
    add('indexable', noindex ? 'fail' : 'pass', noindex ? `Blocked from search: "${directives}".` : directives ? `Directives: "${directives}".` : 'No noindex directives.',
        'This page tells search engines not to index it (noindex). Remove it from the robots meta tag or X-Robots-Tag header if the page should appear in Google and AI answers.');

    add('lang', p.lang ? 'pass' : 'warn', p.lang ? `lang="${p.lang}"` : 'No lang attribute on <html>.', 'Add the page language, for example <html lang="en">.');
    add('viewport', p.viewport ? 'pass' : 'warn', p.viewport ? 'Viewport tag present.' : 'No viewport tag.', 'Add <meta name="viewport" content="width=device-width, initial-scale=1"> so the page works on phones (Google indexes the mobile version).');
    const headerCharset = /charset=/i.test(headers.get('content-type') || '');
    add('charset', p.charsetMeta || headerCharset ? 'pass' : 'warn', p.charsetMeta || headerCharset ? 'Character set declared.' : 'No character set declared.', 'Declare the encoding with <meta charset="utf-8"> at the top of <head>.');

    // hreflang
    if (!p.hreflangs.length) add('hreflang', 'na', 'No hreflang tags (fine for a single-language site).');
    else {
        const problems = [];
        const bad = p.hreflangs.filter((h) => !HREFLANG.test(h.lang)).map((h) => h.lang);
        if (bad.length) problems.push(`invalid codes: ${list(bad)}`);
        const relative = p.hreflangs.filter((h) => !/^https?:\/\//i.test(h.href));
        if (relative.length) problems.push(`${plural(relative.length, 'relative URL')}`);
        const self = p.hreflangs.some((h) => {
            try {
                return samePage(new URL(h.href, finalUrl).href, finalUrl);
            } catch {
                return false;
            }
        });
        if (!self) problems.push('no link back to this page');
        const langs = p.hreflangs.map((h) => h.lang.toLowerCase());
        const dup = langs.filter((l, i) => langs.indexOf(l) !== i);
        if (dup.length) problems.push(`duplicate codes: ${list([...new Set(dup)])}`);
        add('hreflang', problems.length ? 'warn' : 'pass', problems.length ? `${plural(p.hreflangs.length, 'hreflang tag')}: ${problems.join('; ')}.` : `${plural(p.hreflangs.length, 'hreflang tag')}, all valid.`,
            'Fix the hreflang tags: use valid language codes (like en or en-GB, plus x-default), full URLs, and include one that points to this page itself.');
    }

    // Social
    const ogMissing = ['title', 'description', 'image'].filter((k) => !p.og[k]).map((k) => `og:${k}`);
    add('open-graph', ogMissing.length === 0 ? 'pass' : ogMissing.length === 3 ? 'fail' : 'warn', ogMissing.length ? `Missing ${ogMissing.join(', ')}.` : 'og:title, og:description and og:image set.',
        `Add ${ogMissing.join(', ')} so links to this page show a title, summary and picture when shared.`);
    add('twitter-card', p.twitter.card ? 'pass' : 'warn', p.twitter.card ? `twitter:card="${p.twitter.card}"` : 'No twitter:card tag.', 'Add <meta name="twitter:card" content="summary_large_image"> for a large preview on X.');

    // Images
    if (!p.imagesTotal) add('image-alt', 'na', 'No images.');
    else {
        const m = p.imagesMissingAlt.length;
        add('image-alt', m === 0 ? 'pass' : m / p.imagesTotal <= 0.2 ? 'warn' : 'fail', m ? `${m} of ${p.imagesTotal} images have no alt attribute.` : `All ${p.imagesTotal} images have alt attributes.`,
            `Add alt text to ${plural(m, 'image')} (for example ${list(p.imagesMissingAlt, 2)}). Describe what the image shows, or use alt="" for decoration.`);
    }

    // Links
    const L = ctx.links;
    if (!L) add('broken-links', 'na', 'Link checking was turned off.');
    else if (!L.checked) add('broken-links', 'na', 'No links to check.');
    else {
        const internal = L.broken.filter((b) => b.internal);
        const ext = L.broken.filter((b) => !b.internal);
        const desc = (b) => `${b.url} (${b.status ?? b.error})`;
        const status = internal.length ? 'fail' : ext.length ? 'warn' : 'pass';
        add('broken-links', status, L.broken.length ? `${plural(L.broken.length, 'broken link')} out of ${L.checked} checked: ${list(L.broken.map(desc), 3)}.` : `${L.checked} links checked, none broken${L.skipped ? ` (${L.skipped} not checked)` : ''}.`,
            `Fix or remove ${plural(L.broken.length, 'broken link')}: ${list(L.broken.map((b) => b.url), 3)}.`);
    }

    if (!finalUrl.startsWith('https:')) add('mixed-content', 'na', 'Page is not on HTTPS.');
    else {
        const active = p.mixed.filter((m) => m.active);
        add('mixed-content', active.length ? 'fail' : p.mixed.length ? 'warn' : 'pass',
            p.mixed.length ? `${plural(p.mixed.length, 'insecure http:// resource')} on an HTTPS page: ${list(p.mixed.map((m) => `${m.kind} ${m.url}`), 2)}.` : 'No http:// resources.',
            `Change ${plural(p.mixed.length, 'resource')} from http:// to https:// (${list(p.mixed.map((m) => m.url), 2)}). Browsers block insecure scripts and frames.`);
    }

    add('internal-links', p.internalLinks.length ? 'pass' : 'warn', `${plural(p.internalLinks.length, 'internal link')}, ${plural(p.externalLinks.length, 'external link')}.`,
        'This page links to no other page on the site (a dead end). Add links to related pages so crawlers and readers can move on.');

    // URL hygiene
    const u = new URL(finalUrl);
    const urlIssues = [];
    if (finalUrl.length > 115) urlIssues.push(`${finalUrl.length} characters long`);
    if (/[A-Z]/.test(u.pathname)) urlIssues.push('capital letters');
    if (/_/.test(u.pathname)) urlIssues.push('underscores');
    if ([...u.searchParams.keys()].length > 2) urlIssues.push('more than 2 query parameters');
    add('url-format', urlIssues.length ? 'warn' : 'pass', urlIssues.length ? `URL has ${urlIssues.join(', ')}.` : 'Short, lowercase URL.', 'Use short, lowercase URLs with hyphens between words.');

    // Structured data
    const badLd = p.jsonLd.filter((j) => !j.valid);
    if (badLd.length) add('structured-data', 'fail', `${plural(badLd.length, 'JSON-LD block')} cannot be read: ${badLd[0].error}`, 'Fix the broken JSON-LD (check it at https://validator.schema.org). Invalid structured data is ignored by Google and AI tools.');
    else if (p.structuredDataTypes.length) add('structured-data', 'pass', `Types: ${list(p.structuredDataTypes, 6)}.`);
    else add('structured-data', 'warn', 'No structured data.', 'Add schema.org JSON-LD that fits the page (Organization on the home page; Article, Product, FAQPage or LocalBusiness elsewhere) so search engines and AI tools understand it.');

    // Readable without JavaScript
    const w = p.wordCount;
    const jsSignals = p.appRootEmpty || p.scripts >= 3 || /enable javascript|requires javascript|javascript (is )?(required|disabled)/i.test(p.noscriptText);
    if (w >= 150 && p.title) add('readable-without-js', 'pass', `${w} words of text are in the HTML before any JavaScript runs.`);
    else if (!jsSignals) add('readable-without-js', 'pass', `All ${w} words are in the HTML (the page uses little JavaScript).`);
    else if (w < 50) add('readable-without-js', 'fail', `Only ${w} words in the HTML; the content appears to be drawn by JavaScript.`, 'Most AI crawlers (GPTBot, ClaudeBot, PerplexityBot) do not run JavaScript, so they see an almost empty page. Use server-side rendering or pre-rendering so the text is in the HTML.');
    else add('readable-without-js', 'warn', `${w} words in the HTML${p.title ? '' : ' and no title'}, on a JavaScript-heavy page.`, 'Only part of the text may be in the HTML. Check that the main content is server-rendered, not loaded later by JavaScript, since most AI crawlers do not run scripts.');

    add('content-depth', w >= 300 ? 'pass' : w >= 100 ? 'warn' : 'fail', `${w} words.`, `The page has ${w} words. AI answers quote pages that explain things clearly; add useful text (aim for 300+ words on content pages) or merge thin pages.`);

    // AI crawlers via robots.txt
    const R = ctx.robots;
    if (!R) {
        add('ai-search-crawlers', 'na', 'robots.txt not checked.');
        add('ai-training-crawlers', 'na', 'robots.txt not checked.');
    } else {
        const blockedSearch = SEARCH_BOTS.filter((b) => !R.isAllowed(b.token, finalUrl)).map((b) => b.token);
        add('ai-search-crawlers', blockedSearch.length ? 'fail' : 'pass',
            blockedSearch.length ? `robots.txt blocks ${list(blockedSearch, 8)} from this page.` : `Allowed for ${SEARCH_BOTS.map((b) => b.token).join(', ')}.`,
            `robots.txt stops ${list(blockedSearch, 8)} from reading this page, so it cannot be cited in ${blockedSearch.some((b) => /OAI|ChatGPT/.test(b)) ? 'ChatGPT, ' : ''}AI search answers. Allow these crawlers unless you mean to block them.`);
        const blockedTrain = TRAINING_BOTS.filter((b) => !R.isAllowed(b.token, finalUrl)).map((b) => b.token);
        add('ai-training-crawlers', 'info', blockedTrain.length ? `Blocked: ${list(blockedTrain, 8)}. Allowed: ${list(TRAINING_BOTS.filter((b) => !blockedTrain.includes(b.token)).map((b) => b.token), 8) || 'none'}.` : `All allowed (${TRAINING_BOTS.map((b) => b.token).join(', ')}).`,
            'Blocking training crawlers is a business choice and does not affect AI search citations. This is for your information only.');
    }

    const nosnippet = /\bnosnippet\b|max-snippet\s*:\s*0\b/.test(directives);
    add('snippet-allowed', nosnippet ? 'fail' : 'pass', nosnippet ? `Snippets are blocked: "${directives}".` : 'Snippets allowed.', 'This page forbids snippets (nosnippet or max-snippet:0), so Google AI Overviews and search results cannot quote it. Remove that directive unless it is intended.');

    const S = ctx.sitemap;
    if (!S) add('in-sitemap', 'na', 'Sitemap not checked.');
    else if (!S.found) add('in-sitemap', 'fail', 'The site has no sitemap that we could find.', 'Publish an XML sitemap (for example /sitemap.xml) and list it in robots.txt with a "Sitemap:" line.');
    else if (!S.urls) add('in-sitemap', 'na', 'Sitemap found but too large to check every page.');
    else {
        const listed = [...S.urls].some((s) => samePage(s, finalUrl) || samePage(s, f.url));
        add('in-sitemap', listed ? 'pass' : 'warn', listed ? 'Listed in the sitemap.' : `Not in the sitemap (${S.urls.size} URLs read).`, 'Add this page to the XML sitemap so crawlers find it and see when it changes.');
    }

    const LL = ctx.llmsTxt;
    if (!LL) add('llms-txt', 'na', 'llms.txt not checked.');
    else add('llms-txt', 'info', LL.message, LL.status === 'valid' ? null : LL.fix ?? null);

    add('freshness', 'info', p.dates.length ? `Dates found: ${list(p.dates, 2)}.` : p.timeTags ? `${plural(p.timeTags, '<time> tag')} found.` : 'No published or updated date found.',
        p.dates.length || p.timeTags ? null : 'For articles and guides, show a visible "Updated" date and add dateModified to the JSON-LD; AI search favours fresh, dated content.');

    return out;
}

/** Score 0-100 from scored checks: pass = 1, warn = 0.5, fail = 0, weighted. */
export function scoreChecks(checks, category = null) {
    let total = 0;
    let got = 0;
    for (const c of checks) {
        if (!c.weight || (category && c.category !== category)) continue;
        if (!['pass', 'warn', 'fail'].includes(c.status)) continue;
        total += c.weight;
        got += c.weight * (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0);
    }
    return total ? Math.round((got / total) * 100) : null;
}

export function grade(score) {
    if (score == null) return null;
    return score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 60 ? 'D' : 'F';
}

/** Plain-English fix list: failures first, then warnings, heaviest first. */
export function fixList(checks) {
    const rank = { fail: 0, warn: 1, info: 2 };
    return checks
        .filter((c) => c.fix && (c.status === 'fail' || c.status === 'warn'))
        .sort((a, b) => rank[a.status] - rank[b.status] || b.weight - a.weight)
        .map((c) => c.fix);
}
