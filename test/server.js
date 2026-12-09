// A small local website for the tests: good pages, a JavaScript-only page, broken links, redirects, robots rules.
import http from 'node:http';

const WORDS = Array.from({ length: 320 }, (_, i) => `word${i}`).join(' ');

export function startSite() {
    let base = '';
    const hits = [];
    const pages = {
        '/robots.txt': () => ({ type: 'text/plain', body: `User-agent: GPTBot\nDisallow: /\n\nUser-agent: PerplexityBot\nDisallow: /private/\n\nUser-agent: *\nDisallow: /secret\nCrawl-delay: 0\n\nSitemap: ${base}/sitemap.xml\n` }),
        '/sitemap.xml': () => ({ type: 'application/xml', body: `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${base}/</loc></url><url><loc>${base}/good</loc></url><url><loc>${base}/spa</loc></url></urlset>` }),
        '/llms.txt': () => ({ type: 'text/html', body: '<!doctype html><html><body><div id="root"></div></body></html>' }),
        '/': () => ({
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title><meta name="viewport" content="width=device-width"></head><body>
<h1>Home</h1><h3>Skipped level</h3><p>Welcome ${WORDS.slice(0, 200)}</p>
<a href="/good">Good</a> <a href="/spa">SPA</a> <a href="/broken">Broken</a> <a href="/secret/page">Secret</a> <a href="/redirect">Redirect</a>
<a href="/noindex">Noindex</a> <a href="/private/x">Private</a> <a href="/file.pdf">PDF</a> <a href="/good?sort=asc">Sorted</a>
<a href="http://localhost:1/unreachable">Local</a> <a href="mailto:a@b.c">Mail</a>
<img src="/a.png"><img src="/b.png" alt="b"></body></html>`,
        }),
        '/good': () => ({
            body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>A good page about testing site audits well</title>
<meta name="description" content="This page has everything a search engine and an AI crawler want: a title, a description, headings, schema and text.">
<link rel="canonical" href="${base}/good"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:title" content="Good"><meta property="og:description" content="Good page"><meta property="og:image" content="${base}/og.png">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Good","dateModified":"2026-12-01"}</script>
</head><body><h1>Good page</h1><h2>Section</h2><p>${WORDS}</p><a href="/">Home</a><img src="/c.png" alt="c"></body></html>`,
        }),
        '/spa': () => ({ body: '<!doctype html><html><head><title>App</title><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>' }),
        '/noindex': () => ({ body: `<!doctype html><html lang="en"><head><title>Hidden page for the test suite</title><meta name="robots" content="noindex, nosnippet"><script type="application/ld+json">{ broken json </script></head><body><h1>Hidden</h1><p>${WORDS}</p><a href="/">Home</a></body></html>` }),
        '/secret/page': () => ({ body: '<html><head><title>Secret</title></head><body>should never be fetched</body></html>' }),
        '/private/x': () => ({ body: `<!doctype html><html lang="en"><head><title>Private but allowed for us</title></head><body><h1>P</h1><p>${WORDS}</p></body></html>` }),
        '/file.pdf': () => ({ type: 'application/pdf', body: '%PDF-1.4' }),
    };
    const server = http.createServer((req, res) => {
        const path = req.url;
        hits.push({ path, method: req.method, ua: req.headers['user-agent'] });
        if (path === '/redirect') {
            res.writeHead(301, { Location: '/redirect2' });
            return res.end();
        }
        if (path === '/redirect2') {
            res.writeHead(302, { Location: '/good' });
            return res.end();
        }
        if (path === '/wall') {
            res.writeHead(403, { 'Content-Type': 'text/html', 'cf-mitigated': 'challenge' });
            return res.end('<title>Just a moment...</title>');
        }
        const key = path.split('?')[0] === '/good' ? '/good' : path;
        const page = pages[key];
        if (!page) {
            res.writeHead(404, { 'Content-Type': 'text/html' });
            return res.end('<h1>Not found</h1>');
        }
        const { type = 'text/html; charset=utf-8', body } = page();
        if (req.method === 'HEAD') {
            res.writeHead(200, { 'Content-Type': type });
            return res.end();
        }
        res.writeHead(200, { 'Content-Type': type });
        res.end(body);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            base = `http://127.0.0.1:${server.address().port}`;
            resolve({ base, hits, close: () => new Promise((r) => server.close(r)) });
        });
    });
}
