'use strict';

const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const TOKEN_KEY = 'cursorAuth/accessToken';
const EMAIL_KEY = 'cursorAuth/cachedEmail';
const PLAN_KEY = 'cursorAuth/stripeMembershipType';

const SUMMARY_URL = 'https://cursor.com/api/usage-summary';
const LEGACY_URL = 'https://api2.cursor.sh/auth/usage';
const DASHBOARD_URL = 'https://cursor.com/dashboard/spending';
const SECRET_KEY = 'cursorUsage.sessionToken';

const CIRCLE_EMPTY = '\u25CB';
const CIRCLE_QUARTER = '\u25D4';
const CIRCLE_HALF = '\u25D1';
const CIRCLE_THREE = '\u25D5';
const CIRCLE_FULL = '\u25CF';

const PERCENT_FIELDS = {
    total: 'totalPercentUsed',
    api: 'apiPercentUsed',
    auto: 'autoPercentUsed',
};

/* ------------------------------------------------------------------ *
 * Token lookup
 * ------------------------------------------------------------------ */

function stateDbCandidates() {
    const home = os.homedir();

    if (process.platform === 'win32') {
        const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
        return [
            path.join(appData, 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
            path.join(appData, 'Cursor - Insiders', 'User', 'globalStorage', 'state.vscdb'),
        ];
    }

    if (process.platform === 'darwin') {
        const base = path.join(home, 'Library', 'Application Support');
        return [
            path.join(base, 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
            path.join(base, 'Cursor - Insiders', 'User', 'globalStorage', 'state.vscdb'),
        ];
    }

    return [
        path.join(home, '.config', 'Cursor', 'User', 'globalStorage', 'state.vscdb'),
        path.join(home, '.config', 'cursor', 'User', 'globalStorage', 'state.vscdb'),
    ];
}

function resolveStateDb(configuredPath) {
    const candidates = configuredPath ? [configuredPath] : stateDbCandidates();
    const found = candidates.find((candidate) => {
        try {
            return fs.statSync(candidate).isFile();
        } catch {
            return false;
        }
    });

    if (!found) {
        throw new Error(
            'Could not find Cursor\'s state.vscdb. Set cursorUsage.stateDbPath to its location.'
        );
    }

    return found;
}

// ItemTable values arrive as bare strings, but tolerate a JSON-quoted form.
function unquote(value) {
    const trimmed = String(value ?? '').trim();

    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            return JSON.parse(trimmed);
        } catch {
            return trimmed.slice(1, -1);
        }
    }

    return trimmed;
}

function execSqlite(binary, args) {
    return new Promise((resolve, reject) => {
        execFile(binary, args, { timeout: 8000, maxBuffer: 1 << 20 }, (error, stdout, stderr) => {
            if (error) {
                reject(new Error(String(stderr || error.message).trim()));
                return;
            }
            resolve(String(stdout));
        });
    });
}

// Cursor is normally running while we read, so the database is live. Read-only
// comes first; immutable=1 is the fallback for when WAL locking refuses us.
async function queryViaCli(binary, dbPath, sql) {
    try {
        return await execSqlite(binary, ['-readonly', dbPath, sql]);
    } catch (first) {
        try {
            return await execSqlite(binary, ['-readonly', `file:${dbPath}?immutable=1`, sql]);
        } catch {
            throw first;
        }
    }
}

function queryViaNodeSqlite(dbPath, sql) {
    let DatabaseSync;
    try {
        ({ DatabaseSync } = require('node:sqlite'));
    } catch {
        return null;
    }

    let db;
    try {
        db = new DatabaseSync(dbPath, { readOnly: true });
        const rows = db.prepare(sql).all();
        return rows.map((row) => Object.values(row).join('\n')).join('\n');
    } finally {
        try {
            db?.close();
        } catch {
            /* already closed */
        }
    }
}

