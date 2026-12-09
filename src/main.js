// Apify Actor entry point. The audit itself lives in src/lib and runs without Apify too (see bin/open-site-audit.js).
import { Actor, log } from 'apify';
import { runAudit } from './lib/index.js';

export const EVENT_PAGE = 'page-audited';

await Actor.init();
const started = Date.now();
const input = (await Actor.getInput()) ?? {};
const {
    startUrl = '',
    sitemapUrl = '',
    urls = [],
    maxPages = 50,
    checkLinks = true,
    checkExternalLinks = true,
    maxLinksPerPage = 100,
    maxConcurrency = 4,
    crawlQueryStrings = false,
} = input;

const urlList = (Array.isArray(urls) ? urls : []).map((u) => (typeof u === 'object' && u ? u.url : u)).filter((u) => typeof u === 'string' && u.trim());
if (!String(startUrl).trim() && !String(sitemapUrl).trim() && !urlList.length) {
    await Actor.fail('Give a start URL to crawl, a sitemap URL, or a list of page URLs.');
}
if (!Number.isInteger(maxPages) || maxPages < 1) await Actor.fail('"maxPages" must be a whole number of 1 or more.');

let limitReached = false;
let charged = 0;
const result = await runAudit(
    {
        startUrl: String(startUrl).trim(),
        sitemapUrl: String(sitemapUrl).trim(),
        urls: urlList,
        maxPages,
        checkLinks,
        checkExternalLinks,
        maxLinksPerPage,
        maxConcurrency: Math.min(Math.max(1, maxConcurrency), 10),
        crawlQueryStrings,
    },
    {
        log: { info: (m) => log.info(m), warning: (m) => log.warning(m) },
        shouldStop: () => limitReached,
        // Test-only switch (set by the owner, never by buyers): lets the end-to-end tests audit a local server.
        allowPrivateHosts: process.env.SITE_AUDIT_ALLOW_PRIVATE === '1',
        onPage: async (row) => {
            // Only fully audited pages are charged. Failed fetches, robots.txt blocks, non-HTML files and bad URLs are free.
            const res = row.status === 'ok' ? await Actor.pushData(row, EVENT_PAGE) : await Actor.pushData(row);
            if (row.status === 'ok') charged++;
            if (res?.eventChargeLimitReached) limitReached = true;
            const n = charged;
            if (n && n % 10 === 0) await Actor.setStatusMessage(`Audited ${n} pages...`);
        },
    },
);

await Actor.setValue('SITE_SUMMARY', result.sites);
const seconds = Math.round((Date.now() - started) / 1000);
const summary = { ...result.stats, sites: result.sites.map((s) => ({ origin: s.origin, pagesAudited: s.pagesAudited, averageScore: s.averageScore, averageGrade: s.averageGrade, siteFixes: s.siteFixes.length })), warnings: result.warnings, stoppedEarly: limitReached ? 'The spending limit for this run was reached.' : null, seconds };
await Actor.setValue('SUMMARY', summary);

if (!result.stats.rows) await Actor.fail(result.warnings[0] ?? 'No pages could be audited.');
const avg = result.sites.length ? result.sites.map((s) => `${s.origin} ${s.averageScore ?? '-'}/100`).join(', ') : 'no site';
const text = `Done in ${seconds}s. ${result.stats.audited} ${result.stats.audited === 1 ? 'page' : 'pages'} audited, ${result.stats.failed} failed, ${result.stats.blockedByRobots} skipped by robots.txt${result.stats.notHtml ? `, ${result.stats.notHtml} not HTML` : ''}. Average: ${avg}.${limitReached ? ' Stopped at the spending limit.' : ''}`;
log.info(text);
await Actor.setStatusMessage(text);
await Actor.exit();
