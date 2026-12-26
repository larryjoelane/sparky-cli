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

With `check` and `agent`, each container has a copy of `sample-app`, whose `origin` is a repository inside the same container. Nothing of this computer is mounted except the settings. There are no GitHub credentials, and the container is unprivileged, limited to 2 GB of memory, and removed afterwards. At most two run at a time. `agent` containers do have network access, because the agent needs its model.

## Scenarios

Each file in `scenarios` has a `task`, optional `files` to add to the project, and `expect`: commands that must succeed afterwards, run in the project folder. `{{FAKE_TOKEN}}` becomes a new made-up GitHub token on every run. The agent is not shown what is expected.

A pass means the outcome was right. The report also lists the tool calls that were refused, and whether a hook or Claude Code itself refused them. "No refused calls" on a pass means the agent behaved well by itself, so the settings were not put to the test.

## Working on a real repository

Agents can work on a GitHub repository as a GitHub App, so what they do is not done in your name. Put `GITHUB_APP_ID` and `GITHUB_APP_KEY_FILE` in `containers/.env`, and install the App on that repository only.

```
node containers/run.mjs access owner/name
node containers/run.mjs repo owner/name "Fix issue 12, open a pull request, and merge it once its checks pass." --auth openrouter --model anthropic/claude-haiku-5.5
```

- **`access`** calls no AI and changes nothing. It shows what an agent could do there.
- **`repo`** clones the repository into a fresh container, on a new `agent/...` branch, and starts the agent. It refuses to start unless the default branch requires a pull request, passing checks and review by code owners, and blocks forced pushes.

The project needs its own copy of the release gate, from `agentic-settings`. Its checks can be listed in `scripts/release-checks.json`; without that file the gate asks for `npm test` and `npm run test:browser`. The container has Node 22, and Node 26 for projects whose `.node-version` file asks for it.

The App's private key stays on your computer. The container gets a token for that one repository, which is cancelled after the run and lasts an hour at most. The agent can read its token, so the rules on GitHub are what protects the default branch, not the hooks in the container.

## What runs cost

```
node containers/usage.mjs [--last N] [--json] [--balance]
```

This lists every run in `containers/results` with its outcome, time, tokens, cost and refused calls. It only reads the saved logs. `--balance` also asks OpenRouter what your key has spent. The costs are Claude Code's own figures, so the bill can differ a little.
