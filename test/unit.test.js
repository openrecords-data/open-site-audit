import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, rulesFor, isAllowedByRules, RobotsPolicy } from '../src/lib/robots.js';
import { normalizeUrl, resolveLink, sameSite, samePage, looksLikeAsset } from '../src/lib/urls.js';
import { extractFacts, countWords } from '../src/lib/page.js';
import { runChecks, scoreChecks, grade, fixList, CHECKS } from '../src/lib/checks.js';
import { parseSitemap } from '../src/lib/sitemap.js';
import { looksLikeBotWall, decodeBody, HostPacer } from '../src/lib/http.js';
import { toCsv } from '../src/lib/csv.js';
import { emptyRow, summarizeSite } from '../src/lib/audit.js';

// ---------- robots.txt ----------
test('robots: longest match wins, allow wins ties, wildcards and $ anchors work', () => {
    const rules = [
        { allow: false, path: '/shop' },
        { allow: true, path: '/shop/public' },
        { allow: false, path: '/*.pdf$' },
        { allow: true, path: '/page' },
        { allow: false, path: '/page' },
    ];
    assert.equal(isAllowedByRules(rules, '/shop/cart'), false);
    assert.equal(isAllowedByRules(rules, '/shop/public/x'), true);
    assert.equal(isAllowedByRules(rules, '/docs/file.pdf'), false);
    assert.equal(isAllowedByRules(rules, '/docs/file.pdf?x=1'), true);
    assert.equal(isAllowedByRules(rules, '/page'), true, 'tie goes to allow');
    assert.equal(isAllowedByRules(rules, '/other'), true);
    assert.equal(isAllowedByRules([{ allow: false, path: '/' }], '/robots.txt'), true);
    assert.equal(isAllowedByRules([{ allow: false, path: '' }], '/anything'), true, 'empty Disallow allows all');
});

test('robots: groups, shared user-agent lines, case-insensitive names, sitemaps and bad lines', () => {
    const txt = `# comment\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\nCrawl-delay: 2\nSitemap: https://x.com/s.xml\nthis line is junk\nAllow: /admin/ok\n`;
    const p = parseRobots(txt);
    assert.equal(p.groups.length, 2);
    assert.deepEqual(p.groups[0].agents, ['gptbot', 'claudebot']);
    assert.deepEqual(p.sitemaps, ['https://x.com/s.xml']);
    assert.equal(p.errors.length, 1);
    assert.equal(rulesFor(p, 'claudebot').matched, 'claudebot');
    assert.equal(rulesFor(p, 'PerplexityBot').matched, '*');
    assert.equal(rulesFor(p, 'PerplexityBot').crawlDelay, 2);
    const r = new RobotsPolicy({ state: 'ok', text: txt });
    assert.equal(r.isAllowed('GPTBot', 'https://x.com/blog'), false);
    assert.equal(r.isAllowed('PerplexityBot', 'https://x.com/blog'), true);
    assert.equal(r.isAllowed('PerplexityBot', 'https://x.com/admin/x'), false);
    assert.equal(r.isAllowed('PerplexityBot', 'https://x.com/admin/ok'), true);
    assert.equal(r.siteVerdict('GPTBot', 'https://x.com').verdict, 'blocked');
    assert.equal(r.siteVerdict('PerplexityBot', 'https://x.com').verdict, 'allowed', 'generic * rules are not "partly blocked"');
});

test('robots: named group with path rules is partly blocked; missing allows all; unreachable blocks all', () => {
    const r = new RobotsPolicy({ state: 'ok', text: 'User-agent: OAI-SearchBot\nDisallow: /members/\n' });
    assert.equal(r.siteVerdict('OAI-SearchBot', 'https://x.com').verdict, 'partly-blocked');
    assert.equal(new RobotsPolicy({ state: 'missing' }).isAllowed('GPTBot', 'https://x.com/'), true);
    assert.equal(new RobotsPolicy({ state: 'unreachable' }).isAllowed('GPTBot', 'https://x.com/'), false);
    assert.equal(new RobotsPolicy({ state: 'ok', text: 'User-agent: *\nDisallow: /a%2Db\n' }).isAllowed('x', 'https://x.com/a-b'), false, 'percent-encoding is normalised');
});

