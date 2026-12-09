#!/usr/bin/env node
// Command-line interface for the open-source version. No Apify account needed.
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { runAudit } from '../src/lib/index.js';
import { toCsv } from '../src/lib/csv.js';

const HELP = `open-site-audit: bulk SEO and AI-search readiness audit

Usage:
  open-site-audit <url>                      crawl the site from <url> (up to --max-pages)
  open-site-audit --only <url> [<url>...]    audit just these pages, no crawling
  open-site-audit --sitemap <sitemap-url>    audit the pages listed in a sitemap
  open-site-audit --list urls.txt            audit the URLs in a file (one per line)

Options:
  --max-pages <n>          page limit (default 50)
  --concurrency <n>        pages in flight at once (default 4)
  --no-links               skip broken-link checks
  --no-external-links      check links to your own site only
  --max-links-per-page <n> default 100
  --json <file>            write every page row and site summary as JSON
  --ndjson <file>          write one JSON line per page
  --csv <file>             write one CSV row per page (checks flattened)
  --user-agent <text>      User-Agent header (default identifies OpenSiteAudit)
  --quiet                  no progress output
  -h, --help

Hosted version with scheduling, API and no setup:
  https://apify.com/openrecords-data/seo-ai-site-audit
`;

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        only: { type: 'boolean', default: false },
        sitemap: { type: 'string' },
        list: { type: 'string' },
        'max-pages': { type: 'string', default: '50' },
        concurrency: { type: 'string', default: '4' },
        'no-links': { type: 'boolean', default: false },
        'no-external-links': { type: 'boolean', default: false },
        'max-links-per-page': { type: 'string', default: '100' },
        json: { type: 'string' },
        ndjson: { type: 'string' },
        csv: { type: 'string' },
        'user-agent': { type: 'string' },
        quiet: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
    },
});

if (values.help || (!positionals.length && !values.sitemap && !values.list)) {
    process.stdout.write(HELP);
    process.exit(values.help ? 0 : 1);
}

let urls = [...positionals];
if (values.list) urls.push(...(await readFile(values.list, 'utf8')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
const crawl = !values.only && !values.list && !values.sitemap && positionals.length === 1;
const say = (m) => values.quiet || process.stderr.write(`${m}\n`);

const pages = [];
const result = await runAudit(
    {
        startUrl: crawl ? urls[0] : '',
        urls: crawl ? [] : urls,
        sitemapUrl: values.sitemap ?? '',
        maxPages: Number(values['max-pages']),
        maxConcurrency: Number(values.concurrency),
        checkLinks: !values['no-links'],
        checkExternalLinks: !values['no-external-links'],
        maxLinksPerPage: Number(values['max-links-per-page']),
        userAgent: values['user-agent'],
    },
    {
        log: { info: say, warning: (m) => say(`warning: ${m}`) },
        onPage: (row) => {
            pages.push(row);
            say(`${row.status === 'ok' ? `${String(row.score).padStart(3)} ${row.grade}` : '  - -'}  ${row.url}${row.status === 'ok' ? '' : `  (${row.status}: ${row.error})`}`);
        },
    },
);

for (const s of result.sites) {
    say(`\n${s.origin}: average score ${s.averageScore ?? '-'} (${s.averageGrade ?? '-'}), SEO ${s.averageSeoScore ?? '-'}, AI readiness ${s.averageAiReadinessScore ?? '-'}, ${s.pagesAudited} ${s.pagesAudited === 1 ? 'page' : 'pages'} audited`);
    for (const f of s.siteFixes) say(`  - ${f}`);
}
const worst = pages.filter((p) => p.status === 'ok').sort((a, b) => a.score - b.score).slice(0, 3);
if (worst.length) {
    say('\nTop fixes on the lowest-scoring pages:');
    for (const p of worst) say(`  ${p.score} ${p.url}\n    - ${p.fixes.slice(0, 3).join('\n    - ') || 'nothing to fix'}`);
}

if (values.json) await writeFile(values.json, JSON.stringify({ pages, sites: result.sites, stats: result.stats, warnings: result.warnings }, null, 2));
if (values.ndjson) await writeFile(values.ndjson, pages.map((p) => JSON.stringify(p)).join('\n') + '\n');
if (values.csv) await writeFile(values.csv, toCsv(pages));
if (!values.json && !values.ndjson && !values.csv && !values.quiet) say('\nTip: add --json report.json or --csv report.csv to save every check.');
process.exitCode = result.stats.audited ? 0 : 2;
