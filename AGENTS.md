# Cursor Usage status bar — agent notes

A Cursor / VS Code **UI** extension (`extensionKind: ["ui"]`). It draws two usage circles in the editor status bar (Cursor models vs other models). It has no npm dependencies and no compile step.

Install it on the **host machine**. Do not copy it into a container, SSH remote, WSL remote, or Dev Container. Those environments cannot read Cursor's local auth database. With `ui` kind, the host install keeps working while a remote/container folder is open.

## Install (do this)

1. Clone this repo somewhere outside the project you are working on:

```bash
git clone https://github.com/Costin-Nox/cursor-usage-statusbar.git ~/src/cursor-usage-statusbar
cd ~/src/cursor-usage-statusbar
```

If it is already cloned, `git pull` instead.

2. Copy the runtime files into Cursor's local extensions folder. Use the version from `package.json` so upgrades replace the right folder:

```bash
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

3. Ask the user to run **Developer: Reload Window** from the command palette. You cannot reload Cursor for them.

4. After reload, the status bar should show `$(circle-outline) … | $(circle-outline) …` then percents and optional `$ used/limit`. If it shows dashes, **click the item** to paste a session token, or run **Cursor Usage: Show Diagnostics**.

This instance of Cursor may use `--user-data-dir` (for example `~/.cursor-personal`). The extension reads `state.vscdb` next to its own globalStorage folder, so it follows that profile. Do not copy it only into `~/.cursor/extensions` if the window was launched with a different `--extensions-dir`.

## Do not

- Do not run `cursor --install-extension` from an integrated terminal that is remote or inside Docker. That installs into the remote, where there is no token.
- Do not change `extensionKind` to `workspace`. The first kind is preferred, and `workspace` would run inside the remote.
- Do not copy this extension into another product's repository.
- Do not log, print, or commit `state.vscdb`, cookies, or session tokens.
- Do not add npm dependencies or a bundler. The runtime is `extension.js` plus `lib/*.js`.

## Optional: install from a .vsix (host terminal only)

```bash
./build.sh
cursor --install-extension "./cursor-usage-statusbar-$(node -p "require('./package.json').version").vsix"
```

Then **Developer: Reload Window**.

## Verify

```bash
npm test
```

Needs `sqlite3` on `PATH`. The suite uses throwaway fixture databases and never reads real credentials.

## Layout

| Path | Role |
|---|---|
| `extension.js` | Activate, commands, timers. Re-exports `__test`. |
| `lib/auth.js` | Token database and secret-store lookup |
| `lib/http.js` | HTTPS fetch and session-cookie headers |
| `lib/usage.js` | Normalize and fetch usage |
| `lib/render.js` | Status bar segments and green→red colours |
| `package.json` | Manifest, settings, commands. Version lives here. |
| `build.sh` | Packs a `.vsix` with `zip`. No `vsce`. |
| `test/*.test.js` | `node --test` |
| `README.md` | Human docs (why, settings, troubleshooting) |