async function readAuthItem(options, key) {
    const sql = `select value from ItemTable where key = '${key.replace(/'/g, "''")}' limit 1;`;

    try {
        return unquote(await queryViaCli(options.sqlite3Path, options.dbPath, sql));
    } catch (cliError) {
        const viaNode = queryViaNodeSqlite(options.dbPath, sql);

        if (viaNode === null) {
            throw new Error(
                `Could not read the token database (${cliError.message}). ` +
                    'Install sqlite3 or set cursorUsage.sqlite3Path.'
            );
        }

        return unquote(viaNode);
    }
}

async function readAuth(options) {
    const token = await readAuthItem(options, TOKEN_KEY);

    if (!token) {
        throw new Error('No Cursor access token found locally. Sign in to Cursor, then refresh.');
    }

    const [email, plan] = await Promise.all([
        readAuthItem(options, EMAIL_KEY).catch(() => ''),
        readAuthItem(options, PLAN_KEY).catch(() => ''),
    ]);

    return { token, email, plan };
}

/* ------------------------------------------------------------------ *
 * Fetching
 * ------------------------------------------------------------------ */

function httpGetJson(url, headers, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
        const request = https.request(url, { method: 'GET', headers }, (response) => {
            let body = '';
            response.setEncoding('utf8');

            response.on('data', (chunk) => {
                body += chunk;
                if (body.length > 2_000_000) {
                    request.destroy(new Error('response too large'));
                }
            });

            response.on('end', () => {
                let json = null;
                try {
                    json = body ? JSON.parse(body) : null;
                } catch {
                    /* non-JSON body stays null */
                }
                resolve({ status: response.statusCode || 0, json });
            });
        });

        request.setTimeout(timeoutMs, () => request.destroy(new Error('request timed out')));
        request.on('error', reject);
        request.end();
    });
}

function requestHeaders(token) {
    return {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        Cookie: `WorkosCursorSessionToken=${token}`,
        'User-Agent': 'cursor-usage-statusbar',
    };
}

/* ------------------------------------------------------------------ *
 * Normalising
 * ------------------------------------------------------------------ */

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

async function fetchUsage(token, metric) {
    const headers = requestHeaders(token);
    const summary = await httpGetJson(SUMMARY_URL, headers);

    if (summary.status === 200) {
        return normalizeSummary(summary.json, metric);
    }

    if (summary.status === 401 || summary.status === 403) {
        const legacy = await httpGetJson(LEGACY_URL, headers);

        if (legacy.status === 200) {
            return normalizeLegacy(legacy.json);
        }

        throw new Error(
            'Cursor rejected the local token (401). Sign out and back in to Cursor, then refresh.'
        );
    }

    throw new Error(`Cursor returned HTTP ${summary.status} for the usage endpoint.`);
}

/* ------------------------------------------------------------------ *
 * Rendering
 * ------------------------------------------------------------------ */

