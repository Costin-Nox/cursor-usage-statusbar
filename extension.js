'use strict';

const {
    SECRET_KEY,
    defaultSqlite3Path,
    instanceStateDbPath,
    readAuth,
    readAuthItem,
    resolveStateDb,
    resolveToken,
    resolveTokens,
    sanitize,
    stateDbCandidates,
    unquote,
} = require('./lib/auth');
const {
    DASHBOARD_URL,
    clampPercent,
    fetchUsage,
    hottestPercent,
    isUsableLegacy,
    normalizeLegacy,
    normalizeSummary,
    pickPercent,
} = require('./lib/usage');
const { sessionCookieValue } = require('./lib/http');
const {
    clickShouldPrompt,
    colorForPercent,
    daysUntil,
    errorSegments,
    loadingSegments,
    onDemandText,
    otherPercent,
    poolText,
    statusSegments,
    statusText,
    usageCircle,
} = require('./lib/render');

function readSettings(vscode) {
    const config = vscode.workspace.getConfiguration('cursorUsage');

    return {
        refreshMinutes: config.get('refreshMinutes', 20),
        alignment: config.get('alignment', 'left'),
        priority: config.get('priority', 1000),
        stateDbPath: (config.get('stateDbPath', '') || '').trim(),
        sqlite3Path: (config.get('sqlite3Path', '') || '').trim() || defaultSqlite3Path(),
    };
}

function applySegments(items, segments, tooltip) {
    for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const segment = segments[index];

        if (!segment) {
            item.hide();
            item.text = '';
            item.color = undefined;
            item.backgroundColor = undefined;
            item.tooltip = tooltip;
            continue;
        }

        item.text = segment.text;
        item.color = segment.color;
        item.backgroundColor = undefined;
        item.tooltip = tooltip;
        item.show();
    }
}

function activate(context) {
    const vscode = require('vscode');

    let settings = {
        ...readSettings(vscode),
        instanceStateDbPath: instanceStateDbPath(context),
    };
    let items = [];
    let timer = null;
    let inFlight = false;
    let lastUsage = null;
    let lastError = null;
    let lastUpdated = null;
    let lastDbPath = null;

    const alignment = () =>
        settings.alignment === 'left'
            ? vscode.StatusBarAlignment.Left
            : vscode.StatusBarAlignment.Right;

    const createItems = () => {
        for (const item of items) {
            item.dispose();
        }
        items = [];

        const base = settings.priority;
        for (let index = 0; index < 3; index += 1) {
            const item = vscode.window.createStatusBarItem(alignment(), base + (2 - index));
            item.command = 'cursorUsage.click';
            item.name = 'Cursor Usage';
            item.backgroundColor = undefined;
            context.subscriptions.push(item);
            items.push(item);
        }

        applySegments(items, loadingSegments(), 'Cursor usage');
    };

    const successTooltip = (usage) => {
        const tooltip = new vscode.MarkdownString('', true);
        tooltip.isTrusted = true;
        tooltip.appendMarkdown('**Cursor usage**\n\n');
        tooltip.appendMarkdown(
            `Cursor models: ${poolText(usage.autoPercent ?? null, usage.unlimited)}\n\n`
        );
        tooltip.appendMarkdown(
            `Other models: ${poolText(otherPercent(usage), usage.unlimited)}\n\n`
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
                '[Paste session token](command:cursorUsage.setToken) · ' +
                `[Open dashboard](${DASHBOARD_URL})`
        );

        return tooltip;
    };

    const renderSuccess = (usage) => {
        applySegments(items, statusSegments(usage), successTooltip(usage));
    };

    const renderError = (message) => {
        const tooltip = new vscode.MarkdownString('', true);
        tooltip.isTrusted = true;
        tooltip.appendMarkdown('**Cursor usage unavailable**\n\n');
        tooltip.appendMarkdown(`${message}\n\n`);
        tooltip.appendMarkdown('Click this item to paste a session token.\n\n');
        tooltip.appendMarkdown(
            '[Retry](command:cursorUsage.refresh) · ' +
                '[Set session token](command:cursorUsage.setToken) · ' +
                `[Open dashboard](${DASHBOARD_URL})`
        );

        applySegments(items, errorSegments(), tooltip);
    };

    const refresh = async () => {
        if (inFlight) {
            return;
        }

        inFlight = true;
        let token = null;

        try {
            const tokens = await resolveTokens(settings, context.secrets);
            token = tokens[0];
            try {
                lastDbPath = resolveStateDb(settings.stateDbPath, settings.instanceStateDbPath);
            } catch {
                lastDbPath = settings.instanceStateDbPath || null;
            }
            const usage = await fetchUsage(tokens, 'total');

            lastUsage = usage;
            lastError = null;
            lastUpdated = new Date();
            renderSuccess(usage);
        } catch (error) {
            lastUsage = null;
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
        if (clickShouldPrompt(lastUsage)) {
            await setToken();
            return;
        }
        await refresh();
    };

    const schedule = () => {
        if (timer) {
            clearInterval(timer);
        }
        const minutes = Math.max(1, Number(settings.refreshMinutes) || 20);
        timer = setInterval(refresh, minutes * 60_000);
    };

    createItems();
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
                `state db: ${sanitize(lastDbPath || settings.instanceStateDbPath || settings.stateDbPath || stateDbCandidates()[0])}`,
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
            settings = {
                ...readSettings(vscode),
                instanceStateDbPath: instanceStateDbPath(context),
            };
            createItems();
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
        clickShouldPrompt,
        colorForPercent,
        daysUntil,
        defaultSqlite3Path,
        hottestPercent,
        instanceStateDbPath,
        isUsableLegacy,
        normalizeLegacy,
        normalizeSummary,
        onDemandText,
        otherPercent,
        pickPercent,
        poolText,
        readAuth,
        readAuthItem,
        resolveStateDb,
        resolveToken,
        sanitize,
        sessionCookieValue,
        stateDbCandidates,
        statusSegments,
        statusText,
        unquote,
        usageCircle,
    },
};
