# <Feature name>

<!--
HOW TO USE
1. Copy this file to backlog/<feature-name>.md.
2. Fill in Part 1. Plain words are fine. Only "Goal" and "Behavior" are required;
   write "none" or delete the other sections if they don't apply.
3. Tell Claude: "build backlog/<feature-name>.md".
Claude follows Part 2 and fills in Part 3. Leave those as they are.
-->

Status: draft <!-- draft | ready | blocked | done -->

# Part 1: What I want (you fill this in)

## Goal

<!-- One or two sentences: what should be possible, and why it matters. -->

## Today

<!-- What happens now. For a bug: the steps that cause it and what you see. -->

## Behavior

<!--
One block per behavior. Each must describe something you can see or check.
  Vague:   "Closing terminals should be safer."
  Useful:  the example below.
Use exact key names, labels, and messages. Text in "quotes" is used word for word.

Example:
### B1: Ask before closing a busy terminal
- Given: a terminal tab where a command is still running
- When:  I press Ctrl+Shift+W
- Then:  a dialog says "Still running. Close anyway?" and the terminal stays open until I answer
-->

### B1: <short name>

- Given: <starting situation>
- When: <the one thing I do>
- Then: <exactly what I see or what changes>

### B2: <short name>

- Given:
- When:
- Then:

## When things go wrong

<!-- Same format, numbered E1, E2... Think: cancelled, empty input, missing file or folder,
     name already exists, done twice, after restarting Sparky. -->

### E1: <short name>

- Given:
- When:
- Then:

## Must not change

<!-- Existing things that have to keep working exactly as they do now. -->

## Not included

<!-- Related things Claude should leave alone. -->

## Notes

<!-- Optional: screenshots, files to look at, preferred approach, limits. -->

# Part 2: Instructions for Claude

Follow these in order.

**1. Understand**

- Read all of Part 1, then the code it affects, before editing.
- Part 1 is the specification. Build every B and E item, and nothing under "Not included".
- If items contradict each other, or a missing detail would change what the user sees, ask
  before building. Put all questions in one message. For smaller gaps, choose the option
  closest to how Sparky already behaves and record it under "Decisions" in Part 3.

**2. Plan the checks**

- Before coding, add one row per B and E item to the results table in Part 3, saying how it
  will be checked. Add a row for each "Must not change" item too.
- Use the strongest check that fits:
  - Go logic or `/api/...` endpoints: an automated test in `*_test.go`.
  - Anything seen, clicked, or typed: drive the real UI (see "Running Sparky safely").
  - If neither can work, mark it `MANUAL` and write the steps for the user.
- For a bug, reproduce it first and record what you saw.

**3. Build**

- Make the smallest change that satisfies Part 1, in the style of the surrounding code.
- Update `README.md` if keys, config, or described behavior change.

**4. Test**

- Run `go vet ./...` and `go test ./...` (cgo needs gcc on PATH).
- Perform each item's Given, When, and Then against the finished code, and compare the actual
  result with the exact wording of "Then". Reading the code does not count as a check.
- If something fails, fix the code and repeat every check the fix could affect. Never change
  Part 1 or weaken a test to get a pass.

**5. Report**

- Fill in Part 3 with what was actually observed.
- Set Status to `done` only if every row is `PASS`. If any row is `FAIL`, `MANUAL`, or
  `NOT RUN`, set it to `blocked` and say what is needed.
- Do not commit or push unless the user asks.

## Running Sparky safely

Never test with the user's own settings or sessions. Do not use `build.cmd` for testing,
because it replaces the installed `sparky.exe`. Use a throwaway build with its own config and
home folder (Git Bash, from the repo root, as a single script):

```bash
T=$(mktemp -d); mkdir -p "$T/appdata" "$T/ws"
mkdir -p "$T/home/AppData/Local"                  # without it, PowerShell writes its cache into ws
PID=
trap '[ -n "$PID" ] && kill $PID && wait $PID 2>/dev/null; rm -rf "$T"' EXIT
echo hello > "$T/ws/a.txt"                      # put the test's files in ws
CGO_ENABLED=1 go build -o "$T/sparky-test.exe" . || exit 1
APPDATA="$(cygpath -w "$T/appdata")" USERPROFILE="$(cygpath -w "$T/home")" \
  "$T/sparky-test.exe" -serve "$(cygpath -w "$T/ws")" > "$T/out.log" 2>&1 &
PID=$!
for i in $(seq 100); do
  grep -qs '^sparky: ' "$T/out.log" && break
  kill -0 $PID 2>/dev/null || break
  sleep 0.1
done
URL=$(sed -n 's/^sparky: //p' "$T/out.log" | tr -d '\r')   # includes the login token
[ -n "$URL" ] || { cat "$T/out.log"; exit 1; }
BASE=${URL%%/\?*}
curl -s -c "$T/jar" -o /dev/null "$URL"         # swaps the token for a cookie

curl -s -b "$T/jar" "$BASE/api/state"           # replace with the real checks
```

- **UI checks:** open `$URL` in a browser tool if one is available. Otherwise start headless
  Edge with `--remote-debugging-port=0` and its own `--user-data-dir`, and drive it over the
  DevTools protocol from Node, whose built-in `WebSocket` is enough. Use real key and mouse
  events, check the page contents, and look at a screenshot.
- **Waiting:** poll for the expected result with a time limit instead of sleeping.
- **Agents:** do not launch real agents such as `claude`. Use a harmless custom command.
- **Clean up:** close terminals opened by the test with `DELETE /api/term?id=<id>` before
  stopping Sparky, and stop only processes the test started.
- **Native window:** `-serve` does not cover the WebView2 window itself (its title, opening
  links externally). Mark those checks `MANUAL`.

# Part 3: Results (Claude fills this in)

## Checks

| Item | How it was checked | What happened | Result |
|---|---|---|---|
| B1 | | | NOT RUN |

Result is one of `PASS`, `FAIL`, `MANUAL`, `NOT RUN`.

- `go vet ./...`: NOT RUN
- `go test ./...`: NOT RUN

## Decisions

<!-- Gaps in Part 1 and what was chosen. -->

## Files changed

## Left for you

<!-- Manual checks with steps, open questions, known problems. -->
