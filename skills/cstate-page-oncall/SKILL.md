---
name: cstate-page-oncall
description: Page the person who is on call through cState (push, email and phone, with escalation). Use when production is broken or at risk and a human must act now, such as an outage you cannot fix safely, data loss, a security problem or a failed deploy.
---

# Page the person on call with cState

`cstate page` triggers a real on-call page. It uses the team's on-call schedule, routes and escalation. A page can wake a person up.

## When to use

- Production is down or degrading and you cannot fix it safely alone.
- You see data loss, a security problem or leaked credentials.
- A deploy or migration failed and the next step is risky.
- The user told you to page someone.

Do not page for routine questions or approvals. Use the `cstate-ask-approval` skill for those. Check `cstate status` first when you are not sure that something is wrong.

## Commands

Run `cstate status` first. With `Mode: dry run`, the page is recorded and **nobody is notified**. Tell the user that, so they can reach the person another way.

```sh
cstate page "Checkout API returns 500 after deploy 4f2c1a" --detail "Started 14:02 UTC. Rolled back once, errors continue. Need a decision on the database migration." --agent "Claude Code"
```

- The title (up to 200 characters) says what is wrong. The on-call person reads it on a lock screen.
- `--detail` (up to 4000 characters) says what you saw, what you tried and what you need.
- `--json` prints the page object: `{"page": {"id", "title", "status", "recipients", ...}}`.

The command prints the page id, its status and the recipients. An empty recipient list means nobody is on call right now; tell the user at once.

## Exit codes

| Exit code | Meaning | What you do |
| --- | --- | --- |
| 0 | The page was triggered | Tell the user who was paged (in dry run: that nobody was notified). Keep the system safe and wait. |
| 1 | Error: no configuration, server unreachable, no paging route (HTTP 409), bad token | The page did not go out. Tell the user now, with the error text. |

## Rules

- Page once for one problem. Do not send a second page to get a faster answer.
- A page is not an approval. After you page, do not take a risky action until a human tells you to.
- A denial is final; do not retry or work around it. Never page someone to reverse a denied ask.
- Put no secrets, tokens or personal data in the title or detail.