// ---------- URLs ----------
test('urls: cleaning, private hosts, links, same site and same page', () => {
    assert.equal(normalizeUrl('example.com/a#x'), 'https://example.com/a');
    assert.equal(normalizeUrl('ftp://example.com'), null);
    assert.equal(normalizeUrl('http://localhost:3000'), null);
    assert.equal(normalizeUrl('http://192.168.1.4/'), null);
    assert.equal(normalizeUrl('http://user:pw@example.com/'), null);
    assert.equal(normalizeUrl('http://127.0.0.1:8080/', { allowPrivate: true }), 'http://127.0.0.1:8080/');
    assert.equal(resolveLink('mailto:a@b.c', 'https://x.com/'), null);
    assert.equal(resolveLink('#top', 'https://x.com/'), null);
    assert.equal(resolveLink('../b?q=1#f', 'https://x.com/a/c'), 'https://x.com/b?q=1');
    assert.ok(sameSite('https://www.x.com/a', 'https://x.com/b'));
    assert.ok(!sameSite('https://blog.x.com/', 'https://x.com/'));
    assert.ok(samePage('https://X.com/a/', 'https://x.com/a'));
    assert.ok(!samePage('https://x.com/a?p=2', 'https://x.com/a'));
    assert.ok(looksLikeAsset('https://x.com/a.pdf'));
    assert.ok(!looksLikeAsset('https://x.com/a.html'));
});

