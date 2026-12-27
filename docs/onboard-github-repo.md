# Onboard Sparky to a GitHub repository

Follow these steps to let an agent work on one of your GitHub repositories. The agent commits its work in a container without access to GitHub. Sparky then checks the commit, opens the pull request and, if you allow it, merges.

Your repository needs no Sparky files. The rules stay on your computer.

1. [Check that the repository fits](#1-check-that-the-repository-fits)
2. [Install what you need](#2-install-what-you-need)
3. [Create a GitHub App](#3-create-a-github-app) (once)
4. [Install the App on the repository](#4-install-the-app-on-the-repository)
5. [Fill in the settings file](#5-fill-in-the-settings-file) (once)
6. [Write the rules](#6-write-the-rules)
7. [Check the access](#7-check-the-access)
8. [Run a first task](#8-run-a-first-task)
9. [Let Sparky merge](#9-let-sparky-merge) (optional)

For a second repository, you only need steps 1, 4 and 6 to 8.

The commands are for PowerShell on Windows. On Linux and macOS, use `./containers/run.sh` instead of `.\containers\run.ps1`. Run them from the Sparky folder.

## 1. Check that the repository fits

- **Its checks run on Linux with Node 22 or 26.** The container also has Python 3, Git and Chromium, but no other languages.
- **Its packages install with `npm ci --ignore-scripts`.** Sparky runs this if there is a `package-lock.json`.
- **It has tests that you trust.** They decide what gets published, so weak tests let bad work through.
- **The checks need no secrets or real accounts.** The containers have none of yours, except that the agent has the key for its model.

## 2. Install what you need

- Docker, running
- Node 22 or later
- this repository
- the `agentic-settings` repository, cloned next to this one (or set `AGENTIC_SETTINGS` to its folder)

Then build the containers and test them. Neither calls an AI.

```powershell
.\containers\run.ps1 build
.\containers\run.ps1 check
```

Every section of `check` should say `ok`.

## 3. Create a GitHub App

The App gives Sparky its own identity, so its pull requests aren't made in your name. You need only one App for all your repositories.

1. On GitHub, open **Settings > Developer settings > GitHub Apps > New GitHub App**, or go to <https://github.com/settings/apps/new>. For an organization, use the organization's settings.
2. Fill in:
   - **GitHub App name:** any free name, such as `yourname-agents`
   - **Homepage URL:** any address, such as your GitHub profile
   - **Callback URL:** leave empty
   - **Webhook:** untick **Active**
3. Under **Repository permissions**, set exactly these:

   | Permission | Access |
   |---|---|
   | Contents | Read and write |
   | Pull requests | Read and write |
   | Issues | Read and write |
   | Checks | Read-only |
   | Commit statuses | Read-only |
   | Actions | Read-only |
   | Metadata | Read-only (GitHub sets this one) |

   Don't add **Administration** or **Workflows**. Without them, Sparky can't change the repository's rules or its GitHub Actions.
4. Under **Where can this GitHub App be installed?**, choose **Only on this account**.
5. Choose **Create GitHub App**, and note the **App ID** at the top of the next page.
6. Under **Private keys**, choose **Generate a private key**. Your browser downloads a `.pem` file.
7. Move that file out of your downloads. Replace the file name with yours:

   ```powershell
   New-Item -ItemType Directory -Force "$HOME\.sparky"
   Move-Item "$HOME\Downloads\yourname-agents.*.private-key.pem" "$HOME\.sparky\agent-app.pem"
   ```

   On Linux and macOS:

   ```bash
   mkdir -p ~/.sparky
   mv ~/Downloads/yourname-agents.*.private-key.pem ~/.sparky/agent-app.pem
   chmod 600 ~/.sparky/agent-app.pem
   ```

**Anyone with this file can act as your App.** Never commit it or paste it anywhere. If it leaks, delete the key on the App's page and generate a new one.

## 4. Install the App on the repository

1. On the App's page, choose **Install App**, then your account.
2. Choose **Only select repositories** and pick the repository.
3. Choose **Install**.

To add another repository later, open <https://github.com/settings/installations> and choose **Configure** next to the App.

## 5. Fill in the settings file

If you don't have `containers\.env` yet, make it from the example:

```powershell
Copy-Item containers\.env.example containers\.env
```

Fill in the App and **one** way to sign in to a model. This example uses OpenRouter:

```
OPENROUTER_API_KEY=your-key
GITHUB_APP_ID=123456
GITHUB_APP_KEY_FILE=~/.sparky/agent-app.pem
```

Use a key with a small spending limit, because the agent can read it. Git ignores this file.

## 6. Write the rules

Each repository has its own rules file in your user folder: `.sparky\projects\<owner>\<name>.json`, with the owner and name in lower case. For `github.com/Octo/My-App`:

```powershell
New-Item -ItemType Directory -Force "$HOME\.sparky\projects\octo"
notepad "$HOME\.sparky\projects\octo\my-app.json"
```

Start with this and change it to fit:

```json
{
  "node": 22,
  "checks": ["npm test"],
  "needsApproval": ["test/"],
  "agentTests": { "folder": "test/agents/", "run": "node --test" },
  "merge": "never",
  "notes": ["Never use real accounts in tests."]
}
```

- **`node`**: 22 or 26.
- **`checks`**: every command that must pass, such as tests, a type check or a linter.
- **`needsApproval`**: files that an agent shouldn't change without you. Include your existing tests, everything the checks depend on, and code that handles sign-in, secrets or payments. End a folder with `/`; `*` isn't allowed.
- **`agentTests`**: the folder for the agent's own tests, and the command that runs one test file. Make sure your `checks` also run the tests in this folder. Sparky requires a new test with every change, except to `.md` files, and the test must fail on the old code. Leave this setting out if you don't want that.
- **`merge`**: keep `"never"` until you trust the results.
- **`notes`**: anything else the agent should know about the project.

Some files always need your approval, such as `package.json` and everything in `.github/`. The [full list](../containers/README.md#working-on-a-real-repository) is in the containers README.

## 7. Check the access

```powershell
.\containers\run.ps1 access octo/my-app
```

This is free and changes nothing. Every line should start with `ok`. It ends with your checks and what the agent will be told, so read that once.

If it says `No rules in ...`, the rules file isn't at the path it shows. **Fix that before you go on:** without a rules file, the agent gets a GitHub token itself.

## 8. Run a first task

Choose something small that is easy to check. **This costs money or uses your subscription, and opens a pull request if it succeeds.**

```powershell
.\containers\run.ps1 repo octo/my-app "Add a --limit option to the list command." --auth openrouter --model anthropic/claude-haiku-5.5 --watch
```

- `--watch` prints a link to follow the agent in your browser.
- The agent stops after 10 minutes. For a larger task, add `--timeout 30`.

With `"merge": "never"`, a good run ends with `open:` and a link. Review and merge that pull request as usual. If you see `NOT PUBLISHED`, nothing was pushed, and the reason is in the logs folder it prints.

See what it cost:

```powershell
node containers\usage.mjs --last 1
```

## 9. Let Sparky merge

After a few good runs, you can change the rules file to:

```json
"merge": "when checks pass"
```

**Sparky then merges without asking you.** It still leaves the pull request to you if:

- a file that needs approval changed
- an agent's existing test was changed or removed
- there is no new test (if you use `agentTests`)
- the default branch changed while the agent was working
- GitHub refuses the merge

That last one happens if the default branch has rules that Sparky can't meet, such as a required review. Checks that GitHub requires also have to finish within about 15 seconds of the pull request opening; otherwise it waits for you.

It's still a good idea to have GitHub require a pull request and block forced pushes on the default branch, under **Settings > Rules > Rulesets**.

## If something goes wrong

| Message | What to do |
|---|---|
| `this needs GITHUB_APP_ID and GITHUB_APP_KEY_FILE` | Add both to `containers\.env` |
| `signing in as the App: GitHub said 401` | Check the App ID, and that the key belongs to this App |
| `finding the App on ...: GitHub said 404` | Install the App on the repository, and check its name |
| `asking for a token: GitHub said 422` | Give the App all the permissions in step 3, then accept them at <https://github.com/settings/installations> |
| `unknown setting ...` | There is a typo in the rules file |
| `installing packages: ...` | `npm ci --ignore-scripts` must work for the repository on Linux |
| `GitHub refused to merge` | Look at the default branch's rules, or merge it yourself |

More commands and options are in [Agent commands](agent-commands.md).

## Remove a repository

1. Remove it from the App at <https://github.com/settings/installations>.
2. Delete its rules file.

Nothing else is left in the repository, apart from the pull requests and any branches that weren't merged.
