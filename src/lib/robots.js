// robots.txt parsing and matching, following RFC 9309 (the standard Google and most crawlers use).

/** Crawlers we report on. "search" bots fetch pages to answer or cite live; "training" bots collect data for model training. */
export const AI_CRAWLERS = [
    { token: 'OAI-SearchBot', owner: 'OpenAI', purpose: 'search', note: 'ChatGPT search results and citations' },
    { token: 'ChatGPT-User', owner: 'OpenAI', purpose: 'search', note: 'pages ChatGPT opens when a user asks' },
    { token: 'GPTBot', owner: 'OpenAI', purpose: 'training', note: 'training data for OpenAI models' },
    { token: 'Claude-SearchBot', owner: 'Anthropic', purpose: 'search', note: 'Claude search results' },
    { token: 'Claude-User', owner: 'Anthropic', purpose: 'search', note: 'pages Claude opens when a user asks' },
    { token: 'ClaudeBot', owner: 'Anthropic', purpose: 'training', note: 'training data for Claude models' },
    { token: 'PerplexityBot', owner: 'Perplexity', purpose: 'search', note: 'Perplexity answers and citations' },
    { token: 'Perplexity-User', owner: 'Perplexity', purpose: 'search', note: 'pages Perplexity opens when a user asks' },
    { token: 'Google-Extended', owner: 'Google', purpose: 'training', note: 'Gemini training and grounding (does not affect Google Search or AI Overviews)' },
    { token: 'Applebot-Extended', owner: 'Apple', purpose: 'training', note: 'Apple Intelligence training' },
    { token: 'Meta-ExternalAgent', owner: 'Meta', purpose: 'training', note: 'Meta AI training' },
    { token: 'CCBot', owner: 'Common Crawl', purpose: 'training', note: 'open dataset used by many AI models' },
    { token: 'Googlebot', owner: 'Google', purpose: 'search', note: 'Google Search and AI Overviews' },
    { token: 'Bingbot', owner: 'Microsoft', purpose: 'search', note: 'Bing, Copilot and DuckDuckGo results' },
];

/**
 * Parse robots.txt text into groups.
 * Returns { groups: [{ agents: [lowercase tokens], rules: [{ allow, path }], crawlDelay }], sitemaps: [], errors: [] }
 */
export function parseRobots(text) {
    const groups = [];
    const sitemaps = [];
    const errors = [];
    let current = null;
    let lastWasAgent = false;
    const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
    lines.forEach((rawLine, i) => {
        const line = rawLine.replace(/#.*$/, '').trim();
        if (!line) return;
        const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
        if (!m) {
            errors.push(`Line ${i + 1} is not a "field: value" line: "${rawLine.trim().slice(0, 80)}"`);
            return;
        }
        const key = m[1].toLowerCase();
        const value = m[2].trim();
        if (key === 'user-agent') {
            if (!current || !lastWasAgent) {
                current = { agents: [], rules: [], crawlDelay: null };
                groups.push(current);
            }
            current.agents.push(value.toLowerCase());
            lastWasAgent = true;
            return;
        }
        lastWasAgent = false;
        if (key === 'sitemap') {
            if (value) sitemaps.push(value);
            return;
        }
        if (key === 'allow' || key === 'disallow') {
            if (!current) {
                errors.push(`Line ${i + 1}: an ${key} rule comes before any User-agent line, so crawlers ignore it.`);
                return;
            }
            current.rules.push({ allow: key === 'allow', path: value });
            return;
        }
        if (key === 'crawl-delay') {
            const n = Number(value);
            if (current && Number.isFinite(n) && n >= 0) current.crawlDelay = n;
            return;
        }
        // Other fields (host, clean-param, content-signal, ...) are allowed and ignored.
    });
    return { groups, sitemaps, errors };
}

/** Find the rules that apply to a crawler token: groups naming it exactly, else the "*" group. */
export function rulesFor(parsed, token) {
    const t = String(token).toLowerCase();
    const named = parsed.groups.filter((g) => g.agents.includes(t));
    const chosen = named.length ? named : parsed.groups.filter((g) => g.agents.includes('*'));
    return {
        matched: named.length ? token : chosen.length ? '*' : null,
        rules: chosen.flatMap((g) => g.rules),
        crawlDelay: chosen.map((g) => g.crawlDelay).find((d) => d != null) ?? null,
    };
}

function patternToRegex(path) {
    let p = path;
    const anchored = p.endsWith('$');
    if (anchored) p = p.slice(0, -1);
    const body = p
        .split('*')
        .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*');
    return new RegExp(`^${body}${anchored ? '$' : ''}`);
}

function normalizePathForMatch(p) {
    // Decode safe percent-escapes so "/a%2Db" and "/a-b" match the same rule.
    try {
        return p.replace(/%(?!2[fF])[0-9A-Fa-f]{2}/g, (m) => {
            const c = decodeURIComponent(m);
            return /[A-Za-z0-9\-._~]/.test(c) ? c : m.toUpperCase();
        });
    } catch {
        return p;
    }
}

/** Is a URL path (with query) allowed by these rules? Longest match wins; on a tie, allow wins. */
export function isAllowedByRules(rules, pathWithQuery) {
    const path = normalizePathForMatch(pathWithQuery || '/');
    if (path === '/robots.txt') return true;
    let best = null;
    for (const r of rules) {
        if (!r.path) continue; // "Disallow:" with no path allows everything
        const re = patternToRegex(normalizePathForMatch(r.path));
        if (!re.test(path)) continue;
        const len = r.path.length;
        if (!best || len > best.len || (len === best.len && r.allow && !best.allow)) best = { len, allow: r.allow };
    }
    return best ? best.allow : true;
}

/**
 * A robots policy built from a fetch result.
 * state: 'ok' (parsed), 'missing' (4xx: everything allowed), 'unreachable' (5xx or network error: everything disallowed, per RFC 9309).
 */
export class RobotsPolicy {
    constructor({ state, text = '', url = null, httpStatus = null, error = null }) {
        this.state = state;
        this.url = url;
        this.httpStatus = httpStatus;
        this.error = error;
        this.parsed = parseRobots(state === 'ok' ? text : '');
    }

    isAllowed(token, url) {
        if (this.state === 'missing') return true;
        if (this.state === 'unreachable') return false;
        let p = '/';
        try {
            const u = new URL(url);
            p = u.pathname + u.search;
        } catch {
            /* keep "/" */
        }
        return isAllowedByRules(rulesFor(this.parsed, token).rules, p);
    }

    crawlDelay(token) {
        if (this.state !== 'ok') return null;
        return rulesFor(this.parsed, token).crawlDelay;
    }

    get sitemaps() {
        return this.parsed.sitemaps;
    }

    /** Site-wide verdict for one crawler: allowed, partly-blocked or blocked (judged on the home page and its rules). */
    siteVerdict(token, origin) {
        if (this.state === 'missing') return { verdict: 'allowed', matchedGroup: null };
        if (this.state === 'unreachable') return { verdict: 'blocked', matchedGroup: null };
        const { matched, rules } = rulesFor(this.parsed, token);
        const home = this.isAllowed(token, `${origin}/`);
        if (!home) return { verdict: 'blocked', matchedGroup: matched };
        // Only rules written for this crawler by name count as "partly blocked". Generic "*" rules such as
        // "Disallow: /admin/" apply to every crawler and are normal housekeeping.
        const hasDisallow = matched !== '*' && rules.some((r) => !r.allow && r.path);
        return { verdict: hasDisallow ? 'partly-blocked' : 'allowed', matchedGroup: matched };
    }
}
