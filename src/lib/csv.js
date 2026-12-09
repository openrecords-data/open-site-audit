// Flatten page rows into CSV: one column per check status, fixes joined.
import { CHECKS } from './checks.js';

const SCALAR = ['url', 'finalUrl', 'status', 'error', 'statusCode', 'score', 'grade', 'seoScore', 'aiReadinessScore', 'failedChecks', 'warningChecks', 'passedChecks', 'title', 'titleLength', 'metaDescription', 'metaDescriptionLength', 'h1', 'h1Count', 'canonical', 'indexable', 'robotsDirectives', 'lang', 'wordCount', 'readableWithoutJs', 'imagesTotal', 'imagesMissingAlt', 'internalLinks', 'externalLinks', 'linksChecked', 'brokenLinksCount', 'responseTimeMs', 'htmlKb', 'hreflangCount', 'openGraphComplete', 'twitterCard', 'inSitemap', 'botProtection', 'auditedAt'];

const esc = (v) => {
    if (v == null) return '';
    const s = Array.isArray(v) ? v.join(' | ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows) {
    const head = [...SCALAR, 'structuredDataTypes', 'aiSearchCrawlersBlocked', 'aiTrainingCrawlersBlocked', 'brokenLinks', 'fixes', ...CHECKS.map((c) => `check:${c.id}`)];
    const lines = [head.join(',')];
    for (const r of rows) {
        const byId = Object.fromEntries((r.checks ?? []).map((c) => [c.id, c.status]));
        lines.push([
            ...SCALAR.map((k) => esc(r[k])),
            esc(r.structuredDataTypes),
            esc(r.aiSearchCrawlersBlocked),
            esc(r.aiTrainingCrawlersBlocked),
            esc((r.brokenLinks ?? []).map((b) => `${b.url} (${b.status ?? b.error})`)),
            esc(r.fixes),
            ...CHECKS.map((c) => esc(byId[c.id])),
        ].join(','));
    }
    return lines.join('\n') + '\n';
}
