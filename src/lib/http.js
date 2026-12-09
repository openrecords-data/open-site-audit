// Polite HTTP: one honest User-Agent, per-host pacing, timeouts, a size cap, and a visible redirect chain.

export const DEFAULT_USER_AGENT = 'Mozilla/5.0 (compatible; OpenSiteAudit/0.1; +https://apify.com/openrecords-data)';
/** The product token we look for in robots.txt. Sites can address us with "User-agent: OpenSiteAudit". */
export const ROBOTS_TOKEN = 'OpenSiteAudit';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Spaces out requests to each host. intervalMs can be raised per host (robots.txt Crawl-delay). */
export class HostPacer {
    constructor(defaultIntervalMs = 250, { now = Date.now, wait = sleep } = {}) {
        this.defaultIntervalMs = defaultIntervalMs;
        this.next = new Map();
        this.interval = new Map();
        this.now = now;
        this.wait = wait;
    }

    setInterval(host, ms) {
        this.interval.set(host, Math.max(this.defaultIntervalMs, ms));
    }

    async acquire(host) {
        const t = this.now();
        const slot = Math.max(t, this.next.get(host) ?? 0);
        this.next.set(host, slot + (this.interval.get(host) ?? this.defaultIntervalMs));
        if (slot > t) await this.wait(slot - t);
    }

    penalize(host, ms) {
        this.next.set(host, Math.max(this.next.get(host) ?? 0, this.now() + ms));
    }
}

async function readCapped(res, maxBytes) {
    if (!res.body) return { buf: Buffer.alloc(0), truncated: false };
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    let truncated = false;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength - (size - maxBytes)));
            truncated = true;
            await reader.cancel().catch(() => {});
            break;
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return { buf: Buffer.concat(chunks), truncated };
}

/**
 * Fetch a URL, following redirects by hand so every hop is recorded.
 * Returns { ok, url, finalUrl, status, headers, body (string|null), bytes, truncated, redirects: [{url,status,location}], timeMs, error }.
 * Never throws.
 */
export async function politeFetch(url, {
    method = 'GET',
    fetchImpl = fetch,
    pacer = null,
    userAgent = DEFAULT_USER_AGENT,
    timeoutMs = 20000,
    maxBytes = 5 * 1024 * 1024,
    maxRedirects = 10,
    readBody = true,
    accept = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    retries = 1,
    asBuffer = false,
} = {}) {
    const redirects = [];
    let current = url;
    // timeMs counts only time spent on the network (all redirect hops plus the body),
    // not time spent waiting for our own politeness pacer or retry back-off.
    let networkMs = 0;
    for (let hop = 0; hop <= maxRedirects; hop++) {
        let res;
        let host;
        try {
            host = new URL(current).host;
        } catch {
            return fail(`Bad address in redirect: ${current}`);
        }
        for (let attempt = 0; ; attempt++) {
            if (pacer) await pacer.acquire(host);
            const t0 = Date.now();
            try {
                res = await fetchImpl(current, {
                    method,
                    redirect: 'manual',
                    headers: { 'User-Agent': userAgent, Accept: accept, 'Accept-Language': 'en;q=0.9,*;q=0.5' },
                    signal: AbortSignal.timeout(timeoutMs),
                });
            } catch (err) {
                networkMs += Date.now() - t0;
                if (attempt < retries && !isPermanentNetworkError(err)) {
                    await sleep(1000 * (attempt + 1));
                    continue;
                }
                return fail(describeNetworkError(err, timeoutMs));
            }
            if ((res.status === 429 || res.status === 503) && attempt < retries) {
                networkMs += Date.now() - t0;
                const wait = Math.min(retryAfterMs(res.headers.get('retry-after')) ?? 3000, 15000);
                if (pacer) pacer.penalize(host, wait);
                await res.body?.cancel().catch(() => {});
                await sleep(wait);
                continue;
            }
            networkMs += Date.now() - t0;
            break;
        }
        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location) {
            let next;
            try {
                next = new URL(location, current).href;
            } catch {
                return fail(`Redirect to an invalid address: ${location}`);
            }
            redirects.push({ url: current, status: res.status, location: next });
            await res.body?.cancel().catch(() => {});
            if (redirects.some((r) => r.url === next)) return fail('Redirect loop', res.status);
            current = next;
            continue;
        }
        let body = null;
        let bytes = Number(res.headers.get('content-length')) || 0;
        let truncated = false;
        if (readBody && method !== 'HEAD') {
            const tb = Date.now();
            try {
                const r = await readCapped(res, maxBytes);
                bytes = r.buf.length;
                truncated = r.truncated;
                body = asBuffer ? r.buf : decodeBody(r.buf, res.headers.get('content-type'));
                networkMs += Date.now() - tb;
            } catch (err) {
                return fail(`Download failed: ${describeNetworkError(err, timeoutMs)}`, res.status);
            }
        } else {
            await res.body?.cancel().catch(() => {});
        }
        return {
            ok: res.status >= 200 && res.status < 300,
            url,
            finalUrl: current,
            status: res.status,
            headers: res.headers,
            body,
            bytes,
            truncated,
            redirects,
            timeMs: networkMs,
            error: null,
        };
    }
    return fail(`More than ${maxRedirects} redirects`);

    function fail(error, status = null) {
        return { ok: false, url, finalUrl: current, status, headers: new Headers(), body: null, bytes: 0, truncated: false, redirects, timeMs: networkMs, error };
    }
}

