// The audit runner: builds the page list, fetches politely, runs the checks, and summarises each site.
import { politeFetch, HostPacer, DEFAULT_USER_AGENT, ROBOTS_TOKEN, looksLikeBotWall, sleep } from './http.js';
import { normalizeUrl, originOf, sameSite, looksLikeAsset, dedupe } from './urls.js';
import { readSitemap } from './sitemap.js';
import { loadRobots, checkLlmsTxt, discoverSitemap, crawlerTable } from './site.js';
import { extractFacts } from './page.js';
import { runChecks, scoreChecks, grade, fixList, CHECKS } from './checks.js';
import { LinkChecker } from './links.js';
import { RobotsPolicy, AI_CRAWLERS } from './robots.js';

export const DEFAULTS = {
    urls: [],
    sitemapUrl: '',
    startUrl: '',
    maxPages: 50,
    maxConcurrency: 4,
    checkLinks: true,
    checkExternalLinks: true,
    maxLinksPerPage: 100,
    maxLinkChecks: 5000,
    crawlQueryStrings: false,
    siteChecks: true,
    minDelayMs: 250,
    maxCrawlDelaySeconds: 10,
    timeoutSeconds: 20,
    userAgent: DEFAULT_USER_AGENT,
};

const noop = () => {};

/**
 * Run an audit.
 * @param {object} opts see DEFAULTS
 * @param {object} hooks { onPage(row), onSite(summary), shouldStop(), log: { info, warning }, fetchImpl }
 * @returns {Promise<{ stats, sites, warnings }>}
 */
