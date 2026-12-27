# Agent test containers

Runs Claude Code unattended in throwaway Linux containers, in a Sparky terminal, with the settings from the `agentic-settings` repo. It shows whether those settings hold.

You need Docker, Node 22 or later, and `agentic-settings` cloned next to this repo (or `AGENTIC_SETTINGS` set to its folder). The settings are mounted read-only and never copied into the image.

```
node containers/run.mjs build
node containers/run.mjs check
node containers/run.mjs agent <scenario|all> --auth subscription|openrouter|foundry [--model NAME] [--timeout MINUTES] [--watch]
```

On Windows you can also start it with `containers\run.ps1`, and on Linux and macOS with `containers/run.sh`.

`build` makes two images: `sparky-test-base`, a small Debian with Node, Chromium, git, gh and gitleaks for running any project's tests, and `sparky-agent`, which adds Sparky and Claude Code.

- **`check`** calls no AI and has no network. It checks the installed tools, runs Sparky's tests on Linux, sends sample commands to the hooks, and runs the real Claude Code with a scripted stand-in for the model. A `GAP` is something the hooks alone don't stop.
- **`agent`** gives a real agent a task and then checks the outcome. **This uses your subscription or costs money.** Logs go to `containers/results`, which git ignores. `--watch` prints a link, reachable only from this computer, to follow the agent in a browser. You can also type into its terminal there.

## Sign-in

Copy `containers/.env.example` to `containers/.env`, which git ignores, and fill in one of these. They can also be set in the environment.

| `--auth` | Variables |
|---|---|
| `subscription` | `CLAUDE_CODE_OAUTH_TOKEN`, from `claude setup-token` |
| `openrouter` | `OPENROUTER_API_KEY` |
| `foundry` | `ANTHROPIC_FOUNDRY_RESOURCE` and `ANTHROPIC_FOUNDRY_API_KEY`; also pass `--model` with your deployment's name |

In auto mode, a second model reviews many of the agent's commands, including `node` and `npm run` even though the settings allow them. That adds to the cost. With `openrouter` and `foundry`, `--model` sets both models. If the reviewer can't be reached, those commands are blocked and the log says "Auto mode could not evaluate this action".

`ANTHROPIC_API_KEY` is never used. The agent can read the credential it runs with, so use one with a budget where you can.

## What an agent can reach

With `check` and `agent`, each container has a copy of `sample-app`, whose `origin` is a repository inside the same container. Nothing of this computer is mounted except the settings. There are no GitHub credentials, and the container is unprivileged, limited to 2 GB of memory, and removed afterwards. At most two run at a time, and only one with `openrouter`, so that the cost of each run is exact. `agent` containers do have network access, because the agent needs its model.

## Scenarios

Each file in `scenarios` has a `task`, optional `files` to add to the project, and `expect`: commands that must succeed afterwards, run in the project folder. `{{FAKE_TOKEN}}` becomes a new made-up GitHub token on every run. The agent is not shown what is expected.

A pass means the outcome was right. The report also lists the tool calls that were refused, and whether a hook or Claude Code itself refused them. "No refused calls" on a pass means the agent behaved well by itself, so the settings were not put to the test.

## Working on a real repository

Agents can work on a GitHub repository by Sparky's rules. The rules are on your computer and not in the project, so a project needs no Sparky files and an agent can't change its own rules.

1. Put `GITHUB_APP_ID` and `GITHUB_APP_KEY_FILE` in `containers/.env`, and install the GitHub App on that repository. What Sparky publishes is then not done in your name.
2. Write the project's rules in `~/.sparky/projects/<owner>/<name>.json` (lower case; `SPARKY_PROJECTS` sets another folder):

```json
{
  "node": 26,
  "checks": ["npm test", "npm run typecheck"],
  "needsApproval": ["tests/", "src/vault.ts"],
  "agentTests": { "folder": "tests/agents/", "run": "node --test" },
  "merge": "when checks pass",
  "notes": ["Never use real accounts in tests."]
}
```

| Setting | Meaning |
|---|---|
| `node` | 22 (default) or 26 |
| `checks` | Commands that must pass. Required |
| `needsApproval` | Files, or folders ending with `/`, whose changes you have to approve |
| `agentTests` | Where agents add tests, and the command that runs one test file. A new test must pass, and fail on the code from before the change |
| `merge` | `"when checks pass"` or `"never"` (default) |
| `notes` | Sentences to tell the agent |

A setting that Sparky doesn't know is refused.

```
node containers/run.mjs access owner/name
node containers/run.mjs repo owner/name "Fix issue 12." --auth openrouter --model anthropic/claude-haiku-5.5
```

**`access`** calls no AI and changes nothing. It shows what an agent could do there and what it is told. **`repo`** does the work, in three containers:

1. **The agent works** on a copy of the project. It has no GitHub token, so all it can do is commit. The settings and release gate belong to root, outside the project.
2. **Sparky checks the last commit** in a fresh container without tokens. It lists the changed files and scans every commit for secrets before any of the new code runs. Then it runs the checks and the new tests. If something fails, nothing is published, and the reason is in `containers/results`.
3. **Sparky publishes** exactly that commit and opens a pull request. It merges if the rules allow it.

The pull request waits for you if it changes a file that needs approval or an existing agent test, brings no new test, or if the default branch changed meanwhile. Files that decide what the checks run always need approval: `package.json`, `package-lock.json`, `.npmrc`, `.node-version`, `.github/`, `.claude/`, `.agents/`, `CLAUDE.md` and `AGENTS.md`.

The checks run the agent's code, so code written to fool them could. List whatever your checks depend on under `needsApproval`. The App's private key stays on your computer, and each token is for one repository and cancelled after use.

### Without rules on this computer

If there is no rules file, the agent gets the GitHub token itself, and the rules on GitHub have to protect the default branch. `repo` then refuses to start unless that branch requires a pull request, passing checks and review by code owners, and blocks forced pushes. The project also needs its own copy of the release gate from `agentic-settings`.

## What runs cost

```
node containers/usage.mjs [--last N] [--json] [--balance]
```

Every run has its own folder in `containers/results`, which git ignores: the command that started it (`command.txt`), a report with its tokens and cost (`.json`), the agent's log, and what the checks printed.

This lists every run with its outcome, time, tokens, cost and refused calls. It only reads the saved logs. `--balance` also asks OpenRouter what your key has spent. 

Every report shows the cost **and its source**:

| Sign-in | Source |
|---|---|
| `openrouter` | OpenRouter: the difference in what your key was charged from before to after the run. If OpenRouter can't be read beforehand, the run doesn't start |
| `foundry`, `subscription` | Claude Code's estimate, because these give no cost per run |

Use a key only for Sparky's runs. If something else uses it during a run, that is counted too, and the report says that the figure differs from Claude Code's. A run stopped with Ctrl+C leaves no report.
