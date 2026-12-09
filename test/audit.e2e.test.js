import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startSite } from './server.js';
import { runAudit } from '../src/lib/index.js';
import { politeFetch } from '../src/lib/http.js';

const root = new URL('..', import.meta.url).pathname;
const opts = { minDelayMs: 100 };

test('fetch records every redirect hop', async () => {
    const site = await startSite();
    try {
        const r = await politeFetch(`${site.base}/redirect`);
        assert.equal(r.status, 200);
        assert.equal(r.finalUrl, `${site.base}/good`);
        assert.deepEqual(r.redirects.map((x) => x.status), [301, 302]);
        assert.match(site.hits[0].ua, /OpenSiteAudit/);
    } finally {
        await site.close();
    }
});

test('crawl: follows links, obeys robots.txt, skips files and query URLs, finds problems', async () => {
    const site = await startSite();
    try {
        const rows = [];
        const res = await runAudit({ ...opts, startUrl: `${site.base}/`, maxPages: 20 }, { allowPrivateHosts: true, onPage: (r) => rows.push(r) });
        const by = (p) => rows.find((r) => r.url === `${site.base}${p}`);
        // robots.txt: "/secret" is disallowed for everyone, so it is never requested
        assert.equal(by('/secret/page').status, 'blocked-by-robots');
        assert.ok(!site.hits.some((h) => h.path === '/secret/page'), 'disallowed page was requested');
        assert.ok(!site.hits.some((h) => h.path === '/file.pdf' && h.method === 'GET' && rows.some((r) => r.url.endsWith('.pdf'))), 'pdf should not be crawled as a page');
        assert.ok(!rows.some((r) => r.url.includes('?sort')), 'query-string URLs are not crawled by default');
        assert.ok(!site.hits.some((h) => h.path === '/unreachable'), 'local links are never requested');

        assert.equal(by('/broken').status, 'failed');
        assert.match(by('/broken').error, /HTTP 404/);
        const home = by('/');
        assert.equal(home.status, 'ok');
        assert.ok(home.brokenLinksCount >= 1, 'home links to /broken');
        assert.ok(home.brokenLinks.some((b) => b.url.endsWith('/broken') && b.status === 404));
        assert.ok(home.fixes.length > 0);
        assert.equal(home.checks.find((c) => c.id === 'heading-order').status, 'warn');
        assert.equal(home.imagesMissingAlt, 1);
        // GPTBot is blocked site-wide (training, info only); search bots are allowed
        assert.deepEqual(home.aiTrainingCrawlersBlocked, ['GPTBot']);
        assert.deepEqual(home.aiSearchCrawlersBlocked, []);
        assert.equal(home.inSitemap, true);

        const good = by('/good');
        assert.ok(good.score >= 90, `good page scored ${good.score}: ${good.fixes.join(' | ')}`);
        assert.deepEqual(good.structuredDataTypes, ['Article']);

        const spa = by('/spa');
        assert.equal(spa.readableWithoutJs, false);
        assert.equal(spa.checks.find((c) => c.id === 'readable-without-js').status, 'fail');

        const hidden = by('/noindex');
        assert.equal(hidden.indexable, false);
        assert.equal(hidden.checks.find((c) => c.id === 'snippet-allowed').status, 'fail');
        assert.equal(hidden.checks.find((c) => c.id === 'structured-data').status, 'fail');
        assert.equal(hidden.inSitemap, false);

        // PerplexityBot is blocked only from /private/: a search crawler blocked on that page
        const priv = by('/private/x');
        assert.deepEqual(priv.aiSearchCrawlersBlocked, ['PerplexityBot']);
        assert.equal(priv.checks.find((c) => c.id === 'ai-search-crawlers').status, 'fail');

        // /redirect is crawled as a link, audited at its final URL with 2 hops
        const red = by('/redirect');
        assert.equal(red.finalUrl, `${site.base}/good`);
        assert.equal(red.checks.find((c) => c.id === 'redirects').status, 'fail');

        // Site summary
        assert.equal(res.sites.length, 1);
        const s = res.sites[0];
        assert.equal(s.robotsTxt.status, 'found');
        assert.equal(s.sitemap.found, true);
        assert.equal(s.sitemap.source, 'robots.txt');
        assert.equal(s.llmsTxt.status, 'html-instead-of-text');
        assert.equal(s.aiCrawlers.find((c) => c.crawler === 'GPTBot').verdict, 'blocked');
        assert.equal(s.aiCrawlers.find((c) => c.crawler === 'PerplexityBot').verdict, 'partly-blocked');
        assert.equal(s.aiCrawlers.find((c) => c.crawler === 'OAI-SearchBot').verdict, 'allowed');
        assert.ok(s.duplicateTitles.some((d) => d.value.startsWith('A good page')), 'the redirect lands on /good twice');
        assert.ok(s.siteFixes.some((f) => /llms\.txt/.test(f)));
        assert.equal(res.stats.audited + res.stats.failed + res.stats.blockedByRobots + res.stats.notHtml, rows.length);

        // Each link was requested at most once per method (shared cache)
        const counts = {};
        for (const h of site.hits) counts[`${h.method} ${h.path}`] = (counts[`${h.method} ${h.path}`] ?? 0) + 1;
        assert.ok((counts['GET /broken'] ?? 0) + (counts['HEAD /broken'] ?? 0) <= 3, JSON.stringify(counts));
    } finally {
        await site.close();
    }
});