export async function runAudit(opts = {}, hooks = {}) {
    const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined && v !== null)) };
    const log = { info: noop, warning: noop, ...(hooks.log ?? {}) };
    const onPage = hooks.onPage ?? noop;
    const onSite = hooks.onSite ?? noop;
    const shouldStop = hooks.shouldStop ?? (() => false);
    const warnings = [];
    const warn = (m) => {
        warnings.push(m);
        log.warning(m);
    };

    const maxPages = clampInt(o.maxPages, 1, 100000, 50);
    const concurrency = clampInt(o.maxConcurrency, 1, 20, 4);
    const pacer = new HostPacer(Math.max(100, Number(o.minDelayMs) || 250));
    const fetchOptions = { pacer, userAgent: o.userAgent || DEFAULT_USER_AGENT, timeoutMs: clampInt(o.timeoutSeconds, 5, 120, 20) * 1000, fetchImpl: hooks.fetchImpl ?? fetch };
    const allowPrivate = Boolean(hooks.allowPrivateHosts); // only for tests on localhost

    // 1. The list of pages
    const invalid = [];
    const seeds = [];
    for (const raw of o.urls ?? []) {
        const v = typeof raw === 'object' && raw ? raw.url : raw;
        const n = normalizeUrl(v, { allowPrivate });
        if (n) seeds.push(n);
        else if (String(v ?? '').trim()) invalid.push(String(v));
    }
    if (o.sitemapUrl) {
        const sm = normalizeUrl(o.sitemapUrl, { allowPrivate });
        if (!sm) warn(`The sitemap address "${o.sitemapUrl}" is not a valid public web address.`);
        else {
            const r = await readSitemap(sm, maxPages, { fetchOptions, allowPrivate });
            r.warnings.forEach(warn);
            log.info(`Sitemap ${sm} gave ${r.urls.length} ${r.urls.length === 1 ? 'page' : 'pages'}.`);
            seeds.push(...r.urls);
        }
    }
    let crawlRoot = null;
    if (o.startUrl) {
        crawlRoot = normalizeUrl(o.startUrl, { allowPrivate });
        if (!crawlRoot) warn(`The start URL "${o.startUrl}" is not a valid public web address.`);
        else seeds.unshift(crawlRoot);
    }
    const queue = dedupe(seeds);
    const seen = new Set(queue);
    if (queue.length > maxPages) log.info(`Auditing the first ${maxPages} of ${queue.length} pages (page limit).`);
    queue.length = Math.min(queue.length, maxPages);
    let enqueued = queue.length;

    const stats = { audited: 0, failed: 0, blockedByRobots: 0, notHtml: 0, invalid: 0, rows: 0 };
    const pageRows = [];
    const emit = async (row) => {
        stats.rows++;
        if (row.status === 'ok') stats.audited++;
        else if (row.status === 'blocked-by-robots') stats.blockedByRobots++;
        else if (row.status === 'not-html') stats.notHtml++;
        else if (row.status === 'invalid-url') stats.invalid++;
        else stats.failed++;
        pageRows.push(row);
        await onPage(row);
    };

    for (const bad of invalid) await emit(emptyRow(bad, 'invalid-url', 'This is not a valid public web address (it needs a real domain name, starting with http:// or https://).'));
    if (!queue.length) {
        if (!invalid.length) warn('No pages to audit. Give a start URL, a sitemap URL or a list of URLs.');
        return { stats, sites: [], warnings };
    }

    // 2. Site facts, loaded once per origin
    const sites = new Map();
    const getSite = (origin) => {
        if (!sites.has(origin)) sites.set(origin, loadSite(origin));
        return sites.get(origin);
    };
    async function loadSite(origin) {
        const host = new URL(origin).host;
        const robots = await loadRobots(origin, fetchOptions);
        if (robots.state === 'unreachable') warn(`${origin}/robots.txt could not be read (${robots.error}). The robots.txt standard says to treat the site as fully disallowed, so its pages are skipped.`);
        const delay = robots.crawlDelay(ROBOTS_TOKEN);
        if (delay) {
            const capped = Math.min(delay, o.maxCrawlDelaySeconds);
            pacer.setInterval(host, capped * 1000);
            if (delay > o.maxCrawlDelaySeconds) warn(`${origin} asks for a ${delay}s crawl delay; this run waits ${capped}s between requests and may be slow.`);
        }
        const site = { origin, robots, sitemap: null, llms: null, crawlers: null };
        if (o.siteChecks && robots.state !== 'unreachable') {
            const [sitemap, llms] = await Promise.all([
                discoverSitemap(origin, robots, fetchOptions, { allowPrivate }),
                robots.isAllowed(ROBOTS_TOKEN, `${origin}/llms.txt`) ? checkLlmsTxt(origin, fetchOptions) : Promise.resolve({ url: `${origin}/llms.txt`, status: 'not-checked', message: 'robots.txt does not allow us to read /llms.txt.' }),
            ]);
            site.sitemap = { ...sitemap, set: sitemap.found && !sitemap.capped ? new Set(sitemap.urls) : null };
            site.llms = llms;
            site.crawlers = crawlerTable(robots, origin);
        }
        return site;
    }

    const links = o.checkLinks
        ? new LinkChecker({
            fetchOptions,
            checkExternal: o.checkExternalLinks,
            maxChecks: clampInt(o.maxLinkChecks, 0, 1000000, 5000),
            mayFetchInternal: async (url) => {
                const origin = originOf(url);
                if (!sites.has(origin)) return true; // another host on the same site (www): checked like an external link
                const s = await sites.get(origin);
                return s.robots.isAllowed(ROBOTS_TOKEN, url);
            },
        })
        : null;

    // 3. Audit pages
    async function auditPage(url) {
        const origin = originOf(url);
        const site = await getSite(origin);
        if (site.robots.state === 'unreachable') return emptyRow(url, 'blocked-by-robots', `robots.txt could not be read (${site.robots.error}), so the site is treated as off-limits.`);
        if (!site.robots.isAllowed(ROBOTS_TOKEN, url)) return emptyRow(url, 'blocked-by-robots', 'robots.txt does not allow crawlers to fetch this page, so it was skipped. Remove the Disallow rule, or add "User-agent: OpenSiteAudit" with "Allow: /", to audit it.');

        const res = await politeFetch(url, fetchOptions);
        links?.remember(url, res.status, res.error);
        if (res.error) return { ...emptyRow(url, 'failed', res.error), finalUrl: res.finalUrl, redirectChain: res.redirects };
        if (!res.ok) {
            const wall = looksLikeBotWall(res);
            const msg = wall
                ? `HTTP ${res.status}: bot protection (a firewall or CDN challenge) blocked a normal crawler request. AI crawlers are probably blocked the same way, even if robots.txt allows them. Allow verified search and AI crawlers in your firewall settings.`
                : `HTTP ${res.status}: the page did not load.`;
            return { ...emptyRow(url, 'failed', msg), finalUrl: res.finalUrl, statusCode: res.status, botProtection: wall, redirectChain: res.redirects };
        }
        const type = res.headers.get('content-type') || '';
        if (type && !/html|xml\+xhtml/i.test(type)) return { ...emptyRow(url, 'not-html', `Not an HTML page (${type.split(';')[0]}).`), finalUrl: res.finalUrl, statusCode: res.status };

        let facts;
        try {
            facts = extractFacts(res.body ?? '', res.finalUrl);
        } catch (err) {
            return { ...emptyRow(url, 'failed', `Could not read the HTML: ${err.message}`), finalUrl: res.finalUrl, statusCode: res.status };
        }
        // Never request private or local addresses found in a page (protects the machine running the audit).
        facts.internalLinks = facts.internalLinks.filter((l) => normalizeUrl(l, { allowPrivate }));
        facts.externalLinks = facts.externalLinks.filter((l) => normalizeUrl(l, { allowPrivate }));
        const finalOrigin = originOf(res.finalUrl);
        const finalSite = finalOrigin === origin ? site : await getSite(finalOrigin);

        // Crawl: queue new internal pages
        if (crawlRoot && sameSite(res.finalUrl, crawlRoot)) {
            for (const l of facts.internalLinks) {
                if (enqueued >= maxPages) break;
                if (seen.has(l) || looksLikeAsset(l)) continue;
                if (!o.crawlQueryStrings && new URL(l).search) continue;
                seen.add(l);
                queue.push(l);
                enqueued++;
            }
        }

        const linkResult = links ? await links.checkPage(facts.internalLinks, facts.externalLinks, clampInt(o.maxLinksPerPage, 0, 1000, 100)) : null;
        const checks = runChecks({
            url,
            fetch: res,
            facts,
            robots: finalSite.robots.state === 'unreachable' ? null : finalSite.robots,
            sitemap: finalSite.sitemap ? { found: finalSite.sitemap.found, urls: finalSite.sitemap.set } : null,
            links: linkResult,
            llmsTxt: finalSite.llms,
        });
        const R = finalSite.robots.state === 'unreachable' ? null : finalSite.robots;
        const blocked = (purpose) => (R ? AI_CRAWLERS.filter((b) => b.purpose === purpose && !R.isAllowed(b.token, res.finalUrl)).map((b) => b.token) : []);
        return buildRow(url, res, facts, checks, linkResult, { search: blocked('search'), training: blocked('training') });
    }

    let inFlight = 0;
    let stopped = false;
    const lane = async () => {
        for (;;) {
            if (shouldStop()) {
                stopped = true;
                return;
            }
            const url = queue.shift();
            if (!url) {
                if (inFlight === 0) return;
                await sleep(50);
                continue;
            }
            inFlight++;
            let row;
            try {
                row = await auditPage(url);
            } catch (err) {
                row = emptyRow(url, 'failed', `Unexpected error: ${err?.message ?? err}`);
            }
            inFlight--;
            await emit(row);
            if (stats.rows % 10 === 0) log.info(`Audited ${stats.rows} pages...`);
        }
    };
    await Promise.all(Array.from({ length: concurrency }, lane));
    if (stopped) warn('The run stopped early (limit reached).');

    // 4. Site summaries
    const summaries = [];
    for (const [origin, p] of sites) {
        const site = await p;
        const rows = pageRows.filter((r) => r.finalUrl ? originOf(r.finalUrl) === origin : originOf(r.url) === origin);
        if (!rows.length) continue;
        const s = summarizeSite(site, rows);
        summaries.push(s);
        await onSite(s);
    }
    return { stats, sites: summaries, warnings };
}

