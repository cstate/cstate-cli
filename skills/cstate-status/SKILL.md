---
name: cstate-status
description: Read the cState MonitorBot status summary from the command line, including live or dry-run mode, the last monitor run and failed checks. Use before a risky action to see if production is already unhealthy, after a deploy to confirm that checks still pass, and when the user asks about service health.
---

# Read cState status

`cstate status` reads the summary from the team's MonitorBot. It changes nothing.

## When to use

- Before a deploy, migration or other risky action: do not add risk when checks already fail.
- After a deploy: confirm that the last run has no failed checks.
- When the user asks "is anything down?".

## Commands

```sh
cstate status
cstate status --json
cstate asks --all
```

`cstate status` prints:

```text
cState MonitorBot API 1.1
Signed in as: Claude Code (agent)
Mode: live
Checks: idle
Last run: 2026-12-01T10:00:00.000Z, 12 checked, 1 failed, 0 skipped
Failed: checkout-api
```

- `Mode: dry run` means MonitorBot publishes nothing and delivers no pages.
- `Failed:` lists the monitor ids that failed in the last run.
- `--json` prints the raw `/v1/status` object: `apiVersion`, `dryRun`, `running`, `lastRun` (`checked`, `failed`, `skipped`), `principal`, `capabilities`.
- `cstate asks --all` lists your asks and their state.

## Exit codes

| Exit code | Meaning |
| --- | --- |
| 0 | The status was read. Read the text; exit 0 does not mean "healthy". |
| 1 | Error: no configuration (`CSTATE_URL`, `CSTATE_TOKEN`), server unreachable or bad token. The health is unknown. |

## Rules

- Status is information, not permission. A healthy status does not replace an approval; use the `cstate-ask-approval` skill before a risky action.
- When checks fail and a human must act now, use the `cstate-page-oncall` skill.
- A denial is final; do not retry or work around it. A good status never overrides a denied ask.
