'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const { readAuth, readAuthItem, resolveStateDb, resolveToken } = require('../extension.js').__test;

function sqlite3Bin() {
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sqlite3')) {
        return '/usr/bin/sqlite3';
    }
    return 'sqlite3';
}

const OPTIONS = { sqlite3Path: sqlite3Bin() };

// Cursor keeps state.vscdb in WAL mode while it is running, which is the case
// the read-only open has to survive.
function makeStateDb(rows, { wal = true } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-usage-'));
    const dbPath = path.join(dir, 'state.vscdb');

    const statements = [
        wal ? 'PRAGMA journal_mode=WAL;' : '',
        'CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);',
        ...rows.map(
            ([key, value]) =>
                `INSERT INTO ItemTable (key, value) VALUES ('${key}', '${String(value).replace(/'/g, "''")}');`
        ),
    ].filter(Boolean);

    execFileSync(sqlite3Bin(), [dbPath, statements.join('\n')]);

    return dbPath;
}

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyXzAxIn0.signature-here';

test('readAuth pulls the token, email and plan out of a live WAL database', async () => {
    const dbPath = makeStateDb([
        ['cursorAuth/accessToken', TOKEN],
        ['cursorAuth/cachedEmail', 'someone@example.com'],
        ['cursorAuth/stripeMembershipType', 'pro'],
        ['someOther/key', 'ignored'],
    ]);

    const auth = await readAuth({ ...OPTIONS, dbPath });

    assert.equal(auth.token, TOKEN);
    assert.equal(auth.email, 'someone@example.com');
    assert.equal(auth.plan, 'pro');
});

test('readAuth still returns the token when optional keys are missing', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const auth = await readAuth({ ...OPTIONS, dbPath });

    assert.equal(auth.token, TOKEN);
    assert.equal(auth.email, '');
    assert.equal(auth.plan, '');
});

test('readAuth explains itself when the user is signed out', async () => {
    const dbPath = makeStateDb([['cursorAuth/cachedEmail', 'someone@example.com']]);

    await assert.rejects(() => readAuth({ ...OPTIONS, dbPath }), /No Cursor access token/);
});

test('readAuth reads a non-WAL database too', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]], { wal: false });
    const auth = await readAuth({ ...OPTIONS, dbPath });

    assert.equal(auth.token, TOKEN);
});

test('readAuthItem returns empty for an absent key rather than throwing', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);

    assert.equal(await readAuthItem({ ...OPTIONS, dbPath }, 'cursorAuth/cachedEmail'), '');
});

const hasNodeSqlite = (() => {
    try {
        require('node:sqlite');
        return true;
    } catch {
        return false;
    }
})();

test('readAuthItem falls back to node:sqlite when the sqlite3 binary is unavailable', async (t) => {
    if (!hasNodeSqlite) {
        t.skip('node:sqlite is not built into this runtime');
        return;
    }

    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const options = { dbPath, sqlite3Path: '/nonexistent/sqlite3' };

    assert.equal(await readAuthItem(options, 'cursorAuth/accessToken'), TOKEN);
});

test('readAuthItem explains itself when neither reader is available', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const options = { dbPath, sqlite3Path: '/nonexistent/sqlite3' };

    // Simulate an extension host without node:sqlite by making the require fail.
    const Module = require('node:module');
    const original = Module._load;
    Module._load = function (request, ...rest) {
        if (request === 'node:sqlite') {
            throw new Error('unknown builtin module');
        }
        return original.call(this, request, ...rest);
    };

    try {
        await assert.rejects(
            () => readAuthItem(options, 'cursorAuth/accessToken'),
            /Could not read the token database/
        );
    } finally {
        Module._load = original;
    }
});

test('a file that is not a database produces a sanitized error', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cursor-usage-bad-'));
    const dbPath = path.join(dir, 'state.vscdb');
    fs.writeFileSync(dbPath, 'this is not a sqlite database');

    await assert.rejects(
        () => readAuth({ ...OPTIONS, dbPath }),
        (error) => {
            assert.ok(error instanceof Error);
            assert.ok(error.message.length > 0);
            assert.doesNotMatch(error.message, /eyJ/);
            return true;
        }
    );
});

test('readAuth leaves the database file unmodified', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const before = fs.statSync(dbPath);

    await readAuth({ ...OPTIONS, dbPath });

    const after = fs.statSync(dbPath);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
});

test('resolveStateDb accepts an explicit path and rejects a missing one', () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);

    assert.equal(resolveStateDb(dbPath), dbPath);
    assert.throws(() => resolveStateDb('/nonexistent/state.vscdb'), /Could not find/);
});

test('resolveStateDb prefers the running instance over the default Cursor profile', () => {
    const instancePath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);

    assert.equal(resolveStateDb('', instancePath), instancePath);
    assert.equal(resolveStateDb(undefined, instancePath), instancePath);
});

test('resolveToken reads the instance database when the default profile is the wrong one', async () => {
    const instancePath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const secrets = { get: async () => null };

    const token = await resolveToken(
        { stateDbPath: '', sqlite3Path: sqlite3Bin(), instanceStateDbPath: instancePath },
        secrets
    );
    assert.equal(token, TOKEN);
});

test('resolveToken falls back to secret storage when the database is missing', async () => {
    const secrets = {
        get: async () => 'secret-token-value',
    };

    const token = await resolveToken({ stateDbPath: '/nonexistent/state.vscdb', sqlite3Path: sqlite3Bin() }, secrets);
    assert.equal(token, 'secret-token-value');
});

test('resolveToken prefers a pasted session token over the database', async () => {
    const dbPath = makeStateDb([['cursorAuth/accessToken', TOKEN]]);
    const secrets = {
        get: async () => 'pasted-session-token',
    };

    const token = await resolveToken({ stateDbPath: dbPath, sqlite3Path: sqlite3Bin() }, secrets);
    assert.equal(token, 'pasted-session-token');
});
