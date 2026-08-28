# Cursor Usage (status bar)

Shows Cursor-model usage and other-model usage as two circles in the editor status bar, refreshed
every 20 minutes.

```
C ◑ 43%  O ● 91%
```

`C` is Cursor (auto) models. `O` is other / API models. Circles fill in fifths (empty, quarter,
half, three-quarters, full). The item turns amber at 75% and red at 95%, using the hotter of the
two pools. Hover for the breakdown, on-demand spend, plan, and days until the billing cycle
resets. Click to refresh immediately.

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
item, so this is a normal VS Code-style extension. It declares `"extensionKind": ["workspace", "ui"]`,
which matters if you work in remote or container workspaces: the extension must run on your local
machine, because that is where both the auth token and general internet access live.

## Installing

The extension has no dependencies and no build step. **Install it on your host machine, not inside
a container or remote host.** In a remote window, `cursor --install-extension` run from the
integrated terminal installs into the remote, where there is no token to read.

Agents: follow [AGENTS.md](AGENTS.md). It is the install runbook.

### Option A: copy the folder (most reliable)

In a terminal **on your host**:

```bash
git clone https://github.com/Costin-Nox/cursor-usage-statusbar.git
cd cursor-usage-statusbar
VERSION=$(node -p "require('./package.json').version")
DEST="$HOME/.cursor/extensions/local.cursor-usage-statusbar-${VERSION}"
mkdir -p "$DEST"
cp package.json extension.js README.md "$DEST/"
```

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
| `cursorUsage.warnAtPercent` | `75` | Amber threshold (hotter of the two pools) |
| `cursorUsage.errorAtPercent` | `95` | Red threshold |
| `cursorUsage.stateDbPath` | `""` | Explicit path to `state.vscdb` if auto-detection fails |
| `cursorUsage.sqlite3Path` | `sqlite3` | Path to the `sqlite3` executable |

Commands: **Cursor Usage: Refresh Now**, **Open Usage Dashboard**, **Show Diagnostics**,
**Set Session Token**.

## How the token is handled

Cursor stores its own API token in a SQLite database next to your editor settings, under the
`ItemTable` key `cursorAuth/accessToken`:

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb` |
| Linux | `~/.config/Cursor/User/globalStorage/state.vscdb` |
| Windows | `%APPDATA%\Cursor\User\globalStorage\state.vscdb` |

- The database is opened **read-only** and closed immediately. The file is never written.
- The token is read fresh on each refresh and **never stored, cached, or logged**.
- It is sent only to `cursor.com` and `api2.cursor.sh` over HTTPS. There are no third-party calls
  and no telemetry.
- Every message shown in the UI is passed through a scrubber that strips the token, any JWT-shaped
  string, and home directory paths.

Reads go through the `sqlite3` binary first, falling back to Node's built-in `node:sqlite`. Because
Cursor keeps the database in WAL mode while running, a read-only open is retried with
`immutable=1` if locking refuses the first attempt.

If the local database has no token, **Cursor Usage: Set Session Token** stores one in the editor
secret store instead. Paste `WorkosCursorSessionToken` from cursor.com (DevTools → Application →
Cookies). Leave the field blank to clear it.

## Troubleshooting

Run **Cursor Usage: Show Diagnostics** first. It prints the resolved database path, the endpoint
that answered last, and the last error.

| Symptom | Cause |
|---|---|
| `C ○ —  O ○ —` with "Could not find Cursor's state.vscdb" | Non-standard install location. Set `cursorUsage.stateDbPath`, or use **Set Session Token** |
| "No Cursor access token found locally" | Not signed in to Cursor, or signed in only on another machine |
| "Cursor rejected the local token (401)" | Stale token. Sign out and back in to Cursor, or set a fresh session token |
| "Could not read the token database" | No `sqlite3` on `PATH` and no `node:sqlite` in the host runtime. Set `cursorUsage.sqlite3Path` |
| Widget missing entirely in a remote window | Installed into the remote instead of the host. See Installing |

## Tests

```bash
npm test # node --test test/*.test.js
```

Tests cover response normalisation for both endpoints, circle rendering and clamping, message
scrubbing, token reads against real WAL and non-WAL fixture databases, a check that the database
file is left unmodified, and activation against a stubbed `vscode` API. The suite creates its own
throwaway SQLite fixtures and never reads real credentials. One activation test makes a live
unauthenticated request to confirm the 401 fallback path degrades cleanly.
