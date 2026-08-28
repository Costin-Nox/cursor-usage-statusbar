# Cursor Usage (status bar)

Shows Cursor-model usage, other-model usage, and on-demand spend in the editor status bar,
refreshed every 20 minutes.

```
$(circle-outline) 13% | $(circle-filled) 90% | $ 1.24/50.00
```

First circle is Cursor (auto) models, second is other / API models, then on-demand spend over
its limit when that pool is enabled. Outline vs filled come from the same status-bar icon font so
they stay the same size. Each segment’s foreground colour runs green to red with that segment’s
usage. The status bar background is never tinted. Hover for the breakdown. Click to refresh, or
to paste a session token if usage is unavailable.

## Why it is built this way

Two constraints drove the design.

**There is no official API for your own usage.** Cursor's documented usage endpoints
(`/teams/spend`, `/teams/daily-usage-data`, `/teams/filtered-usage-events` on `api.cursor.com`) are
team-scoped, require an admin-issued `crsr_` key, and are documented as Enterprise-only. None of
them report an individual's included-usage pool. This extension therefore calls
`GET https://cursor.com/api/usage-summary`, the endpoint behind the usage dashboard, and falls back
to `GET https://api2.cursor.sh/auth/usage` for legacy request-based accounts. **Both are
undocumented and can change without notice.** If the widget shows dashes after a Cursor update,
that is the most likely reason.

**Cursor Desktop has no customizable title bar.** The supported extension point is a status bar
item, so this is a normal VS Code-style extension. It declares `"extensionKind": ["ui"]` so it
always runs on the local machine, including when the folder is a Dev Container, SSH remote, or
WSL. Auth and HTTPS stay on the host; the container never sees `state.vscdb`.

## Installing

The extension has no dependencies and no build step. **Install it on your host machine, not inside
a container or remote host.** After that, a Dev Container / SSH / WSL window still shows the
widget, because it is a UI extension. `cursor --install-extension` from an integrated terminal in
a remote window installs into the remote, where there is no token to read. Do not do that.

Agents: follow [AGENTS.md](AGENTS.md). It is the install runbook.

### Option A: copy the folder (most reliable)

In a terminal **on your host**:

```bash
git clone https://github.com/Costin-Nox/cursor-usage-statusbar.git
cd cursor-usage-statusbar
VERSION=$(node -p "require('./package.json').version")
DEST="$HOME/.cursor/extensions/local.cursor-usage-statusbar-${VERSION}"
mkdir -p "$DEST/lib"
cp package.json extension.js README.md "$DEST/"
cp lib/*.js "$DEST/lib/"
```

Windows (PowerShell, host session):

```powershell
$version = node -p "require('./package.json').version"
$dest = Join-Path $env:USERPROFILE ".cursor\extensions\local.cursor-usage-statusbar-$version"
New-Item -ItemType Directory -Force -Path (Join-Path $dest "lib") | Out-Null
Copy-Item package.json, extension.js, README.md $dest
Copy-Item lib\*.js (Join-Path $dest "lib")
```

If this Cursor window was launched with `--extensions-dir` (for example `~/.cursor-personal/extensions`), copy into that folder instead of `~/.cursor/extensions`.

Then run **Developer: Reload Window** from the command palette.

### Option B: install the packaged .vsix

Rebuild it if needed with `./build.sh`, then in a terminal **on your host**:

```bash
cursor --install-extension "./cursor-usage-statusbar-$(node -p "require('./package.json').version").vsix"
```

Or use the Extensions view, `...` menu, **Install from VSIX**.

## Settings

| Setting | Default | Purpose |
|---|---|---|
| `cursorUsage.refreshMinutes` | `20` | Minutes between automatic refreshes |
| `cursorUsage.alignment` | `left` | Status bar side |
| `cursorUsage.priority` | `1000` | Ordering within that side. Higher sits further left |
| `cursorUsage.stateDbPath` | `""` | Explicit path to `state.vscdb` if auto-detection fails |
| `cursorUsage.sqlite3Path` | `""` | Path to `sqlite3`. Blank uses `/usr/bin/sqlite3` on macOS |

Commands: **Cursor Usage: Refresh Now**, **Open Usage Dashboard**, **Show Diagnostics**,
**Set Session Token**.

## How the token is handled

This extension does not keep its own database. Usage numbers come from Cursor over HTTPS and are
not stored. The only optional local secret is a pasted session cookie in the editor secret store.

For `usage-summary` (the dashboard API), a **`WorkosCursorSessionToken`** cookie from cursor.com
usually works; the access token in Cursor's `state.vscdb` often does not. Click the status bar
item when it shows dashes and paste that cookie (DevTools → Application → Cookies). Leave the
field blank to clear it.

If no cookie is stored, the extension **reads** (never writes) Cursor's `state.vscdb` for
`cursorAuth/accessToken`. That file is Cursor Desktop's editor state, not this widget. It can be
large on a long-lived default profile. This window's file is the one next to the running
instance's `globalStorage` (for `--user-data-dir ~/.cursor-personal` that is
`~/.cursor-personal/User/globalStorage/state.vscdb`). The default macOS path below is only a
fallback:

| OS | Fallback path |
|---|---|
| macOS | `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` |
| Linux | `~/.config/Cursor/User/globalStorage/state.vscdb` |
| Windows | `%APPDATA%\Cursor\User\globalStorage\state.vscdb` |

- The database is opened **read-only** and closed immediately.
- Tokens are read fresh on each refresh and **never stored, cached, or logged** except the
  optional pasted cookie in the secret store.
- Requests go only to `cursor.com` and `api2.cursor.sh` over HTTPS. There are no third-party calls
  and no telemetry.
- Every message shown in the UI is passed through a scrubber that strips the token, any JWT-shaped
  string, and home directory paths.

Reads go through the `sqlite3` binary first (on macOS, `/usr/bin/sqlite3` unless you set
`cursorUsage.sqlite3Path`), falling back to Node's built-in `node:sqlite`. Because Cursor keeps
the database in WAL mode while running, a read-only open is retried with `immutable=1` if locking
refuses the first attempt.

## Troubleshooting

Run **Cursor Usage: Show Diagnostics** first. It prints the resolved database path, the endpoint
that answered last, and the last error.

| Symptom | Cause |
|---|---|
| Dashes (`○ — \| ○ —`) | No usable dashboard token. Click the item and paste `WorkosCursorSessionToken` |
| "Could not find Cursor's state.vscdb" | Non-standard `--user-data-dir`. Set `cursorUsage.stateDbPath`, or paste a session token |
| "No Cursor access token found locally" | Not signed in to Cursor, or signed in only on another machine |
| "Cursor rejected the local token (401)" | Stale cookie or access token. Paste a fresh `WorkosCursorSessionToken` |
| "Could not read the token database" | No working `sqlite3` and no `node:sqlite`. Set `cursorUsage.sqlite3Path` |
| Widget missing entirely in a remote window | Installed into the remote, or `extensionKind` is not `ui`. Reinstall on the host and reload |

## Tests

```bash
npm test # node --test test/*.test.js
```

Tests cover response normalisation for both endpoints, circle rendering and clamping, message
scrubbing, token reads against real WAL and non-WAL fixture databases, a check that the database
file is left unmodified, and activation against a stubbed `vscode` API. The suite creates its own
throwaway SQLite fixtures and never reads real credentials. One activation test makes a live
unauthenticated request to confirm the 401 fallback path degrades cleanly.
