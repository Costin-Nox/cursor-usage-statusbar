# Cursor Usage status bar — agent notes

A Cursor / VS Code **UI** extension. It draws two usage circles in the editor status bar (Cursor models vs other models). It has no npm dependencies and no compile step.

Install it on the **host machine**, never inside a container, SSH remote, WSL remote, or Dev Container. Those environments cannot read Cursor's local auth database.

## Install (do this)

1. Clone this repo somewhere outside the project you are working on:

```bash
git clone https://github.com/Costin-Nox/cursor-usage-statusbar.git ~/src/cursor-usage-statusbar
cd ~/src/cursor-usage-statusbar
```

If it is already cloned, `git pull` instead.

2. Copy the three runtime files into Cursor's local extensions folder. Use the version from `package.json` so upgrades replace the right folder:

```bash
VERSION=$(node -p "require('./package.json').version")
DEST="$HOME/.cursor/extensions/local.cursor-usage-statusbar-${VERSION}"
mkdir -p "$DEST"
cp package.json extension.js README.md "$DEST/"
```

Windows (PowerShell, host session):

```powershell
$version = node -p "require('./package.json').version"
$dest = Join-Path $env:USERPROFILE ".cursor\extensions\local.cursor-usage-statusbar-$version"
New-Item -ItemType Directory -Force -Path $dest | Out-Null
Copy-Item package.json, extension.js, README.md $dest
```

3. Ask the user to run **Developer: Reload Window** from the command palette. You cannot reload Cursor for them.

4. After reload, the status bar should show `C ○ …  O ○ …` then real percentages. If it shows dashes, run **Cursor Usage: Show Diagnostics**.

## Do not

- Do not run `cursor --install-extension` from an integrated terminal that is remote or inside Docker. That installs into the remote, where there is no token.
- Do not copy this extension into another product's repository.
- Do not log, print, or commit `state.vscdb`, cookies, or session tokens.
- Do not add npm dependencies or a bundler. The runtime is `extension.js` as-is.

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
| `extension.js` | The extension. Also exports `__test` helpers. |
| `package.json` | Manifest, settings, commands. Version lives here. |
| `build.sh` | Packs a `.vsix` with `zip`. No `vsce`. |
| `test/*.test.js` | `node --test` |
| `README.md` | Human docs (why, settings, troubleshooting) |
