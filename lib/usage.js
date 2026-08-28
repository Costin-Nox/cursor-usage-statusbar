'use strict';

const { httpGetJson, requestHeaders } = require('./http');

const SUMMARY_URL = 'https://cursor.com/api/usage-summary';
const LEGACY_URL = 'https://api2.cursor.sh/auth/usage';
const DASHBOARD_URL = 'https://cursor.com/dashboard/spending';

const PERCENT_FIELDS = {
    total: 'totalPercentUsed',
    api: 'apiPercentUsed',
    auto: 'autoPercentUsed',
};

function finiteOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function clampPercent(value) {
    const numeric = finiteOrNull(value);
    if (numeric === null) {
        return null;
    }
    return Math.min(100, Math.max(0, numeric));
}

function pickPercent(plan, metric) {
    const direct = finiteOrNull(plan?.[PERCENT_FIELDS[metric] || PERCENT_FIELDS.total]);
    if (direct !== null) {
        return direct;
    }

    const used = finiteOrNull(plan?.used);
    const limit = finiteOrNull(plan?.limit);
    if (used !== null && limit !== null && limit > 0) {
        return (used / limit) * 100;
    }

    return null;
}

function centsToDollars(cents) {
    const numeric = finiteOrNull(cents);
    return numeric === null ? null : `$${(numeric / 100).toFixed(2)}`;
}

function normalizeSummary(json, metric) {
    if (!json || typeof json !== 'object') {
        throw new Error('Usage response was not valid JSON.');
    }

    const plan = json.individualUsage?.plan;
    const onDemand = json.individualUsage?.onDemand;
    const unlimited = json.isUnlimited === true;
    const percent = unlimited ? null : clampPercent(pickPercent(plan, metric));

    if (!unlimited && percent === null) {
        throw new Error('Usage response did not include a usage percentage.');
    }

    return {
        source: 'cursor.com/api/usage-summary',
        unlimited,
        percent,
        metric,
        membership: typeof json.membershipType === 'string' ? json.membershipType : null,
        used: finiteOrNull(plan?.used),
        limit: finiteOrNull(plan?.limit),
        autoPercent: clampPercent(plan?.autoPercentUsed),
        apiPercent: clampPercent(plan?.apiPercentUsed),
        onDemand: onDemand?.enabled
            ? {
                  used: centsToDollars(onDemand.used),
                  limit: centsToDollars(onDemand.limit),
              }
            : null,
        cycleEnd: typeof json.billingCycleEnd === 'string' ? json.billingCycleEnd : null,
        message:
            typeof json.autoModelSelectedDisplayMessage === 'string'
                ? json.autoModelSelectedDisplayMessage
                : null,
    };
}

function normalizeLegacy(json) {
    const bucket = json?.['gpt-4'];
    const used = finiteOrNull(bucket?.numRequests);
    const limit = finiteOrNull(bucket?.maxRequestUsage);

    if (used === null) {
        throw new Error('Legacy usage response did not include request counts.');
    }

    return {
        source: 'api2.cursor.sh/auth/usage',
        unlimited: limit === null,
        percent: limit !== null && limit > 0 ? clampPercent((used / limit) * 100) : null,
        metric: 'requests',
        membership: null,
        used,
        limit,
        autoPercent: null,
        apiPercent: null,
        onDemand: null,
        cycleEnd: typeof json?.startOfMonth === 'string' ? json.startOfMonth : null,
        message: null,
    };
}

function isUsableLegacy(usage) {
    return Boolean(usage && !usage.unlimited && usage.limit !== null && usage.limit > 0);
}

async function fetchUsage(tokenOrTokens, metric) {
    const tokens = (Array.isArray(tokenOrTokens) ? tokenOrTokens : [tokenOrTokens]).filter(Boolean);

    for (const token of tokens) {
        const summary = await httpGetJson(SUMMARY_URL, requestHeaders(token));

        if (summary.status === 200) {
            return normalizeSummary(summary.json, metric);
        }

        if (summary.status !== 401 && summary.status !== 403) {
            throw new Error(`Cursor returned HTTP ${summary.status} for the usage endpoint.`);
        }
    }

    for (const token of tokens) {
        const legacy = await httpGetJson(LEGACY_URL, requestHeaders(token));

        if (legacy.status === 200) {
            const usage = normalizeLegacy(legacy.json);
            if (isUsableLegacy(usage)) {
                return usage;
            }
        }
    }

    throw new Error(
        'Cursor rejected the local token (401). Click the status bar item and paste WorkosCursorSessionToken from cursor.com (DevTools → Application → Cookies).'
    );
}

function hottestPercent(usage) {
    if (usage?.unlimited) {
        return null;
    }

    const values = [usage?.autoPercent, usage?.apiPercent, usage?.percent].filter(
        (value) => typeof value === 'number' && Number.isFinite(value)
    );

    return values.length ? Math.max(...values) : null;
}

module.exports = {
    DASHBOARD_URL,
    clampPercent,
    fetchUsage,
    hottestPercent,
    isUsableLegacy,
    normalizeLegacy,
    normalizeSummary,
    pickPercent,
};