/** Decode bytes using the charset from the Content-Type header or a <meta charset>, defaulting to UTF-8. */
export function decodeBody(buf, contentType) {
    let charset = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType || '')?.[1];
    if (!charset) {
        const head = buf.subarray(0, 4096).toString('latin1');
        charset = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
    }
    try {
        return new TextDecoder((charset || 'utf-8').toLowerCase()).decode(buf);
    } catch {
        return new TextDecoder('utf-8').decode(buf);
    }
}

function retryAfterMs(v) {
    if (!v) return null;
    const n = Number(v);
    if (Number.isFinite(n)) return n * 1000;
    const d = Date.parse(v);
    return Number.isFinite(d) ? Math.max(0, d - Date.now()) : null;
}

function isPermanentNetworkError(err) {
    const code = err?.cause?.code ?? err?.code;
    return code === 'ENOTFOUND' || code === 'ERR_TLS_CERT_ALTNAME_INVALID' || code === 'CERT_HAS_EXPIRED' || code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE';
}

export function describeNetworkError(err, timeoutMs = 20000) {
    const code = err?.cause?.code ?? err?.code;
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `No answer within ${Math.round(timeoutMs / 1000)} seconds (timeout)`;
    if (code === 'ENOTFOUND') return 'Domain not found (DNS)';
    if (code === 'ECONNREFUSED') return 'Connection refused';
    if (code === 'ECONNRESET') return 'Connection reset by the server';
    if (code === 'CERT_HAS_EXPIRED') return 'The SSL certificate has expired';
    if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'The SSL certificate does not match this domain';
    if (code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || code === 'SELF_SIGNED_CERT_IN_CHAIN') return 'The SSL certificate is self-signed';
    if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') return 'The SSL certificate chain is incomplete';
    return `Network error${code ? ` (${code})` : ''}: ${err?.cause?.message ?? err?.message ?? err}`;
}

/** Does this blocked response look like a bot wall (Cloudflare, Akamai, DataDome...) rather than a normal error page? */
export function looksLikeBotWall(res) {
    if (!res || ![401, 403, 429, 503].includes(res.status)) return false;
    const h = res.headers;
    if (h.get('cf-mitigated') === 'challenge') return true;
    const server = (h.get('server') || '').toLowerCase();
    const body = (res.body || '').slice(0, 20000).toLowerCase();
    if (/just a moment|attention required|checking your browser|cf-chl|captcha|are you a robot|access denied|datadome|perimeterx|px-captcha|incapsula|request unsuccessful/.test(body)) return true;
    return /cloudflare|akamai|datadome/.test(server) && res.status !== 503;
}
