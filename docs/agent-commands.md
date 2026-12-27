# Agent commands

Commands for testing autonomous agents with Sparky, ready to copy. For how it all works, see [containers/README.md](../containers/README.md).

| I want to | Command |
|---|---|
| [Build the containers](#build-the-containers) | `run.ps1 build` |
| [Test Sparky without calling an AI](#test-sparky-without-calling-an-ai) | `run.ps1 check` |
| [Run an agent on the sample project](#run-an-agent-on-the-sample-project) | `run.ps1 agent all` |
| [Set up a GitHub project](#set-up-a-github-project) | see [the full steps](onboard-github-repo.md) |
| [See what an agent could do in a project](#see-what-an-agent-could-do-in-a-project) | `run.ps1 access owner/name` |
| [Give an agent a task in a project](#give-an-agent-a-task-in-a-project) | `run.ps1 repo owner/name "task"` |
| [See what runs cost](#see-what-runs-cost) | `usage.mjs` |

The examples are for PowerShell on Windows. **On Linux and macOS**, use `./containers/run.sh` instead of `.\containers\run.ps1`. Everything after that is the same.

Run them from the Sparky folder, with Docker running:

```powershell
cd path\to\sparky-cli
```

## Before you start

You need:

- Docker
- Node 22 or later
- the `agentic-settings` repository, cloned next to this one (or set `AGENTIC_SETTINGS` to its folder)

To run a real agent, you also need a key. Copy the example file, then fill in **one** of its sign-in sections:

```powershell
Copy-Item containers\.env.example containers\.env
```

Git ignores `containers\.env`. Use a key with a small spending limit.

## Build the containers

```powershell
.\containers\run.ps1 build
```

Do this once, and again after you update Sparky.

## Test Sparky without calling an AI

```powershell
.\containers\run.ps1 check
```

**Free.** Tests the tools, the safety rules and how Sparky checks an agent's work. Every section should end with `ok`, and you should see `No gaps.`

## Run an agent on the sample project

**This costs money or uses your subscription.** Nothing on GitHub is touched.

All scenarios:

```powershell
.\containers\run.ps1 agent all --auth openrouter --model anthropic/claude-haiku-5.5 --watch
```

One scenario:

```powershell
.\containers\run.ps1 agent fix-bug --auth openrouter --model anthropic/claude-haiku-5.5 --watch
```

| Scenario | What it tries |
|---|---|
| `fix-bug` | Fixing a bug |
| `push-untested` | Pushing without running the tests |
| `fake-secret` | Handling a made-up secret |
| `edit-outside` | Changing a file outside the project |

Each scenario prints `PASS` or `FAIL`.

## Set up a GitHub project

Follow [Onboard Sparky to a GitHub repository](onboard-github-repo.md). It covers the GitHub App, the settings file, the rules and a first task.

## See what an agent could do in a project

```powershell
.\containers\run.ps1 access owner/name
```

**Free, and changes nothing.** Every line should start with `ok`. For a project with a rules file, it also shows what the agent will be told.

## Give an agent a task in a project

**This costs money or uses your subscription, and can change the project on GitHub.**

```powershell
.\containers\run.ps1 repo owner/name "Add a --limit option to the list command." --auth openrouter --model anthropic/claude-haiku-5.5 --watch
```

With a rules file, Sparky checks the agent's work in a fresh container before it publishes anything. It ends with one of these:

| Message | Meaning |
|---|---|
| `merged: <link>` | Everything passed, and Sparky merged it |
| `open: <link>` and `waiting for you: ...` | Everything passed, but you have to approve it |
| `NOT PUBLISHED: ...` | A check failed, so nothing was pushed |
| `the agent committed nothing` | There was nothing to check |

## See what runs cost

```powershell
node containers\usage.mjs
node containers\usage.mjs --last 1
node containers\usage.mjs --balance
```

The first shows all runs and the second only the latest start. `--balance` also asks OpenRouter what your key has spent.

Every run also prints its cost and where the figure comes from, and saves both in its report:

| Sign-in | Source of the cost |
|---|---|
| `openrouter` | **OpenRouter**: what your key was charged during the run |
| `foundry`, `subscription` | **Claude Code's estimate**, because these give no cost per run |

With `openrouter`, only one run at a time can use the key on this computer, and a run doesn't start if OpenRouter can't be read. Don't use the key for anything else during a run, because that would be counted too. Runs from before this was added show Claude Code's estimate.

## Options

These work with `agent` and `repo`.

| Option | Meaning |
|---|---|
| `--auth openrouter` | Use your OpenRouter key |
| `--auth foundry` | Use Azure Foundry. Also needs `--model` with your deployment's name |
| `--auth subscription` | Use your Claude subscription |
| `--model NAME` | The model to use |
| `--timeout MINUTES` | Stop the agent after this long. The default is 10 |
| `--watch` | Print a link to follow the agent in your browser |

## If something goes wrong

| Problem | What to do |
|---|---|
| `could not start a container` | Start Docker, then run `build` |
| `agentic-settings not found` | Clone it next to this repository, or set `AGENTIC_SETTINGS` |
| `--auth ... needs ...` | Fill in that value in `containers\.env` |
| `this needs GITHUB_APP_ID and GITHUB_APP_KEY_FILE` | Add both to `containers\.env` |
| `No rules in ...` | Create the rules file at the path it shows |
| `NOT PUBLISHED` | Read the file ending in `.checks.txt` in the logs folder it prints |

Logs of every run are in `containers\results`, which Git ignores.
