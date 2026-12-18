# SEO & AI Search Readiness Site Audit

Audit a whole website for **classic SEO** and **AI-search readiness** in one pass. Give it a start URL, a sitemap or a list of pages. You get back **one row per page** with a 0 to 100 score, a letter grade and **plain-English fixes**, plus a **site summary** that covers robots.txt rules for AI crawlers, llms.txt and sitemap health.

![Terminal output of open-site-audit run on crawlee.dev: one score and grade per page, then a site summary and the top fixes](https://raw.githubusercontent.com/openrecords-data/open-site-audit/main/docs/sample-output.png)

- **Free and open source (MIT).** Run it on your own computer as a CLI or a Node.js library. No account, no API key.
- **Hosted version on Apify:** [apify.com/openrecords-data/seo-ai-site-audit](https://apify.com/openrecords-data/seo-ai-site-audit). It runs the same code in the cloud, so there is nothing to install. It adds scheduling, an API, webhooks, exports to CSV, Excel or JSON, and integrations. You pay per page audited: $0.008 per page, and pages that fail, are blocked by robots.txt or are not HTML are free.

## Who uses this

- **Site owners** checking whether AI search crawlers such as GPTBot, ClaudeBot and PerplexityBot can read their pages, and whether llms.txt is in place.
- **SEO freelancers and agencies** auditing client sites in bulk and handing over a scored list of fixes.
- **Developers** adding a site check to CI, or running the free CLI on their own computer before deploying.

## What it checks (34 checks per page)

Scored checks have weights (1 to 3). A check passes for full points, a warning gets half and a failure gets none. Checks with weight 0 are reported as information and don't change the score. The **SEO score** and the **AI readiness score** are worked out the same way, each using only its own checks.

| Check | What it looks at | Group | Weight |
|---|---|---|---|
| `http-status` | Page loads (HTTP 200) | SEO | 3 |
| `redirects` | No redirects needed to reach the page (each hop is recorded) | SEO | 2 |
| `https` | Served over HTTPS | SEO | 3 |
| `response-time` | Fast server response | SEO | 2 |
| `page-size` | HTML size | SEO | 1 |
| `compression` | Compressed transfer (gzip/brotli) | SEO | 1 |
| `title` | Title tag present | SEO | 3 |
| `title-length` | Title length (about 30 to 65 characters) | SEO | 1 |
| `meta-description` | Meta description present | SEO | 2 |
| `meta-description-length` | Meta description length (about 120 to 160 characters) | SEO | 1 |
| `h1` | Exactly one H1 heading | SEO | 2 |
| `heading-order` | Heading levels in order | SEO | 1 |
| `canonical` | Canonical URL present and valid | SEO | 2 |
| `indexable` | Not blocked by `noindex` (robots meta tag or X-Robots-Tag header) | SEO | 3 |
| `lang` | Language declared | SEO | 1 |
| `viewport` | Mobile viewport | SEO | 1 |
| `charset` | Character set declared | SEO | 1 |
| `hreflang` | hreflang tags valid (absolute URLs, valid codes, x-default, self-reference) | SEO | 1 |
| `open-graph` | Open Graph tags (og:title, og:description, og:image) | SEO | 1 |
| `twitter-card` | X/Twitter card | SEO | 1 |
| `image-alt` | Images have alt text | SEO | 1 |
| `broken-links` | No broken internal or external links | SEO | 2 |
| `mixed-content` | No http:// resources on an https page | SEO | 2 |
| `internal-links` | Links to other pages on the site | SEO | 1 |
| `url-format` | Clean URL (length, case, underscores, parameters) | SEO | 1 |
| `structured-data` | schema.org JSON-LD present and parseable | AI | 2 |
| `readable-without-js` | Main text is in the raw HTML, not only added later by JavaScript | AI | 3 |
| `content-depth` | Enough text for search engines and AI answers to quote | AI | 1 |
| `ai-search-crawlers` | robots.txt allows AI search crawlers: OAI-SearchBot, ChatGPT-User, Claude-SearchBot, Claude-User, PerplexityBot, Perplexity-User, Googlebot, Bingbot | AI | 3 |
| `ai-training-crawlers` | robots.txt rules for training crawlers: GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, Meta-ExternalAgent, CCBot. **Information only**, because blocking them is a valid choice | AI | 0 |
| `snippet-allowed` | No `nosnippet` or `max-snippet:0` | AI | 2 |
| `in-sitemap` | The page is listed in the XML sitemap | AI | 1 |
| `llms-txt` | /llms.txt exists, is Markdown and not an HTML page (information only) | AI | 0 |
| `freshness` | Published or updated dates (information only) | AI | 0 |

Grades: A is 90 or more, B 80+, C 70+, D 60+ and F below 60.

**Site summary (one per site):** average scores, robots.txt status, a table of AI crawlers allowed or blocked, llms.txt and llms-full.txt status, sitemap status, repeated titles and descriptions, the most common issues, and site-wide fixes.

## Polite by design

- **Always respects robots.txt** (RFC 9309: the longest match wins, and `*` and `$` work), using the token `OpenSiteAudit` and falling back to the `*` group. Pages that robots.txt blocks are listed but not fetched. If robots.txt can't be reached (a 5xx or network error), the site is skipped, as the RFC says.
- Honours `Crawl-delay` (capped at 10 s), and waits at least 250 ms between requests to the same host. Default concurrency is 4 pages.
- Backs off on 429 and 503 and follows `Retry-After`.
- Identifies itself: `Mozilla/5.0 (compatible; OpenSiteAudit/0.1; +https://apify.com/openrecords-data)`.
- Link checks use HEAD first. A 401, 403, 429 or 999 response counts as "could not verify", never as "broken".
- Never fetches private or local network addresses.

## Self-host for free

You need Node.js 22 or newer.

```bash
git clone https://github.com/openrecords-data/open-site-audit.git
cd open-site-audit
npm install --omit=optional     # skip the Apify SDK, which you don't need locally
node bin/open-site-audit.js https://example.com/ --max-pages 20
```

Or link it as a command with `npm link`, then run `open-site-audit ...`.

### CLI

```
open-site-audit <url>                      crawl the site from <url> (up to --max-pages)
open-site-audit --only <url> [<url>...]    audit just these pages, no crawling
open-site-audit --sitemap <sitemap-url>    audit the pages listed in a sitemap
open-site-audit --list urls.txt            audit the URLs in a file (one per line)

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
```

Example output:

```
 97 A  https://crawlee.dev/
 95 A  https://crawlee.dev/blog

https://crawlee.dev: average score 97 (A), SEO 98, AI readiness 96, 8 pages audited
  - 1 meta description is repeated across pages. Write one per page.
```

### Library

```js
import { runAudit, toCsv } from 'open-site-audit'; // or './src/lib/index.js'

const result = await runAudit(
    { sitemapUrl: 'https://example.com/sitemap.xml', maxPages: 100, checkExternalLinks: false },
    { onPage: (row) => console.log(row.score, row.url) },
);
console.log(result.sites[0].siteFixes);
const csv = toCsv(result.pages);
```

Options are `startUrl`, `sitemapUrl`, `urls`, `maxPages` (50), `maxConcurrency` (4), `checkLinks` (true), `checkExternalLinks` (true), `maxLinksPerPage` (100), `crawlQueryStrings` (false), `userAgent` and `timeoutSeconds` (20). Hooks are `onPage(row)`, `onSite(summary)`, `shouldStop()` and `log`.

## Run it on Apify (paid, no setup)

[**SEO & AI Search Readiness Site Audit on Apify**](https://apify.com/openrecords-data/seo-ai-site-audit) runs the same code in the cloud:

- Schedule weekly audits and get alerts through webhooks, Slack, Zapier or Make.
- Call it from the Apify API or MCP and get JSON, CSV or Excel back.
- Pay per page audited. Pages that fail to load, are blocked by robots.txt or aren't HTML are free.

Input fields: `startUrl`, `sitemapUrl`, `urls`, `maxPages`, `checkLinks`, `checkExternalLinks`, `maxLinksPerPage`, `maxConcurrency` (up to 10) and `crawlQueryStrings`. The dataset has one row per page, the `SITE_SUMMARY` record holds the site summaries, and `SUMMARY` holds the run totals.

## Output: one row per page

| Field | Meaning |
|---|---|
| `url`, `finalUrl` | The address audited, and where it ended up after redirects |
| `status` | `ok`, `failed`, `blocked-by-robots`, `not-html` or `invalid-url` |
| `error` | Why the page failed, in plain words (for example "Blocked by bot protection (HTTP 403)") |
| `score`, `grade`, `seoScore`, `aiReadinessScore` | 0 to 100 scores and an A to F grade |
| `failedChecks`, `warningChecks`, `passedChecks` | Check counts |
| `fixes` | Plain-English fixes, most important first |
| `checks` | Every check: `id`, `name`, `category`, `status` (pass, warn, fail or info), `message`, `fix` |
| `title`, `metaDescription`, `h1`, `h1Count`, `canonical`, `lang` | Head and heading facts |
| `indexable`, `robotsDirectives` | noindex and other directives from the meta tag and X-Robots-Tag |
| `wordCount`, `readableWithoutJs` | Text in the raw HTML |
| `structuredDataTypes` | schema.org types found, for example `Article` or `Product` |
| `imagesTotal`, `imagesMissingAlt` | Image alt text |
| `internalLinks`, `externalLinks`, `linksChecked`, `brokenLinks`, `brokenLinksCount` | Link facts |
| `mixedContent`, `redirectChain`, `statusCode`, `responseTimeMs`, `htmlKb` | Transport facts |
| `hreflangCount`, `openGraphComplete`, `twitterCard` | Social and language tags |
| `aiSearchCrawlersBlocked`, `aiTrainingCrawlersBlocked` | AI crawlers that robots.txt keeps off this page |
| `inSitemap`, `botProtection`, `auditedAt` | Other facts |

## Limits

- It reads raw HTML and does not run JavaScript. That's on purpose: most AI crawlers don't run JavaScript either, so `readable-without-js` shows what they see.
- Firewalls and CDN bot protection can block any non-browser client. Those pages are reported as failed with the reason, and they are free on Apify.
- Scores are a guide to fixes, not a ranking prediction.

## FAQ

**Does it follow robots.txt?**
Yes, always. Pages that robots.txt blocks are not fetched, and they are not charged.

**Does it run JavaScript?**
No. It reads the raw HTML, which is what most AI crawlers see. The `readable-without-js` check tells you if a page's text only shows up after scripts run.

**What does it cost?**
$0.008 per page audited, plus a start fee of $0.00005 per run. Pages that fail to load, are blocked by robots.txt or are not HTML are free, and so is the site summary.

**Can I use it for free?**
Yes. The same code is open source (MIT) on [GitHub](https://github.com/openrecords-data/open-site-audit). Run it on your own computer with Node.js. The Apify version adds scheduling, an API, exports and no setup.

**How many pages does it check?**
As many as **Maximum pages** allows (50 by default). Start from a URL, a sitemap or a list of pages.

## More tools from OpenRecords Data

- [Bulk PageSpeed & Core Web Vitals Checker](https://apify.com/openrecords-data/bulk-pagespeed-checker): Google PageSpeed Insights and Chrome UX Report on a list of URLs or a sitemap, mobile and desktop.
- [Company Jobs Feed](https://apify.com/openrecords-data/company-jobs-feed): Open jobs read straight from company career boards (Greenhouse, Lever, Ashby and more).
- [Remote Jobs Feed](https://apify.com/openrecords-data/remote-jobs-feed): Remote jobs from open job feeds, duplicates merged, with an only-new mode for daily runs.
- [SEC Form D Funding Radar](https://apify.com/openrecords-data/sec-form-d-funding-radar): Companies that just filed an SEC Form D to raise private money.

All tools: [apify.com/openrecords-data](https://apify.com/openrecords-data)

## Development

```bash
npm install
npm test        # unit tests plus end-to-end tests against a local fixture site
```

## License

MIT. See [LICENSE](LICENSE).