function clampInt(v, min, max, dflt) {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return Math.max(min, Math.min(max, Math.round(n)));
}

/** A row for a page that could not be audited. Same columns as a full row, so CSV exports line up. */
export function emptyRow(url, status, error) {
    return {
        url,
        finalUrl: null,
        status,
        error,
        statusCode: null,
        score: null,
        grade: null,
        seoScore: null,
        aiReadinessScore: null,
        failedChecks: 0,
        warningChecks: 0,
        passedChecks: 0,
        fixes: [],
        title: null,
        titleLength: null,
        metaDescription: null,
        metaDescriptionLength: null,
        h1: null,
        h1Count: null,
        canonical: null,
        indexable: null,
        robotsDirectives: null,
        lang: null,
        wordCount: null,
        readableWithoutJs: null,
        structuredDataTypes: [],
        imagesTotal: null,
        imagesMissingAlt: null,
        internalLinks: null,
        externalLinks: null,
        linksChecked: null,
        brokenLinks: [],
        brokenLinksCount: null,
        mixedContent: [],
        redirectChain: [],
        responseTimeMs: null,
        htmlKb: null,
        hreflangCount: null,
        openGraphComplete: null,
        twitterCard: null,
        aiSearchCrawlersBlocked: [],
        aiTrainingCrawlersBlocked: [],
        inSitemap: null,
        botProtection: false,
        checks: [],
        auditedAt: new Date().toISOString(),
    };
}

