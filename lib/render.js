'use strict';

const { clampPercent } = require('./usage');

const CIRCLE_EMPTY = '$(circle-outline)';
const CIRCLE_FULL = '$(circle-filled)';

function usageCircle(percent) {
    const safe = clampPercent(percent);
    if (safe === null || safe < 50) {
        return CIRCLE_EMPTY;
    }
    return CIRCLE_FULL;
}

function poolText(percent, unlimited = false) {
    if (unlimited) {
        return `${CIRCLE_EMPTY} \u221e`;
    }
    if (percent === null) {
        return `${CIRCLE_EMPTY} \u2014`;
    }
    return `${usageCircle(percent)} ${Math.round(percent)}%`;
}

function dollarsAmount(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return (value / 100).toFixed(2);
    }
    if (typeof value === 'string' && value.trim()) {
        return value.trim().replace(/^\$/, '');
    }
    return null;
}

function onDemandText(usage) {
    const used = dollarsAmount(usage?.onDemand?.used);
    if (used === null) {
        return null;
    }
    const limit = dollarsAmount(usage?.onDemand?.limit);
    return limit ? `$ ${used}/${limit}` : `$ ${used}`;
}

function onDemandPercent(usage) {
    const used = dollarsAmount(usage?.onDemand?.used);
    const limit = dollarsAmount(usage?.onDemand?.limit);
    if (used === null || limit === null) {
        return null;
    }
    const numericLimit = Number(limit);
    if (!numericLimit) {
        return null;
    }
    return clampPercent((Number(used) / numericLimit) * 100);
}

function otherPercent(usage) {
    if (usage.apiPercent !== null && usage.apiPercent !== undefined) {
        return usage.apiPercent;
    }
    if (usage.autoPercent === null || usage.autoPercent === undefined) {
        return usage.percent ?? null;
    }
    return null;
}

function hslToHex(h, s, l) {
    const sat = s / 100;
    const lit = l / 100;
    const a = sat * Math.min(lit, 1 - lit);
    const f = (n) => {
        const k = (n + h / 30) % 12;
        const color = lit - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(255 * color)
            .toString(16)
            .padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

function colorForPercent(percent) {
    const safe = clampPercent(percent);
    if (safe === null) {
        return undefined;
    }

    const t = safe / 100;
    let h;
    let s;
    let l;

    if (t <= 0.5) {
        const u = t / 0.5;
        h = 120 + (50 - 120) * u;
        s = 70 + (80 - 70) * u;
        l = 45 + (50 - 45) * u;
    } else {
        const u = (t - 0.5) / 0.5;
        h = 50 + (0 - 50) * u;
        s = 80 + (75 - 80) * u;
        l = 50 + (55 - 50) * u;
    }

    return hslToHex(h, s, l);
}

function statusSegments(usage) {
    const cursorPercent = usage.unlimited ? null : (usage.autoPercent ?? null);
    const other = otherPercent(usage);
    const otherPct = usage.unlimited ? null : other;
    const demand = onDemandText(usage);

    const segments = [
        {
            text: poolText(usage.autoPercent ?? null, usage.unlimited),
            color: colorForPercent(cursorPercent),
        },
        {
            text: `| ${poolText(other, usage.unlimited)}`,
            color: colorForPercent(otherPct),
        },
    ];

    if (demand) {
        segments.push({
            text: `| ${demand}`,
            color: colorForPercent(onDemandPercent(usage)),
        });
    }

    return segments;
}

function statusText(usage) {
    return statusSegments(usage)
        .map((segment) => segment.text)
        .join(' ');
}

function loadingSegments() {
    return [
        { text: `${CIRCLE_EMPTY} \u2026`, color: undefined },
        { text: `| ${CIRCLE_EMPTY} \u2026`, color: undefined },
    ];
}

function errorSegments() {
    return [
        { text: `${CIRCLE_EMPTY} \u2014`, color: undefined },
        { text: `| ${CIRCLE_EMPTY} \u2014`, color: undefined },
    ];
}

function clickShouldPrompt(lastUsage) {
    return !lastUsage || lastUsage.source !== 'cursor.com/api/usage-summary';
}

function daysUntil(isoDate, now = Date.now()) {
    if (!isoDate) {
        return null;
    }

    const target = Date.parse(isoDate);
    if (Number.isNaN(target)) {
        return null;
    }

    return Math.max(0, Math.ceil((target - now) / 86_400_000));
}

module.exports = {
    CIRCLE_EMPTY,
    CIRCLE_FULL,
    clickShouldPrompt,
    colorForPercent,
    daysUntil,
    errorSegments,
    loadingSegments,
    onDemandPercent,
    onDemandText,
    otherPercent,
    poolText,
    statusSegments,
    statusText,
    usageCircle,
};