function usageCircle(percent) {
    const safe = clampPercent(percent);
    if (safe === null || safe < 12.5) {
        return CIRCLE_EMPTY;
    }
    if (safe < 37.5) {
        return CIRCLE_QUARTER;
    }
    if (safe < 62.5) {
        return CIRCLE_HALF;
    }
    if (safe < 87.5) {
        return CIRCLE_THREE;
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

function otherPercent(usage) {
    if (usage.apiPercent !== null && usage.apiPercent !== undefined) {
        return usage.apiPercent;
    }
    if (usage.autoPercent === null || usage.autoPercent === undefined) {
        return usage.percent ?? null;
    }
    return null;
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

function statusText(usage) {
    return `C ${poolText(usage.autoPercent ?? null, usage.unlimited)}  O ${poolText(otherPercent(usage), usage.unlimited)}`;
}

async function resolveToken(settings, secrets) {
    try {
        const dbPath = resolveStateDb(settings.stateDbPath);
        const auth = await readAuth({ dbPath, sqlite3Path: settings.sqlite3Path });
        if (auth.token) {
            return auth.token;
        }
    } catch (error) {
        const stored = await secrets?.get(SECRET_KEY);
        if (stored) {
            return stored;
        }
        throw error;
    }

    const stored = await secrets?.get(SECRET_KEY);
    if (stored) {
        return stored;
    }

    throw new Error('No Cursor access token found locally. Sign in to Cursor, then refresh.');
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

// Strip anything credential- or identity-shaped before text reaches the UI.
function sanitize(message, token) {
    let output = String(message ?? 'Unknown error');

    if (token) {
        output = output.split(token).join('<token>');
    }

    return output
        .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.?[A-Za-z0-9_-]*/g, '<token>')
        .replace(/\/(?:Users|home)\/[^/\s]+/g, '~')
        .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, '~');
}

/* ------------------------------------------------------------------ *
 * Activation
 * ------------------------------------------------------------------ */

function readSettings(vscode) {
    const config = vscode.workspace.getConfiguration('cursorUsage');

    return {
        refreshMinutes: config.get('refreshMinutes', 20),
        alignment: config.get('alignment', 'left'),
        priority: config.get('priority', 1000),
        warnAtPercent: config.get('warnAtPercent', 75),
        errorAtPercent: config.get('errorAtPercent', 95),
        stateDbPath: (config.get('stateDbPath', '') || '').trim(),
        sqlite3Path: (config.get('sqlite3Path', 'sqlite3') || 'sqlite3').trim(),
    };
}

function activate(context) {
    const vscode = require('vscode');

    let settings = readSettings(vscode);
    let item = null;
    let timer = null;
    let inFlight = false;
    let lastUsage = null;
    let lastError = null;
    let lastUpdated = null;

    const createItem = () => {
        item?.dispose();
        item = vscode.window.createStatusBarItem(
            settings.alignment === 'left'
                ? vscode.StatusBarAlignment.Left
                : vscode.StatusBarAlignment.Right,
            settings.priority
        );
        item.command = 'cursorUsage.click';
        item.name = 'Cursor Usage';
        item.text = `C ${CIRCLE_EMPTY} \u2026  O ${CIRCLE_EMPTY} \u2026`;
        item.tooltip = 'Cursor usage';
        item.show();
        context.subscriptions.push(item);
    };

    const applyColor = (percent) => {
        if (percent === null) {
            item.backgroundColor = undefined;
            return;
        }

        if (percent >= settings.errorAtPercent) {
            item.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
        } else if (percent >= settings.warnAtPercent) {
            item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
        } else {
            item.backgroundColor = undefined;
        }
    };

    const renderSuccess = (usage) => {
        item.text = statusText(usage);
        applyColor(hottestPercent(usage));

        const tooltip = new vscode.MarkdownString('', true);
        tooltip.isTrusted = true;
        tooltip.appendMarkdown('**Cursor usage**\n\n');
        tooltip.appendMarkdown(
            `C = Cursor models (${poolText(usage.autoPercent ?? null, usage.unlimited)})\n\n`
        );
        tooltip.appendMarkdown(
            `O = other models (${poolText(otherPercent(usage), usage.unlimited)})\n\n`
        );

        if (usage.used !== null) {
            const limit = usage.limit === null ? 'no limit' : usage.limit;
            tooltip.appendMarkdown(`Reported units: ${usage.used} of ${limit}\n\n`);
        }

        if (usage.onDemand?.used) {
            const limit = usage.onDemand.limit ? ` of ${usage.onDemand.limit}` : ' (no limit set)';
            tooltip.appendMarkdown(`On-demand spend: ${usage.onDemand.used}${limit}\n\n`);
        }

        if (usage.membership) {
            tooltip.appendMarkdown(`Plan: ${usage.membership}\n\n`);
        }

        const days = daysUntil(usage.cycleEnd);
        if (days !== null) {
            tooltip.appendMarkdown(`Cycle resets in ${days} day${days === 1 ? '' : 's'}\n\n`);
        }

        tooltip.appendMarkdown(
            `Updated ${lastUpdated?.toLocaleTimeString() ?? 'just now'} · every ${settings.refreshMinutes} min\n\n`
        );
        tooltip.appendMarkdown(`Source: \`${usage.source}\` (undocumented)\n\n`);
        tooltip.appendMarkdown(
            '[Refresh now](command:cursorUsage.refresh) · ' +
                `[Open dashboard](${DASHBOARD_URL})`
        );

        item.tooltip = tooltip;
    };

    const renderError = (message) => {
        item.text = `C ${CIRCLE_EMPTY} \u2014  O ${CIRCLE_EMPTY} \u2014`;
        item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');

        const tooltip = new vscode.MarkdownString('', true);
        tooltip.isTrusted = true;
        tooltip.appendMarkdown('**Cursor usage unavailable**\n\n');
        tooltip.appendMarkdown(`${message}\n\n`);
        tooltip.appendMarkdown(
            '[Retry](command:cursorUsage.refresh) · ' +
                '[Set session token](command:cursorUsage.setToken) · ' +
                `[Open dashboard](${DASHBOARD_URL})`
        );

        item.tooltip = tooltip;
    };

    const refresh = async () => {
        if (inFlight) {
            return;
        }

        inFlight = true;
        let token = null;

        try {
            token = await resolveToken(settings, context.secrets);
            const usage = await fetchUsage(token, 'total');

            lastUsage = usage;
            lastError = null;
            lastUpdated = new Date();
            renderSuccess(usage);
        } catch (error) {
            lastError = sanitize(error?.message, token);
            renderError(lastError);
        } finally {
            token = null;
            inFlight = false;
        }
    };

    const setToken = async () => {
        const value = await vscode.window.showInputBox({
            title: 'Cursor session token',
            prompt: 'Paste WorkosCursorSessionToken from cursor.com (DevTools → Application → Cookies). Leave blank to clear.',
            password: true,
            ignoreFocusOut: true,
            placeHolder: 'WorkosCursorSessionToken',
        });

        if (value === undefined) {
            return;
        }

        const trimmed = value.trim();
        if (!trimmed) {
            await context.secrets.delete(SECRET_KEY);
        } else {
            await context.secrets.store(SECRET_KEY, trimmed);
        }

        await refresh();
    };

    const onClick = async () => {
        if (lastUsage) {
            await refresh();
            return;
        }
        await setToken();
    };

    const schedule = () => {
        if (timer) {
            clearInterval(timer);
        }
        const minutes = Math.max(1, Number(settings.refreshMinutes) || 20);
        timer = setInterval(refresh, minutes * 60_000);
    };

    createItem();
    schedule();
    void refresh();

    context.subscriptions.push(
        { dispose: () => timer && clearInterval(timer) },
        vscode.commands.registerCommand('cursorUsage.refresh', refresh),
        vscode.commands.registerCommand('cursorUsage.setToken', setToken),
        vscode.commands.registerCommand('cursorUsage.click', onClick),
        vscode.commands.registerCommand('cursorUsage.openDashboard', () =>
            vscode.env.openExternal(vscode.Uri.parse(DASHBOARD_URL))
        ),
        vscode.commands.registerCommand('cursorUsage.showDiagnostics', () => {
            const lines = [
                `platform: ${process.platform}`,
                `state db: ${sanitize(settings.stateDbPath || stateDbCandidates()[0])}`,
                `refresh: every ${settings.refreshMinutes} min`,
                `last updated: ${lastUpdated?.toISOString() ?? 'never'}`,
                `last source: ${lastUsage?.source ?? 'none'}`,
                `last error: ${lastError ?? 'none'}`,
            ];
            vscode.window.showInformationMessage(lines.join('\n'), { modal: true });
        }),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration('cursorUsage')) {
                return;
            }
            settings = readSettings(vscode);
            createItem();
            schedule();
            void refresh();
        })
    );
}

function deactivate() {}

module.exports = {
    activate,
    deactivate,
    __test: {
        clampPercent,
        daysUntil,
        normalizeLegacy,
        normalizeSummary,
        hottestPercent,
        otherPercent,
        pickPercent,
        poolText,
        readAuth,
        readAuthItem,
        resolveStateDb,
        resolveToken,
        sanitize,
        stateDbCandidates,
        statusText,
        unquote,
        usageCircle,
    },
};