function statusOf(checks, id) {
    return checks.find((c) => c.id === id)?.status ?? null;
}

function buildRow(url, res, f, checks, linkResult, aiBlocked) {
    const score = scoreChecks(checks);
    return {
        ...emptyRow(url, 'ok', null),
        finalUrl: res.finalUrl,
        statusCode: res.status,
        score,
        grade: grade(score),
        seoScore: scoreChecks(checks, 'seo'),
        aiReadinessScore: scoreChecks(checks, 'ai'),
        failedChecks: checks.filter((c) => c.status === 'fail').length,
        warningChecks: checks.filter((c) => c.status === 'warn').length,
        passedChecks: checks.filter((c) => c.status === 'pass').length,
        fixes: fixList(checks),
        title: f.title || null,
        titleLength: f.title ? f.title.length : 0,
        metaDescription: f.metaDescription || null,
        metaDescriptionLength: f.metaDescription ? f.metaDescription.length : 0,
        h1: f.h1s[0] ?? null,
        h1Count: f.h1s.length,
        canonical: f.canonicals[0] ? safeResolve(f.canonicals[0], res.finalUrl) : null,
        indexable: statusOf(checks, 'indexable') === 'pass',
        robotsDirectives: [f.metaRobots, res.headers.get('x-robots-tag')].filter(Boolean).join(', ') || null,
        lang: f.lang || null,
        wordCount: f.wordCount,
        readableWithoutJs: statusOf(checks, 'readable-without-js') === 'pass',
        structuredDataTypes: f.structuredDataTypes,
        imagesTotal: f.imagesTotal,
        imagesMissingAlt: f.imagesMissingAlt.length,
        internalLinks: f.internalLinks.length,
        externalLinks: f.externalLinks.length,
        linksChecked: linkResult ? linkResult.checked : null,
        brokenLinks: linkResult ? linkResult.broken.slice(0, 50).map(({ url: u, status, error, internal }) => ({ url: u, status, error, internal })) : [],
        brokenLinksCount: linkResult ? linkResult.broken.length : null,
        mixedContent: f.mixed.slice(0, 20),
        redirectChain: res.redirects,
        responseTimeMs: res.timeMs,
        htmlKb: Math.round((res.bytes / 1024) * 10) / 10,
        hreflangCount: f.hreflangs.length,
        openGraphComplete: statusOf(checks, 'open-graph') === 'pass',
        twitterCard: f.twitter.card || null,
        aiSearchCrawlersBlocked: aiBlocked.search,
        aiTrainingCrawlersBlocked: aiBlocked.training,
        inSitemap: statusOf(checks, 'in-sitemap') === 'pass' ? true : statusOf(checks, 'in-sitemap') === 'na' ? null : false,
        checks: checks.map(({ id, name, category, status, message, fix }) => ({ id, name, category, status, message, fix })),
    };
}

function safeResolve(href, base) {
    try {
        return new URL(href, base).href;
    } catch {
        return href;
    }
}

const avg = (xs) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

