'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    clampPercent,
    daysUntil,
    hottestPercent,
    normalizeLegacy,
    normalizeSummary,
    otherPercent,
    pickPercent,
    poolText,
    sanitize,
    stateDbCandidates,
    statusText,
    unquote,
    usageCircle,
} = require('../extension.js').__test;

const EMPTY = '\u25CB';
const QUARTER = '\u25D4';
const HALF = '\u25D1';
const THREE = '\u25D5';
const FULL = '\u25CF';

// Shape taken from the observed dashboard response.
const summaryPayload = {
    billingCycleStart: '2026-04-02T14:11:55.000Z',
    billingCycleEnd: '2026-05-02T14:11:55.000Z',
    membershipType: 'enterprise',
    limitType: 'team',
    isUnlimited: false,
    autoModelSelectedDisplayMessage: "You've used 100% of your included total usage",
    individualUsage: {
        plan: {
            enabled: true,
            used: 2000,
            limit: 2000,
            breakdown: { included: 2000, bonus: 6121, total: 8121 },
            autoPercentUsed: 0,
            apiPercentUsed: 100,
            totalPercentUsed: 100,
        },
        onDemand: { enabled: true, used: 2309, limit: null, remaining: null },
    },
};

test('usageCircle fills in fifths', () => {
    assert.equal(usageCircle(null), EMPTY);
    assert.equal(usageCircle(0), EMPTY);
    assert.equal(usageCircle(12), EMPTY);
    assert.equal(usageCircle(12.5), QUARTER);
    assert.equal(usageCircle(30), QUARTER);
    assert.equal(usageCircle(50), HALF);
    assert.equal(usageCircle(75), THREE);
    assert.equal(usageCircle(87.5), FULL);
    assert.equal(usageCircle(100), FULL);
    assert.equal(usageCircle(150), FULL);
});

test('poolText shows a circle and a rounded percent', () => {
    assert.equal(poolText(0), `${EMPTY} 0%`);
    assert.equal(poolText(43), `${HALF} 43%`);
    assert.equal(poolText(100), `${FULL} 100%`);
    assert.equal(poolText(null), `${EMPTY} \u2014`);
    assert.equal(poolText(12, true), `${EMPTY} \u221e`);
});

test('clampPercent bounds values and rejects non-numbers', () => {
    assert.equal(clampPercent(-5), 0);
    assert.equal(clampPercent(150), 100);
    assert.equal(clampPercent(42.5), 42.5);
    assert.equal(clampPercent('43'), null);
    assert.equal(clampPercent(NaN), null);
    assert.equal(clampPercent(undefined), null);
});

test('pickPercent honours the selected metric', () => {
    const plan = summaryPayload.individualUsage.plan;
    assert.equal(pickPercent(plan, 'total'), 100);
    assert.equal(pickPercent(plan, 'api'), 100);
    assert.equal(pickPercent(plan, 'auto'), 0);
    assert.equal(pickPercent(plan, 'nonsense'), 100);
});

test('pickPercent derives a percentage when the fields are absent', () => {
    assert.equal(pickPercent({ used: 860, limit: 2000 }, 'total'), 43);
    assert.equal(pickPercent({ used: 5, limit: 0 }, 'total'), null);
    assert.equal(pickPercent({}, 'total'), null);
    assert.equal(pickPercent(undefined, 'total'), null);
});

test('normalizeSummary maps the dashboard payload', () => {
    const usage = normalizeSummary(summaryPayload, 'total');

    assert.equal(usage.percent, 100);
    assert.equal(usage.unlimited, false);
    assert.equal(usage.membership, 'enterprise');
    assert.equal(usage.used, 2000);
    assert.equal(usage.limit, 2000);
    assert.equal(usage.autoPercent, 0);
    assert.equal(usage.apiPercent, 100);
    assert.deepEqual(usage.onDemand, { used: '$23.09', limit: null });
    assert.equal(usage.cycleEnd, '2026-05-02T14:11:55.000Z');
    assert.equal(usage.source, 'cursor.com/api/usage-summary');
});

test('normalizeSummary formats an on-demand limit when one is set', () => {
    const payload = structuredClone(summaryPayload);
    payload.individualUsage.onDemand.limit = 5000;

    assert.deepEqual(normalizeSummary(payload, 'total').onDemand, {
        used: '$23.09',
        limit: '$50.00',
    });
});

test('normalizeSummary omits on-demand when it is disabled', () => {
    const payload = structuredClone(summaryPayload);
    payload.individualUsage.onDemand.enabled = false;

    assert.equal(normalizeSummary(payload, 'total').onDemand, null);
});

