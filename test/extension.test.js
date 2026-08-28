'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    clampPercent,
    daysUntil,
    hottestPercent,
    normalizeLegacy,
    normalizeSummary,
    onDemandText,
    otherPercent,
    pickPercent,
    poolText,
    sanitize,
    stateDbCandidates,
    statusText,
    clickShouldPrompt,
    colorForPercent,
    isUsableLegacy,
    sessionCookieValue,
    statusSegments,
    unquote,
    usageCircle,
} = require('../extension.js').__test;

const clone = (value) => JSON.parse(JSON.stringify(value));
const EMPTY = '$(circle-outline)';
const FULL = '$(circle-filled)';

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

test('usageCircle uses matching outline and filled icons', () => {
    assert.equal(usageCircle(null), EMPTY);
    assert.equal(usageCircle(0), EMPTY);
    assert.equal(usageCircle(13), EMPTY);
    assert.equal(usageCircle(49), EMPTY);
    assert.equal(usageCircle(50), FULL);
    assert.equal(usageCircle(90), FULL);
    assert.equal(usageCircle(100), FULL);
});

test('poolText shows a circle and a rounded percent', () => {
    assert.equal(poolText(0), `${EMPTY} 0%`);
    assert.equal(poolText(43), `${EMPTY} 43%`);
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
    const payload = clone(summaryPayload);
    payload.individualUsage.onDemand.limit = 5000;

    assert.deepEqual(normalizeSummary(payload, 'total').onDemand, {
        used: '$23.09',
        limit: '$50.00',
    });
});

test('normalizeSummary omits on-demand when it is disabled', () => {
    const payload = clone(summaryPayload);
    payload.individualUsage.onDemand.enabled = false;

    assert.equal(normalizeSummary(payload, 'total').onDemand, null);
});

test('normalizeSummary treats unlimited plans as having no percentage', () => {
    const payload = clone(summaryPayload);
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
    assert.equal(isUsableLegacy(usage), false);
});

test('isUsableLegacy accepts a real request cap and rejects 0-of-no-limit', () => {
    assert.equal(
        isUsableLegacy(normalizeLegacy({ 'gpt-4': { numRequests: 125, maxRequestUsage: 500 } })),
        true
    );
    assert.equal(
        isUsableLegacy(normalizeLegacy({ 'gpt-4': { numRequests: 0, maxRequestUsage: null } })),
        false
    );
});

test('clickShouldPrompt when usage came from the legacy fallback', () => {
    assert.equal(clickShouldPrompt(null), true);
    assert.equal(clickShouldPrompt({ source: 'api2.cursor.sh/auth/usage' }), true);
    assert.equal(clickShouldPrompt({ source: 'cursor.com/api/usage-summary' }), false);
});

test('sessionCookieValue encodes a user::jwt session token', () => {
    const raw = 'user_01ABC::eyJhbGciOiJIUzI1NiJ9.payload.sig';
    assert.equal(sessionCookieValue(raw), encodeURIComponent(raw));
    assert.equal(sessionCookieValue(encodeURIComponent(raw)), encodeURIComponent(raw));
});

test('normalizeLegacy throws without request counts', () => {
    assert.throws(() => normalizeLegacy({}), /request counts/);
});

test('statusText shows pools without C/O labels and appends on-demand spend', () => {
    const usage = normalizeSummary(summaryPayload, 'total');

    assert.equal(statusText(usage), `${EMPTY} 0% | ${FULL} 100% | $ 23.09`);
});

test('statusText formats on-demand usage over limit', () => {
    const usage = normalizeSummary(
        {
            ...summaryPayload,
            individualUsage: {
                ...summaryPayload.individualUsage,
                onDemand: { enabled: true, used: 124, limit: 5000, remaining: null },
            },
        },
        'total'
    );

    assert.equal(onDemandText(usage), '$ 1.24/50.00');
    assert.match(statusText(usage), / \| \$ 1\.24\/50\.00$/);
});

test('colorForPercent runs green to red and is undefined when unknown', () => {
    const hex = (value) => {
        const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value);
        assert.ok(match, value);
        return {
            r: Number.parseInt(match[1], 16),
            g: Number.parseInt(match[2], 16),
            b: Number.parseInt(match[3], 16),
        };
    };

    const low = hex(colorForPercent(0));
    const mid = hex(colorForPercent(50));
    const high = hex(colorForPercent(100));

    assert.ok(low.g > low.r, '0% should be greener than red');
    assert.ok(mid.g > mid.b, '50% should be yellowish');
    assert.ok(high.r > high.g, '100% should be redder than green');
    assert.equal(colorForPercent(null), undefined);
});

test('statusSegments colors each pool independently and prefixes separators', () => {
    const usage = normalizeSummary(
        {
            ...summaryPayload,
            individualUsage: {
                ...summaryPayload.individualUsage,
                plan: {
                    ...summaryPayload.individualUsage.plan,
                    autoPercentUsed: 13,
                    apiPercentUsed: 90,
                    totalPercentUsed: 90,
                },
                onDemand: { enabled: true, used: 124, limit: 5000, remaining: null },
            },
        },
        'total'
    );

    const segments = statusSegments(usage);
    assert.equal(segments.length, 3);
    assert.equal(segments[0].text, `${EMPTY} 13%`);
    assert.equal(segments[1].text, `| ${FULL} 90%`);
    assert.equal(segments[2].text, '| $ 1.24/50.00');
    assert.notEqual(segments[0].color, segments[1].color);
});

test('statusText falls back to the combined percent for the other-model circle', () => {
    const usage = {
        unlimited: false,
        autoPercent: null,
        apiPercent: null,
        percent: 43,
    };

    assert.equal(otherPercent(usage), 43);
    assert.equal(statusText(usage), `${EMPTY} \u2014 | ${EMPTY} 43%`);
});

test('statusText shows infinity markers for unlimited plans', () => {
    const usage = { unlimited: true, percent: null, autoPercent: null, apiPercent: null };
    assert.equal(statusText(usage), `${EMPTY} \u221e | ${EMPTY} \u221e`);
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

test('extensionKind is ui so a container or remote folder still runs on the host', () => {
    const manifest = require('../package.json');

    assert.deepEqual(manifest.extensionKind, ['ui']);
});