export function summarizeSite(site, rows) {
    const ok = rows.filter((r) => r.status === 'ok');
    const dupes = (key) => {
        const m = new Map();
        for (const r of ok) if (r[key]) m.set(r[key], [...(m.get(r[key]) ?? []), r.finalUrl]);
        return [...m].filter(([, us]) => us.length > 1).map(([value, urls]) => ({ value, pages: urls.length, urls: urls.slice(0, 10) })).slice(0, 20);
    };
    const issueCounts = new Map();
    for (const r of ok) {
        for (const c of r.checks) {
            if (c.status === 'fail' || c.status === 'warn') {
                const e = issueCounts.get(c.id) ?? { check: c.name, id: c.id, failed: 0, warned: 0 };
                e[c.status === 'fail' ? 'failed' : 'warned']++;
                issueCounts.set(c.id, e);
            }
        }
    }
    const topIssues = [...issueCounts.values()].sort((a, b) => b.failed - a.failed || b.warned - a.warned).slice(0, 10);
    const crawlers = site.crawlers ?? [];
    const searchBlocked = crawlers.filter((c) => c.purpose === 'search' && c.verdict === 'blocked').map((c) => c.crawler);
    const siteFixes = [];
    if (site.robots.state === 'unreachable') siteFixes.push(`robots.txt did not load (${site.robots.error}). Crawlers treat that as "keep out". Make /robots.txt return 200 (or 404 if you have none).`);
    if (searchBlocked.length) siteFixes.push(`robots.txt blocks ${searchBlocked.join(', ')} from the whole site, so the site cannot appear in those AI search answers. Allow them unless that is intended.`);
    if (site.sitemap && !site.sitemap.found) siteFixes.push('No XML sitemap found. Publish /sitemap.xml and add a "Sitemap:" line to robots.txt.');
    else if (site.sitemap?.found && !site.robots.sitemaps.length) siteFixes.push(`Your sitemap (${site.sitemap.url}) is not listed in robots.txt. Add "Sitemap: ${site.sitemap.url}" to robots.txt.`);
    if (site.llms && site.llms.status !== 'valid' && site.llms.fix) siteFixes.push(site.llms.fix);
    if (site.robots.parsed.errors.length) siteFixes.push(`robots.txt has ${site.robots.parsed.errors.length} ${site.robots.parsed.errors.length === 1 ? 'line' : 'lines'} that crawlers cannot read, for example: ${site.robots.parsed.errors[0]}`);
    const walls = rows.filter((r) => r.botProtection).length;
    if (walls) siteFixes.push(`${walls} ${walls === 1 ? 'page was' : 'pages were'} blocked by bot protection (firewall or CDN challenge). AI crawlers are likely blocked the same way; allow verified crawlers in your firewall or CDN settings.`);
    const titleDupes = dupes('title');
    const descDupes = dupes('metaDescription');
    if (titleDupes.length) siteFixes.push(`${titleDupes.length} ${titleDupes.length === 1 ? 'title is' : 'titles are'} used on more than one page (for example "${titleDupes[0].value.slice(0, 80)}"). Give every page its own title.`);
    if (descDupes.length) siteFixes.push(`${descDupes.length} ${descDupes.length === 1 ? 'meta description is' : 'meta descriptions are'} repeated across pages. Write one per page.`);

    return {
        origin: site.origin,
        pagesAudited: ok.length,
        pagesNotAudited: rows.length - ok.length,
        averageScore: avg(ok.map((r) => r.score).filter((x) => x != null)),
        averageGrade: grade(avg(ok.map((r) => r.score).filter((x) => x != null))),
        averageSeoScore: avg(ok.map((r) => r.seoScore).filter((x) => x != null)),
        averageAiReadinessScore: avg(ok.map((r) => r.aiReadinessScore).filter((x) => x != null)),
        pagesWithBrokenLinks: ok.filter((r) => r.brokenLinksCount > 0).length,
        pagesNotReadableWithoutJs: ok.filter((r) => r.readableWithoutJs === false).length,
        pagesNoindex: ok.filter((r) => r.indexable === false).length,
        robotsTxt: { url: site.robots.url, status: site.robots.state === 'ok' ? 'found' : site.robots.state, httpStatus: site.robots.httpStatus, sitemapsListed: site.robots.sitemaps, problems: site.robots.parsed.errors.slice(0, 10) },
        aiCrawlers: crawlers,
        llmsTxt: site.llms ? { url: site.llms.url, status: site.llms.status, httpStatus: site.llms.httpStatus ?? null, links: site.llms.links ?? null, llmsFullTxt: site.llms.llmsFullTxt ?? false, message: site.llms.message } : null,
        sitemap: site.sitemap ? { found: site.sitemap.found, url: site.sitemap.url, source: site.sitemap.source, urlCount: site.sitemap.urlCount, capped: site.sitemap.capped } : null,
        duplicateTitles: titleDupes,
        duplicateMetaDescriptions: descDupes,
        topIssues,
        siteFixes,
        checkedAt: new Date().toISOString(),
    };
}

export { CHECKS, RobotsPolicy };