test('list mode with a page limit, a sitemap, a bad URL and a non-HTML file', async () => {
    const site = await startSite();
    try {
        const rows = [];
        const res = await runAudit({ ...opts, urls: ['not a url', `${site.base}/file.pdf`], sitemapUrl: `${site.base}/sitemap.xml`, maxPages: 3, checkLinks: false }, { allowPrivateHosts: true, onPage: (r) => rows.push(r) });
        assert.equal(rows.find((r) => r.url === 'not a url').status, 'invalid-url');
        assert.equal(rows.find((r) => r.url.endsWith('.pdf')).status, 'not-html');
        assert.equal(rows.filter((r) => r.status !== 'invalid-url').length, 3, 'page limit applies to the combined list');
        assert.equal(res.stats.invalid, 1);
        assert.ok(rows.filter((r) => r.status === 'ok').every((r) => r.checks.find((c) => c.id === 'broken-links').status === 'na'));
    } finally {
        await site.close();
    }
});

test('stop hook ends the run early (spending limit)', async () => {
    const site = await startSite();
    try {
        const rows = [];
        await runAudit({ ...opts, startUrl: `${site.base}/`, maxPages: 20, maxConcurrency: 1, checkLinks: false }, { allowPrivateHosts: true, onPage: (r) => rows.push(r), shouldStop: () => rows.length >= 2 });
        assert.equal(rows.length, 2);
    } finally {
        await site.close();
    }
});

test('bot wall is reported in plain words, and an unreachable robots.txt means skip', async () => {
    const site = await startSite();
    try {
        const rows = [];
        await runAudit({ ...opts, urls: [`${site.base}/wall`], checkLinks: false }, { allowPrivateHosts: true, onPage: (r) => rows.push(r) });
        assert.equal(rows[0].status, 'failed');
        assert.equal(rows[0].botProtection, true);
        assert.match(rows[0].error, /bot protection/);
    } finally {
        await site.close();
    }
    const rows = [];
    await runAudit({ urls: ['http://127.0.0.1:9/'], checkLinks: false, timeoutSeconds: 5 }, { allowPrivateHosts: true, onPage: (r) => rows.push(r) });
    assert.equal(rows[0].status, 'blocked-by-robots');
    assert.match(rows[0].error, /robots\.txt could not be read/);
});

function runActor(input, env = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'site-audit-e2e-'));
    mkdirSync(join(dir, 'key_value_stores/default'), { recursive: true });
    writeFileSync(join(dir, 'key_value_stores/default/INPUT.json'), JSON.stringify(input));
    return new Promise((resolve) => {
        const child = spawn('node', [join(root, 'src/main.js')], {
            cwd: root,
            env: { ...process.env, CRAWLEE_STORAGE_DIR: dir, APIFY_TOKEN: '', APIFY_IS_AT_HOME: '', SITE_AUDIT_ALLOW_PRIVATE: '1', ...env },
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        child.on('close', (code) => {
            const ds = join(dir, 'datasets/default');
            const rows = existsSync(ds) ? readdirSync(ds).filter((f) => /^\d+\.json$/.test(f)).sort().map((f) => JSON.parse(readFileSync(join(ds, f), 'utf8'))) : [];
            const kv = join(dir, 'key_value_stores/default');
            const read = (k) => {
                const f = [join(kv, `${k}.json`), join(kv, k)].find((x) => existsSync(x));
                return f ? JSON.parse(readFileSync(f, 'utf8')) : null;
            };
            resolve({ code, out, rows, summary: read('SUMMARY'), sites: read('SITE_SUMMARY') });
        });
    });
}

test('Actor end to end: dataset rows, SITE_SUMMARY and SUMMARY records', async () => {
    const site = await startSite();
    try {
        const a = await runActor({ startUrl: `${site.base}/`, maxPages: 6 });
        assert.equal(a.code, 0, a.out);
        assert.equal(a.rows.length, 6);
        assert.ok(a.rows.some((r) => r.status === 'ok'));
        assert.equal(a.sites.length, 1);
        assert.ok(a.sites[0].aiCrawlers.length >= 10);
        assert.equal(a.summary.rows, 6);
        assert.match(a.out, /pages? audited/);
    } finally {
        await site.close();
    }
});

test('Actor end to end: no input fails with a clear message', async () => {
    const a = await runActor({});
    assert.notEqual(a.code, 0);
    assert.match(a.out, /Give a start URL/);
});
