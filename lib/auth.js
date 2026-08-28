'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { execFile } = require('node:child_process');

const TOKEN_KEY = 'cursorAuth/accessToken';
const EMAIL_KEY = 'cursorAuth/cachedEmail';
const PLAN_KEY = 'cursorAuth/stripeMembershipType';
const SECRET_KEY = 'cursorUsage.sessionToken';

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

function defaultSqlite3Path() {
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sqlite3')) {
        return '/usr/bin/sqlite3';
    }
    return 'sqlite3';
}

function instanceStateDbPath(context) {
    const fsPath = context?.globalStorageUri?.fsPath;
    if (!fsPath) {
        return '';
    }
    return path.join(fsPath, '..', 'state.vscdb');
}

function resolveStateDb(configuredPath, extraPath) {
    const configured = String(configuredPath || '').trim();
    const extra = String(extraPath || '').trim();
    const candidates = configured ? [configured] : [...(extra ? [extra] : []), ...stateDbCandidates()];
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

async function resolveTokens(settings, secrets) {
    const tokens = [];
    const stored = await secrets?.get(SECRET_KEY);
    if (stored) {
        tokens.push(stored);
    }

    try {
        const dbPath = resolveStateDb(settings.stateDbPath, settings.instanceStateDbPath);
        const auth = await readAuth({ dbPath, sqlite3Path: settings.sqlite3Path });
        if (auth.token && !tokens.includes(auth.token)) {
            tokens.push(auth.token);
        }
    } catch (error) {
        if (!tokens.length) {
            throw error;
        }
    }

    if (!tokens.length) {
        throw new Error('No Cursor access token found locally. Sign in to Cursor, then refresh.');
    }

    return tokens;
}

async function resolveToken(settings, secrets) {
    const tokens = await resolveTokens(settings, secrets);
    return tokens[0];
}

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

module.exports = {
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
};
