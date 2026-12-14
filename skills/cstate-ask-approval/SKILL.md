---
name: cstate-ask-approval
description: Ask a human for approval through cState (on their phone with the preview app, or with the CLI) and wait for the answer. Use before any destructive, irreversible or production action, such as deleting data, force-pushing, pushing to a protected branch, deploying, running a migration or changing infrastructure, and whenever the user says to get approval first.
---

# Ask a human for approval with cState

The `cstate` CLI sends an ask to the cState Monitor server. A human approves or denies it. You wait for the answer and obey it.

The human answers in the cState iPhone or Mac app (preview builds only; the Mac app posts no alerts), or on their own machine with their own token: `cstate answer <id> approve|deny`.

## When to use

- Before a destructive or irreversible action: delete data, drop a table, `rm -rf`, rewrite Git history, force-push.
- Before a production action: deploy, release, run a migration, change infrastructure, DNS or secrets.
- Before an action that costs money or sends messages to customers.
- When the user or the project rules say "ask first".

Do not use it for read-only work or for edits the user already asked for in this session.

## Setup check

The CLI reads `CSTATE_URL` and `CSTATE_TOKEN` from the environment. If either is missing, the command exits 1 with a message. Tell the user; do not continue with the action.

Run `cstate status` before the first ask. It must show the role `(agent)`. A token with another role, such as the one `monitorbot init` creates, can answer its own asks. In that case, ask the user for an `agent` token and do not do the action until they approve it.

## Commands

Ask and wait (default wait: 600 seconds):

```sh
cstate ask "git push origin main (3 commits)" --detail "git push origin main (3 commits, see git log origin/main..HEAD)" --agent "Claude Code" --wait
```

- **The cState apps show the title and `--detail` in full, above Approve and Deny.** Put the action and its target in the title (up to 200 characters). Put the exact command in `--detail` if it does not fit. An older app build shows only the title.
- Add the longer context in `--detail` (up to 4000 characters). `cstate asks --json` and the server API show it too.
- A phone alert offers Approve only for a title of up to 100 characters, on one line, with no `--detail`. Otherwise the person opens the app to approve.
- The apps alert for a new ask only while they run, so also tell the user in the chat that an ask waits, with its title.
- Your shell tool can stop a command before 600 seconds pass (often after 120). Set the tool timeout above the wait, or run the command in the background. A stopped command is not an approval.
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
