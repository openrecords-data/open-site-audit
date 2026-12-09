// Broken-link checking with one shared cache, so each link is requested once per run.
import { politeFetch } from './http.js';

/** Statuses that mean "the server refused us", not "the link is broken". Reported as unverified. */
const UNVERIFIABLE = new Set([401, 403, 405, 406, 429, 999]);

export class LinkChecker {
    /**
     * @param {object} o
     * @param {object} o.fetchOptions options passed to politeFetch (pacer, userAgent, fetchImpl...)
     * @param {(url:string)=>Promise<boolean>} o.mayFetchInternal robots.txt check for same-site links
     * @param {number} o.maxChecks total link requests allowed in this run
     * @param {boolean} o.checkExternal
     */
    constructor({ fetchOptions = {}, mayFetchInternal = async () => true, maxChecks = 5000, checkExternal = true, concurrency = 6 } = {}) {
        this.fetchOptions = fetchOptions;
        this.mayFetchInternal = mayFetchInternal;
        this.maxChecks = maxChecks;
        this.checkExternal = checkExternal;
        this.concurrency = concurrency;
        this.cache = new Map();
        this.used = 0;
    }

    /** Record a status we already know (pages we audited), so they are not requested twice. */
    remember(url, status, error = null) {
        if (!this.cache.has(url)) this.cache.set(url, Promise.resolve({ status, error }));
    }

    async checkOne(url, internal) {
        if (this.cache.has(url)) return this.cache.get(url);
        if (this.used >= this.maxChecks) return { skipped: 'budget' };
        if (internal && !(await this.mayFetchInternal(url))) return { skipped: 'robots' };
        if (this.cache.has(url)) return this.cache.get(url);
        this.used++;
        const p = (async () => {
            const opts = { ...this.fetchOptions, timeoutMs: 15000, retries: 0 };
            let res = await politeFetch(url, { ...opts, method: 'HEAD', readBody: false });
            // Many servers answer HEAD badly; confirm with a GET before calling a link broken.
            if (res.error || res.status >= 400) {
                const get = await politeFetch(url, { ...opts, method: 'GET', maxBytes: 64 * 1024 });
                if (!get.error || res.error) res = get;
            }
            return { status: res.status, error: res.error };
        })();
        this.cache.set(url, p);
        return p;
    }

    /**
     * Check a page's links. Internal links first; stops at maxPerPage.
     * Returns { checked, broken: [{url, status, error, internal}], unverified, skipped }
     */
    async checkPage(internalLinks, externalLinks, maxPerPage = 100) {
        const jobs = [
            ...internalLinks.map((url) => ({ url, internal: true })),
            ...(this.checkExternal ? externalLinks.map((url) => ({ url, internal: false })) : []),
        ];
        const take = jobs.slice(0, maxPerPage);
        let skipped = jobs.length - take.length + (this.checkExternal ? 0 : externalLinks.length);
        const broken = [];
        let checked = 0;
        let unverified = 0;
        let i = 0;
        const lane = async () => {
            while (i < take.length) {
                const job = take[i++];
                const r = await this.checkOne(job.url, job.internal);
                if (r.skipped) {
                    skipped++;
                    continue;
                }
                checked++;
                if (r.error) {
                    if (/Domain not found|Connection refused|certificate|Redirect loop|More than/i.test(r.error)) broken.push({ url: job.url, status: null, error: r.error, internal: job.internal });
                    else unverified++;
                } else if (UNVERIFIABLE.has(r.status)) unverified++;
                else if (r.status >= 400) broken.push({ url: job.url, status: r.status, error: null, internal: job.internal });
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.concurrency, take.length) }, lane));
        return { checked, broken, unverified, skipped };
    }
}
