---
name: cstate-security
description: Read security findings from the team's cState MonitorBot, start a scan, and fix a finding with the team's steps. Use when the user mentions a security finding, an advisory, a vulnerable package, a leaked secret or a finding id, and before you say that a repository has no open findings.
---

# cState Security from the command line

`cstate security` reads findings from the team's MonitorBot: advisories in packages, secrets, code patterns and, when the owner turned AI on, vulnerabilities that a model confirmed. Reading changes nothing.

## When to use

- The user gives a finding id (`fnd-...`) or says "fix this security finding".
- The user asks what is open in a repository, or asks about a vulnerable package.
- Before you tell the user that a repository has no open findings: read the real list.

## Setup check

The CLI reads `CSTATE_URL` and `CSTATE_TOKEN`. The token needs the `security` scope. Starting scans and getting a fix diff also need `admin`. If a command exits 1 with "not allowed", tell the user which scope is missing. Do not look for another token.

## Read

```sh
cstate security status
cstate security findings --severity high
cstate security findings show fnd-1a2b3c4d5e6f
cstate security deps --repo api
```

- `findings` lists open findings, worst first. `unconfirmed` means a model suspected the problem and could not confirm it.
- `findings show` prints where the problem is, the code, the trace, why it was confirmed, reachability and the history.
- Reachability `not used` means the code does not seem to use the package. The finding stays open. Say so, and do not call it fixed.
- Add `--json` to read exact fields. In the MCP server use `cstate_security_status`, `cstate_security_findings` and `cstate_security_finding`.

## Fix a finding

1. Run `cstate security findings agent <id>`. It prints the task and the team's steps.
2. If the server has the skill `fix-security-finding`, load it with `cstate skills show fix-security-finding` and follow it. It is the team's version of the same steps.
3. Open the file. Confirm the problem is still there. If the code changed, say so and stop.
4. Make the smallest change that removes the problem. Run the project's own check. Report the result as it is.
5. `cstate security findings fix <id>` prints a suggested diff on stdout. It costs a little on the owner's AI key, so use it only when the user asks. Review the diff before `git apply`.

## Scans

```sh
cstate security scan api --estimate          # cost estimate; starts nothing
cstate security scan api --kind advisory --wait    # re-check packages; no AI, no cost
```

- A `full` scan fetches the code and can use the owner's AI key within the budget caps. Start one only when the user asks.
- `--batch` is half price and results take up to 24 hours. Do not wait for it in a task. Check later with `cstate security scan show <id>`.
- `--wait` exits 0 done, 1 partial, 2 failed, 3 still running at `--timeout`.

## Exit codes

| Exit code | Meaning |
| --- | --- |
| 0 | The command worked |
| 1 | Error (no configuration, server unreachable, token not allowed, not found), or with `scan --wait` a partial scan |
| 2 | With `scan --wait` or `ci`: the scan failed |
| 3 | With `scan --wait` or `ci`: still running at `--timeout` |

## Rules

- Do not dismiss or snooze a finding yourself. A person decides that. Run `findings dismiss` or `findings snooze` only when the user tells you to, with the reason they gave. Use the `cstate-ask-approval` skill when unsure.
- A secret in the code is not safe after you remove it. Tell the owner to revoke it at the provider.
- Never print a token or key. Secrets in excerpts are masked; keep them masked.
- Do not run `repos delete`, `providers delete` or `budget set` unless the user tells you to.
- A finding list is information, not a clean bill of health. Never write that a repository is secure.
