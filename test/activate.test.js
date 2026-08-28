'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const extension = require('../extension.js');

/* A minimal stand-in for the parts of the vscode API the extension touches. */
function makeVscodeStub(settings = {}) {
    const items = [];
    const commands = new Map();
    const stub = {
        StatusBarAlignment: { Left: 1, Right: 2 },
        ThemeColor: class ThemeColor {
            constructor(id) {
                this.id = id;
            }
        },
        MarkdownString: class MarkdownString {
            constructor(value = '', supportThemeIcons = false) {
                this.value = value;
                this.supportThemeIcons = supportThemeIcons;
                this.isTrusted = false;
            }
            appendMarkdown(text) {
                this.value += text;
                return this;
            }
        },
        Uri: { parse: (value) => ({ value }) },
        env: { openExternal: () => Promise.resolve(true) },
        window: {
            createStatusBarItem(alignment, priority) {
                const item = {
                    alignment,
                    priority,
                    text: '',
                    tooltip: undefined,
                    backgroundColor: undefined,
                    command: undefined,
                    name: undefined,
                    shown: false,
                    disposed: false,
                    show() {
                        this.shown = true;
                    },
                    dispose() {
                        this.disposed = true;
                    },
                };
                items.push(item);
                return item;
            },
            showInformationMessage(message) {
                stub.lastMessage = message;
                return Promise.resolve(undefined);
            },
            showInputBox() {
                return Promise.resolve(undefined);
            },
        },
        workspace: {
            getConfiguration() {
                return {
                    get: (key, fallback) => (key in settings ? settings[key] : fallback),
                };
            },
            onDidChangeConfiguration() {
                return { dispose() {} };
            },
        },
        commands: {
            registerCommand(name, handler) {
                commands.set(name, handler);
                return { dispose() {} };
            },
        },
    };

    return { stub, items, commands };
}

function withVscode(stub, run) {
    const original = Module._load;
    Module._load = function (request, ...rest) {
        if (request === 'vscode') {
            return stub;
        }
        return original.call(this, request, ...rest);
    };

    try {
        return run();
    } finally {
        Module._load = original;
    }
}

function makeContext() {
    const stored = new Map();
    return {
        subscriptions: [],
        secrets: {
            get: async (key) => stored.get(key),
            store: async (key, value) => {
                stored.set(key, value);
            },
            delete: async (key) => {
                stored.delete(key);
            },
        },
    };
}

function disposeAll(context) {
    for (const entry of context.subscriptions) {
        try {
            entry.dispose();
        } catch {
            /* best effort */
        }
    }
}

function fixtureDb(token = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.not-a-real-signature') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-usage-activate-'));
    const dbPath = path.join(dir, 'state.vscdb');

    execFileSync('sqlite3', [
        dbPath,
        'CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);' +
            `INSERT INTO ItemTable VALUES ('cursorAuth/accessToken', '${token}');`,
    ]);

    return dbPath;
}

// Give the fire-and-forget refresh in activate() a chance to settle.
function settle(ms = 50) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

test('activate creates a visible status bar item and registers its commands', async () => {
    const { stub, items, commands } = makeVscodeStub({ stateDbPath: '/nonexistent/state.vscdb' });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle();

    assert.equal(items.length, 1);
    assert.equal(items[0].shown, true);
    assert.equal(items[0].alignment, stub.StatusBarAlignment.Left);
    assert.equal(items[0].priority, 1000);
    assert.equal(items[0].command, 'cursorUsage.click');

    assert.deepEqual(
        [...commands.keys()].sort(),
        [
            'cursorUsage.click',
            'cursorUsage.openDashboard',
            'cursorUsage.refresh',
            'cursorUsage.setToken',
            'cursorUsage.showDiagnostics',
        ]
    );

    disposeAll(context);
});

test('activate honours alignment and priority settings', async () => {
    const { stub, items } = makeVscodeStub({
        stateDbPath: '/nonexistent/state.vscdb',
        alignment: 'right',
        priority: 42,
    });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle();

    assert.equal(items[0].alignment, stub.StatusBarAlignment.Right);
    assert.equal(items[0].priority, 42);

    disposeAll(context);
});

test('a missing token database degrades to a dash with an explanatory tooltip', async () => {
    const { stub, items } = makeVscodeStub({ stateDbPath: '/nonexistent/state.vscdb' });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle();

    const item = items[0];
    assert.equal(item.text, `C \u25CB \u2014  O \u25CB \u2014`);
    assert.equal(item.backgroundColor.id, 'statusBarItem.warningBackground');
    assert.match(item.tooltip.value, /Cursor usage unavailable/);
    assert.match(item.tooltip.value, /state\.vscdb/);
    assert.equal(item.tooltip.isTrusted, true);

    disposeAll(context);
});

test('the diagnostics command reports state without leaking a token', async () => {
    const dbPath = fixtureDb();
    const { stub, commands } = makeVscodeStub({ stateDbPath: dbPath });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle(2500);

    await commands.get('cursorUsage.showDiagnostics')();

    assert.match(stub.lastMessage, /platform:/);
    assert.match(stub.lastMessage, /refresh: every 20 min/);
    assert.doesNotMatch(stub.lastMessage, /eyJ/);

    disposeAll(context);
});

// Exercises the real request chain: an invalid token must land on the 401
// branch rather than throwing, and must never reach the status bar verbatim.
test('an invalid token surfaces a sanitized failure, not a crash', async () => {
    const dbPath = fixtureDb();
    const { stub, items } = makeVscodeStub({ stateDbPath: dbPath });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle(8000);

    const item = items[0];
    assert.equal(item.text, `C \u25CB \u2014  O \u25CB \u2014`);
    assert.match(item.tooltip.value, /Cursor usage unavailable/);
    assert.doesNotMatch(item.tooltip.value, /eyJ/);

    disposeAll(context);
});

test('disposal clears the refresh timer so the host is left clean', async () => {
    const { stub } = makeVscodeStub({ stateDbPath: '/nonexistent/state.vscdb' });
    const context = makeContext();

    withVscode(stub, () => extension.activate(context));
    await settle();

    const before = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    disposeAll(context);
    const after = process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;

    assert.ok(after < before, 'expected the interval to be cleared on dispose');
});
