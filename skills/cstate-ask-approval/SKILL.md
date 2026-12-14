---
name: cstate-ask-approval
description: Ask a human for approval through cState and wait for the answer on their phone or Mac. Use before any destructive, irreversible or production action, such as deleting data, force-pushing, pushing to a protected branch, deploying, running a migration or changing infrastructure, and whenever the user says to get approval first.
---

# Ask a human for approval with cState

The `cstate` CLI sends an ask to the cState app. A human approves or denies it. You wait for the answer and obey it.

## When to use

- Before a destructive or irreversible action: delete data, drop a table, `rm -rf`, rewrite Git history, force-push.
- Before a production action: deploy, release, run a migration, change infrastructure, DNS or secrets.
- Before an action that costs money or sends messages to customers.
- When the user or the project rules say "ask first".

Do not use it for read-only work or for edits the user already asked for in this session.

## Setup check

The CLI reads `CSTATE_URL` and `CSTATE_TOKEN` from the environment. The token has the `agent` role. If either is missing, the command exits 1 with a message. Tell the user; do not continue with the action.

## Commands

Ask and wait (default wait: 600 seconds):

```sh
cstate ask "git push origin main (3 commits)" --detail "git push origin main (3 commits, see git log origin/main..HEAD)" --agent "Claude Code" --wait
```

- **The cState apps show only the title, the agent and the device. They do not show `--detail`.** Put what decides the answer in the title: the exact command, or the action and its target (up to 200 characters). If it does not fit, show the full text in the chat before you ask.
- Add the longer context in `--detail` (up to 4000 characters). `cstate asks --json` and the server API show it.
- The apps alert for a new ask only while they run, so also tell the user in the chat that an ask waits, with its title.
- `--wait 120` sets the wait in seconds. `--kind question` marks an ask that needs a decision, not a yes/no on an action.
- `--json` prints `{"decision": "approved|denied|expired|timeout", "note": ..., "ask": {...}}`.

Check earlier asks: `cstate asks --all` (add `--json` for the full objects).

## Exit codes

| Exit code | Meaning | What you do |
| --- | --- | --- |
| 0 | Approved | Do exactly the action you described. Read the note first; it can hold a condition. |
| 2 | Denied | Do not do the action. Tell the user it was denied and give the note. |
| 3 | Expired, or no answer in time | Do not do the action. Tell the user nobody answered. |
| 1 | Error: no configuration, server unreachable, bad token | Do not do the action. Report the error. |

The command prints `Note: ...` when the human wrote one. Follow it.

## Rules

- A denial is final; do not retry or work around it. Do not ask again with other words, split the action into smaller steps, or reach the same result with another tool.
- Only exit code 0 is an approval. Every other result means "do not act".
- An approval covers the action in the title and detail, nothing more. A new action needs a new ask.
- Never answer your own ask. `cstate answer` is for humans.