// ---------- HTML facts ----------
const GOOD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Good title for a test page here</title>
<meta name="description" content="A description that is long enough to pass the length check because it has more than seventy characters.">
<link rel="canonical" href="https://x.com/good"><meta name="viewport" content="width=device-width">
<meta property="og:title" content="t"><meta property="og:description" content="d"><meta property="og:image" content="https://x.com/i.png">
<meta name="twitter:card" content="summary">
<link rel="alternate" hreflang="en" href="https://x.com/good"><link rel="alternate" hreflang="x-default" href="https://x.com/good">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization"},{"@type":["Article","NewsArticle"],"dateModified":"2026-12-01"}]}</script>
</head><body><h1>Main</h1><h2>Part</h2><p>${'lorem '.repeat(320)}</p><a href="/about">About</a><a href="https://other.com/">Other</a><img src="/a.png" alt="A"></body></html>`;

test('facts: head tags, structured data types, links, words', () => {
    const f = extractFacts(GOOD, 'https://x.com/good');
    assert.equal(f.title, 'Good title for a test page here');
    assert.deepEqual(f.structuredDataTypes.sort(), ['Article', 'NewsArticle', 'Organization']);
    assert.deepEqual(f.dates, ['2026-12-01']);
    assert.deepEqual(f.internalLinks, ['https://x.com/about']);
    assert.deepEqual(f.externalLinks, ['https://other.com/']);
    assert.equal(f.hreflangs.length, 2);
    assert.ok(f.wordCount >= 320);
    assert.equal(countWords('<p>one</p> two-three 你好世界'.replace(/<[^>]+>/g, ' ')), 4);
});

test('facts: mixed content on https, missing alt, JS shell, base href', () => {
    const html = '<html><head><base href="https://cdn.x.com/sub/"><script src="http://evil.com/a.js"></script><script src="/b.js"></script><script src="/c.js"></script></head><body><div id="__next"></div><img src="http://x.com/p.png"><img src="q.png" alt=""><a href="page">p</a></body></html>';
    const f = extractFacts(html, 'https://x.com/');
    assert.equal(f.mixed.length, 2);
    assert.equal(f.mixed.filter((m) => m.active).length, 1);
    assert.equal(f.imagesMissingAlt.length, 1, 'alt="" counts as present (decorative)');
    assert.ok(f.appRootEmpty);
    assert.deepEqual(f.externalLinks, ['https://cdn.x.com/sub/page']);
});

// ---------- checks ----------
function ctxFor(html, url, extra = {}) {
    return {
        url,
        fetch: { status: 200, url, finalUrl: url, redirects: [], timeMs: 300, bytes: html.length, truncated: false, headers: new Headers({ 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'br' }) },
        facts: extractFacts(html, url),
        robots: new RobotsPolicy({ state: 'ok', text: 'User-agent: *\nAllow: /\n' }),
        sitemap: { found: true, urls: new Set([url]) },
        links: { checked: 2, broken: [], unverified: 0, skipped: 0 },
        llmsTxt: { status: 'valid', message: 'llms.txt found' },
        ...extra,
    };
}
const status = (checks, id) => checks.find((c) => c.id === id).status;

test('checks: a well-built page passes every scored check and scores 100', () => {
    const checks = runChecks(ctxFor(GOOD, 'https://x.com/good'));
    const notPass = checks.filter((c) => c.weight && !['pass', 'na'].includes(c.status));
    assert.deepEqual(notPass.map((c) => `${c.id}:${c.status}:${c.message}`), []);
    assert.equal(scoreChecks(checks), 100);
    assert.equal(grade(100), 'A');
    assert.equal(fixList(checks).length, 0);
    assert.ok(checks.length >= 30, `${checks.length} checks`);
    assert.equal(new Set(checks.map((c) => c.id)).size, CHECKS.length);
});

test('checks: a broken page fails the right checks with plain-English fixes', () => {
    const html = '<html><head><title>x</title><meta name="robots" content="noindex,nosnippet"><link rel="canonical" href="/a"><link rel="canonical" href="/b"><script type="application/ld+json">{bad</script><script src="/1.js"></script><script src="/2.js"></script><script src="/3.js"></script></head><body><div id="root"></div><h1>a</h1><h1>b</h1><img src="1.png"></body></html>';
    const url = 'https://x.com/Some_Page';
    const ctx = ctxFor(html, url, {
        robots: new RobotsPolicy({ state: 'ok', text: 'User-agent: OAI-SearchBot\nDisallow: /\nUser-agent: GPTBot\nDisallow: /\n' }),
        sitemap: { found: false, urls: null },
        links: { checked: 3, broken: [{ url: 'https://x.com/gone', status: 404, internal: true }], unverified: 0, skipped: 0 },
    });
    ctx.fetch.redirects = [{ url: 'http://x.com/a', status: 301 }, { url: 'https://x.com/a', status: 301 }];
    ctx.fetch.timeMs = 4200;
    const checks = runChecks(ctx);
    for (const [id, s] of Object.entries({ indexable: 'fail', 'snippet-allowed': 'fail', canonical: 'fail', 'structured-data': 'fail', 'readable-without-js': 'fail', h1: 'warn', 'ai-search-crawlers': 'fail', 'broken-links': 'fail', 'in-sitemap': 'fail', redirects: 'fail', 'response-time': 'fail', 'url-format': 'warn', 'meta-description': 'fail', 'image-alt': 'fail', 'ai-training-crawlers': 'info' })) {
        assert.equal(status(checks, id), s, id);
    }
    const score = scoreChecks(checks);
    assert.ok(score < 50, `score ${score}`);
    const fixes = fixList(checks);
    assert.ok(fixes[0].length > 20);
    assert.ok(fixes.some((f) => /OAI-SearchBot/.test(f)));
    assert.ok(!fixes.some((f) => /GPTBot/.test(f) && /training/i.test(f)), 'blocking training bots is not presented as a fix');
});

test('checks: little text on a page without JavaScript is not blamed on JavaScript', () => {
    const checks = runChecks(ctxFor('<html><head><title>Short page title here ok</title></head><body><p>Just a few words.</p></body></html>', 'https://x.com/'));
    assert.equal(status(checks, 'readable-without-js'), 'pass');
    assert.equal(status(checks, 'content-depth'), 'fail');
});

test('checks: hreflang problems are found', () => {
    const html = '<html><head><title>t</title><link rel="alternate" hreflang="english" href="/en"><link rel="alternate" hreflang="de" href="https://x.com/de"></head><body></body></html>';
    const c = runChecks(ctxFor(html, 'https://x.com/en')).find((x) => x.id === 'hreflang');
    assert.equal(c.status, 'warn');
    assert.match(c.message, /invalid codes: english/);
    assert.match(c.message, /relative URL/);
});

// ---------- misc ----------
test('sitemap parsing: urlset, index and CDATA', () => {
    assert.deepEqual(parseSitemap('<urlset><url><loc>https://x.com/a?b=1&amp;c=2</loc></url><url><loc><![CDATA[https://x.com/b]]></loc></url></urlset>').locs, ['https://x.com/a?b=1&c=2', 'https://x.com/b']);
    const idx = parseSitemap('<sitemapindex><sitemap><loc>https://x.com/s1.xml</loc></sitemap></sitemapindex>');
    assert.ok(idx.isIndex);
    assert.ok(!parseSitemap('<html></html>').isUrlset);
});

test('bot wall detection and charset decoding', () => {
    assert.ok(looksLikeBotWall({ status: 403, headers: new Headers({ 'cf-mitigated': 'challenge' }), body: '' }));
    assert.ok(looksLikeBotWall({ status: 403, headers: new Headers(), body: '<title>Just a moment...</title>' }));
    assert.ok(!looksLikeBotWall({ status: 404, headers: new Headers(), body: 'captcha' }));
    assert.equal(decodeBody(Buffer.from([0x63, 0x61, 0x66, 0xe9]), 'text/html; charset=windows-1252'), 'café');
    assert.equal(decodeBody(Buffer.from('<meta charset="utf-8">é'), null), '<meta charset="utf-8">é');
});

test('host pacer spaces requests to the same host and honours a crawl delay', async () => {
    let now = 0;
    const waits = [];
    const p = new HostPacer(250, { now: () => now, wait: async (ms) => waits.push(ms) });
    await p.acquire('a.com');
    await p.acquire('a.com');
    await p.acquire('b.com');
    p.setInterval('c.com', 2000);
    await p.acquire('c.com');
    await p.acquire('c.com');
    assert.deepEqual(waits, [250, 2000]);
});

test('csv export has one line per row and one column per check', () => {
    const row = emptyRow('https://x.com/', 'failed', 'Domain not found, "quoted"');
    const csv = toCsv([row]);
    const lines = csv.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.ok(lines[0].includes('check:ai-search-crawlers'));
    assert.ok(lines[1].includes('"Domain not found, ""quoted"""'));
});

test('site summary: duplicates, top issues and site fixes', () => {
    const robots = new RobotsPolicy({ state: 'ok', text: 'User-agent: PerplexityBot\nDisallow: /\n' });
    const mk = (u, title) => ({ ...emptyRow(u, 'ok', null), finalUrl: u, title, score: 80, seoScore: 80, aiReadinessScore: 70, checks: [{ id: 'h1', name: 'One H1 heading', status: 'fail' }] });
    const s = summarizeSite(
        { origin: 'https://x.com', robots, sitemap: { found: false }, llms: { status: 'missing', fix: 'Optional: publish /llms.txt' }, crawlers: [{ crawler: 'PerplexityBot', purpose: 'search', verdict: 'blocked' }] },
        [mk('https://x.com/a', 'Same'), mk('https://x.com/b', 'Same'), emptyRow('https://x.com/c', 'failed', 'x')],
    );
    assert.equal(s.pagesAudited, 2);
    assert.equal(s.pagesNotAudited, 1);
    assert.equal(s.averageScore, 80);
    assert.equal(s.duplicateTitles[0].pages, 2);
    assert.equal(s.topIssues[0].failed, 2);
    assert.ok(s.siteFixes.some((f) => /PerplexityBot/.test(f)));
    assert.ok(s.siteFixes.some((f) => /sitemap/i.test(f)));
});
