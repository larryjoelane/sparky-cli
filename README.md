# Sparky Terminal

A small, fast workspace for running coding agents (Claude Code, etc.) in terminals: multiple terminal tabs, a file tree, file search, and an editor. Nothing else.

A single Go binary (~9 MB) that owns real ConPTY terminals and serves the UI to a native WebView2 window. Terminals use xterm.js with WebGL rendering, and the editor is CodeMirror. Everything is built into the exe, so nothing has to be installed at runtime.

## Install

To run `sparky` from any folder, open PowerShell in the folder containing `sparky.exe` and paste this. It copies the exe to `~\.local\bin` and adds that folder to your user PATH if it isn't there already. It doesn't need admin rights.

```powershell
$bin = "$HOME\.local\bin"
New-Item -ItemType Directory -Force $bin | Out-Null
Copy-Item .\sparky.exe $bin -Force -ErrorAction Stop
if (($env:Path -split ';') -notcontains $bin) {
    $old = (Get-Item HKCU:\Environment).GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    Set-ItemProperty HKCU:\Environment Path ("$old;$bin".TrimStart(';')) -Type ExpandString
    [Environment]::SetEnvironmentVariable('SPARKY_TMP', $null, 'User')  # tells Windows PATH changed
    $env:Path += ";$bin"
}
```

Then run `sparky`, or `sparky C:\path\to\repo`. Other terminals that were already open need a restart to pick up the new PATH.

## Run

```
sparky.exe                 # opens the current dir, or the last folder you used
sparky.exe C:\path\to\repo
sparky.exe -browser        # use your browser instead of a native window
```

## Build

Needs Go and a C compiler for cgo (MinGW gcc on Windows), because WebView2 is used through cgo.

```
.\build.cmd
```

This also copies the new exe to `%USERPROFILE%\.local\bin`, so close Sparky Terminal before rebuilding. If `sparky` isn't on your PATH yet, run the install snippet above once.

## Sessions

Starting an agent from a **+** menu asks for a name and runs the agent in `<base>/<name>/<agent>`. The base is the focused session's folder when there is one, and otherwise the context folder (`~/sparky` by default). If the focused session is already in an agent folder, the new one goes beside it: from `app/claude`, Antigravity opens in `app/antigravity`. The agent folder is named after the profile, for example `claude` or `antigravity`. If that folder already exists, the agent opens in it. Otherwise Sparky creates it, along with the name folder if needed. Press Enter to accept the suggested name, which stays the same for the same place, so it reopens the existing session folder.

Every project is listed under **Sessions** in the sidebar, including after a restart. A green dot means something is running in it.

- **Right-click** a session to launch Claude, Antigravity, any other profile, or a custom command in the same folder. You can also open a shell there, show its files in the sidebar, rename it, or remove it from the list. Removing never deletes files, and renaming doesn't rename the folder.
- **Click** a session to go to its running terminal, or to open the launch menu if nothing is running.
- To run an agent in an **existing folder**, such as a repo, right-click that folder in the file tree, or the empty space below the tree for the open folder itself. It's added to Sessions too.

The list is stored in `projects.json` in the context folder.

## Keys

| Key | Action |
|---|---|
| Ctrl+P | Find file by name (fuzzy) |
| Ctrl+Shift+F | Search text in files |
| Ctrl+Shift+T | New terminal |
| Ctrl+Shift+P | Launch profile menu (Shell / Claude / …) |
| Ctrl+Shift+W | Close terminal |
| Alt+1..9, Ctrl+Tab, Ctrl+PgUp/PgDn | Switch terminals |
| Ctrl+Shift+G | Tile all terminals in a grid |
| Ctrl+Shift+J | Maximize terminals (hide editor) |
| Ctrl+Shift+E | Toggle sidebar |
| Ctrl+Shift+O | Open folder |
| Ctrl+` | Move focus between editor and terminal |
| Ctrl+S / Ctrl+W | Save / close editor tab |
| Ctrl+F, Ctrl+H, Ctrl+G | Find, replace, and go to line in the editor |

In terminals:
- Ctrl+C copies when text is selected and sends an interrupt otherwise.
- Ctrl+V pastes.
- Right-click copies the selection, or pastes when nothing is selected.
- Shift+Enter inserts a newline in Claude Code.
- Double-click a tab to rename it.
- A blue dot on a tab means there's new output in a background terminal, and a yellow dot means a bell.

Right-click the file tree to create, rename, or delete files, to copy a path, or to open a terminal in that folder. The tree and open files refresh by themselves when agents change files on disk. Open files that have no unsaved edits reload silently. If you do have unsaved edits, you get a warning instead.

Terminals keep running when you switch folders.

## Config

`%APPDATA%\sparky-terminal\config.json` is created on first run:

```json
{
  "shell": "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoLogo",
  "fontSize": 14,
  "profiles": [
    { "name": "Shell", "run": "" },
    { "name": "Claude", "run": "claude" },
    { "name": "Claude (continue)", "run": "claude --continue", "resume": true },
    { "name": "Antigravity", "run": "agy" },
    { "name": "Antigravity (continue)", "run": "agy --continue", "resume": true }
  ],
  "contextDir": "~/sparky"
}
```

`run` is typed into a new shell, so when the agent exits you're back at a prompt. Add your own agents the same way. Set `"resume": true` on agents that continue an earlier conversation, so they are only offered for existing folders. A profile can also set its own `"shell"`.