test('normalizeSummary treats unlimited plans as having no percentage', () => {
    const payload = structuredClone(summaryPayload);
    payload.isUnlimited = true;
    delete payload.individualUsage.plan.totalPercentUsed;
    delete payload.individualUsage.plan.used;
    delete payload.individualUsage.plan.limit;

    const usage = normalizeSummary(payload, 'total');
    assert.equal(usage.unlimited, true);
    assert.equal(usage.percent, null);
});

test('normalizeSummary throws when no percentage can be derived', () => {
    assert.throws(() => normalizeSummary({ individualUsage: { plan: {} } }, 'total'), /percentage/);
    assert.throws(() => normalizeSummary(null, 'total'), /valid JSON/);
});

test('normalizeLegacy maps the request-based fallback', () => {
    const usage = normalizeLegacy({
        'gpt-4': { numRequests: 125, maxRequestUsage: 500 },
        startOfMonth: '2026-04-02T14:11:55.000Z',
    });

    assert.equal(usage.percent, 25);
    assert.equal(usage.metric, 'requests');
    assert.equal(usage.source, 'api2.cursor.sh/auth/usage');
});

test('normalizeLegacy reports unlimited when no cap is present', () => {
    const usage = normalizeLegacy({ 'gpt-4': { numRequests: 12, maxRequestUsage: null } });

    assert.equal(usage.unlimited, true);
    assert.equal(usage.percent, null);
});

test('normalizeLegacy throws without request counts', () => {
    assert.throws(() => normalizeLegacy({}), /request counts/);
});

test('statusText shows Cursor and other-model circles', () => {
    const usage = normalizeSummary(summaryPayload, 'total');

    assert.equal(statusText(usage), `C ${EMPTY} 0%  O ${FULL} 100%`);
});

test('statusText falls back to the combined percent for the other-model circle', () => {
    const usage = {
        unlimited: false,
        autoPercent: null,
        apiPercent: null,
        percent: 43,
    };

    assert.equal(otherPercent(usage), 43);
    assert.equal(statusText(usage), `C ${EMPTY} \u2014  O ${HALF} 43%`);
});

test('statusText shows infinity markers for unlimited plans', () => {
    const usage = { unlimited: true, percent: null, autoPercent: null, apiPercent: null };
    assert.equal(statusText(usage), `C ${EMPTY} \u221e  O ${EMPTY} \u221e`);
});

test('hottestPercent is the worse of the two pools', () => {
    assert.equal(hottestPercent({ autoPercent: 12, apiPercent: 88, percent: 50 }), 88);
    assert.equal(hottestPercent({ unlimited: true, autoPercent: 100, apiPercent: 100 }), null);
    assert.equal(hottestPercent({}), null);
});

test('daysUntil counts whole days remaining', () => {
    const now = Date.parse('2026-04-02T14:11:55.000Z');

    assert.equal(daysUntil('2026-05-02T14:11:55.000Z', now), 30);
    assert.equal(daysUntil('2026-04-03T00:00:00.000Z', now), 1);
    assert.equal(daysUntil('2026-01-01T00:00:00.000Z', now), 0);
    assert.equal(daysUntil(null, now), null);
    assert.equal(daysUntil('not a date', now), null);
});

test('sanitize removes the token, jwt-shaped strings and home paths', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abcDEF123';

    assert.equal(sanitize(`failed with ${token}`, token), 'failed with <token>');
    assert.equal(
        sanitize('unexpected eyJpAAAAAAAA.eyJzdWIi.sigsig here', null),
        'unexpected <token> here'
    );
    assert.equal(
        sanitize('cannot open /Users/alice/Library/Application Support/Cursor', null),
        'cannot open ~/Library/Application Support/Cursor'
    );
    assert.equal(sanitize('denied /home/sail/.config/Cursor', null), 'denied ~/.config/Cursor');
    assert.equal(sanitize('denied C:\\Users\\alice\\AppData', null), 'denied ~\\AppData');
    assert.equal(sanitize(undefined, null), 'Unknown error');
});

test('unquote handles bare, quoted and escaped values', () => {
    assert.equal(unquote('eyJhbGci.payload.sig'), 'eyJhbGci.payload.sig');
    assert.equal(unquote('"quoted-token"'), 'quoted-token');
    assert.equal(unquote('  padded  '), 'padded');
    assert.equal(unquote('"with\\"escape"'), 'with"escape');
    assert.equal(unquote(null), '');
});

test('stateDbCandidates points at state.vscdb for this platform', () => {
    const candidates = stateDbCandidates();

    assert.ok(candidates.length > 0);
    for (const candidate of candidates) {
        assert.match(candidate, /state\.vscdb$/);
    }
});
