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

Starting an agent from a **+** menu asks for a folder and runs the agent in exactly that folder. It suggests the open folder, so press Enter to use it, or type or pick another one. A relative path starts at the open folder. Sparky never adds subfolders of its own, and it asks before creating a folder that doesn't exist. Several agents can run in the same folder.

Every folder you start an agent in is listed under **Sessions** in the sidebar, including after a restart. A green dot means something is running in it. If several agents are running in the same folder, each one has its own row.

- **Right-click** a session to launch Claude, Antigravity, any other profile, or a custom command in the same folder. You can also open a shell there, show its files in the sidebar, rename it, or remove it from the list. Removing never deletes files, and renaming doesn't rename the folder.
- **Click** a session to go to that running terminal, or to open the launch menu if nothing is running.
- To run an agent in an **existing folder**, such as a repo, right-click that folder in the file tree, or the empty space below the tree for the open folder itself. It's added to Sessions too.

### OpenRouter

**OpenRouter (Pi)** in a **+** menu, or in the right-click menu of a folder or session, runs the [Pi](https://pi.dev) agent with any OpenRouter model. Use `/model` in Pi to pick one. It first asks which key to use:

- **A saved key**, shown with what is left of its budget.
- **Create New Key…** opens OpenRouter in your browser. Set the spending limit and expiry there (Sparky suggests $10 and 30 days), and the key is sent to Sparky.
- **Paste Existing Key…** for a key you already have. OpenRouter doesn't let apps read the keys in your account, so they can't be listed.

Pi doesn't ask before it runs commands or changes files, so it runs in a Docker container that can only see the folder you chose. This needs [Docker Desktop](https://www.docker.com/products/docker-desktop/), which is started if necessary, and the first session takes a few minutes to build the container image. Good to know:

- Pi can change or delete anything **inside** the folder, including scripts and git hooks that you might run later.
- It has network access, including to servers running on this computer, and its commands can read the OpenRouter key. Give keys a budget.
- It has Linux tools, not the programs installed on Windows.
- Pi's settings and conversations are kept in a Docker volume for each folder, so sessions can't read another folder's conversations.

On Windows, saved keys are encrypted with your Windows account in `openrouter-keys.json`, next to the config file. On other systems the file is only readable by you, but not encrypted.

The list of sessions is stored in `projects.json` in the context folder (`contextDir` in the config, `~/sparky` by default).

### Images

Image models such as FLUX can't run an agent, so they aren't in Pi's `/model` list. Agents can use them through Sparky instead. Choose **Image Models…** in a **+** menu, then **Turn On…**, and pick the OpenRouter key that pays for the images. Then ask for an image in a Claude, Antigravity or Pi session, or run the command yourself in any Sparky terminal:

```
sparky-media image --out tank.png --aspect 16:9 --size 1K "a tank seen from above"
sparky-media models
```

- **You decide what can be spent.** Each session may spend $1 unless you change it in the same menu. Sparky checks this before each image, so the last one can go slightly over.
- **Only the models you allow can be used.** FLUX 3 Image Klein is allowed at first. Add others from [OpenRouter's image models](https://openrouter.ai/models?output_modalities=image) in the menu.
- **The cost comes from OpenRouter.** The command prints it for every image, and `media-usage.jsonl` in the context folder keeps a list. If the cost of a request can't be known, that session can't make more images.
- **Agents don't get the key.** Each session has its own pass, which only works for images and ends with the session.

Turning images on adds a short instruction file, `skills/sparky-media/SKILL.md`, to `~/.claude` and `~/.gemini/config` so that Claude and Antigravity know the command. Turning them off removes it. Restart agents that were already running. Pi gets the same instructions in its container, and needs Docker Desktop to reach Sparky.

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

## Testing autonomous agents

[containers/](containers/README.md) runs Claude Code unattended in throwaway Linux containers, using a build of Sparky without a window (`go build -tags headless`) and its `sparky run` command.
