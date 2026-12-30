# Changelog

## Unreleased

- `cstate disconnect` also takes the name of an agent that you started with `cstate mcp --agent "Fixer 1"`, and `cstate connect "Fixer 1"` gives its access back. `cstate connect` lists these agents too.
- The server script also reads the state of services, Supervisor and its programs, three PHP settings and the size of memory and swap. MonitorBot makes alerts from them.
- `cstate security servers` shows what should run and does not.
- The list of findings names the server, host or supplier of a finding.
- `cstate security findings snooze` takes `--hours`, a date with a time in `--until`, and `--until-fixed`. An older MonitorBot refuses `--until-fixed`.
- `cstate mcp` has the new tool `cstate_security_finding_snooze`.

## 2.2.0 — 2026-12-28

- Added `cstate connect` and `cstate disconnect`: they add cState to Claude Code, Codex, OpenCode, Claude or Cursor, and take it away. Each app gets its own access, and `--dry-run` shows the change first.
- `cstate mcp` works with the monitors on this computer and has 30 tools. A server adds six for Security. It also reads your prompts, changes monitors and prepares posts. A post waits until you approve it. The names of the 15 earlier tools stay the same.
- Monitors can have the type `mcp`, for an MCP server that AI apps use.
- The server script also lists new programs and scripts in a temporary folder that have no right to run.

## 2.1.1 — 2026-12-26

- Fixed: the runner no longer reports files in temporary folders that nobody can run. With MonitorBot 1.1.0 they caused false alerts about new programs.

## 2.1.0 — 2026-12-26

- Added `cstate vendor add github`: your own check next to the status page of a vendor. `vendor draft` writes the post, `vendor export` gives the outages of a month as CSV.
- Added `cstate quiet shop --for 30m -- ./update.sh`. No alerts and no posts while you work. It ends with the command, and says what is still down.
- `cstate incident create` and `update` take `--broken`, `--works`, `--workaround`, `--next-update`, `--started` and `--impact "API=down"`.
- Added `cstate care`: certificates, domains, bills, backups and your own dates, sorted by date. `cstate how --write` writes `docs/how-it-runs.md` for a project. Agents read both through the MCP server.
- Added `cstate night`: `ready`, `start`, `report`, `answer`, `stop`, `resume` and `back`. An agent works while you sleep. It stops at your spend cap or when it goes in circles, and every step has a checkpoint in Git.
- Added `cstate job <url> -- <command>`. It runs a job and tells its monitor how long it ran, how much it made and its last lines. `--login` only tests a login that the job needs.
- The runner finds the cause of a failed check, and applies only the change that a person approved.
- The license is now MPL-2.0. If you pass on a changed version, you share the files that you changed. Versions up to 2.0.0 keep the MIT License.
- Added `cstate runner add-server <name> [ssh]`. It looks at a server over SSH once, then adds it to the runner, which looks again every 15 minutes. It changes nothing on the server.
- `cstate runner service install` works while an older runner still stops, and the service keeps `CSTATE_RUNNER_HOME` and `CSTATE_RUNNER_CACHE`.
- Added `cstate oncall`: who is on call now, the next shifts, open pages and cover requests. `ack` and `resolve` change a page. `cover request`, `accept`, `decline` and `withdraw` handle covers. `decline` and `withdraw` run only when the server reports `capabilities.coverDecline`.
- Added `--monitorbot` to `cstate monitor`. With it, `list`, `show`, `add`, `edit`, `pause`, `resume`, `run`, `archive` and `uptime` use the monitors of your MonitorBot server. Without it, `cstate monitor` still uses this computer.
- Added `cstate incident`: `list`, `show`, `create`, `update` and `resolve` through the server. `cstate create` still writes local Hugo files.
- Added `cstate alerts`: list, `ack` and `done` for the alerts in the cState inbox of your team.
- Added `cstate ask answer <id> --approve|--deny --note <text>`. `cstate answer` stays. A note is now checked: 1 to 1000 characters. The answer prints the note.
- Added `cstate monitor`, `cstate locations` and `cstate join`. They watch websites, ports and jobs from this computer or a server, with the same monitors as the Mac app. `cstate monitor backup` chooses the computers that take over.
- Added `cstate health`: `init`, `check`, `start`, `helper` and `service install|remove`. It watches PHP-FPM workers, Node and Rust apps and Laravel queues on a server, and sends an alert when one is slow, stuck or gone.
- `cstate skills search` and `cstate_search_skills` give an install command only for skills from official makers on skills.sh, and for skills that are text only and offline. Other catalogue skills have `install: null`. Fake skills with malware are listed there. Each catalogue result has `official` and `textOnly`.
- `cstate skills add <owner/repo/skill>` installs one catalogue skill. For a maker that is not official, it checks the files at one commit and installs that commit.
- Added `cstate runner`: `init`, `add`, `check`, `start`, `status`, `try` and `service install|remove`. It lets MonitorBot start agents, package updates, named commands and security tests on your Mac or server. Everything it may do is in one file, `~/.config/cstate/runner.yml`.
- Agents: opencode, Claude Code, Codex and any program that you name with `run`. opencode comes first. Local models work.
- Checks and agents in the sandbox cannot reach the sockets of other programs. On Linux they also have no root rights when the runner runs as root.
- The runner service starts again by itself when `cstate` was updated and no job is at work. It keeps working after an upgrade of Node with Homebrew.
- The server collector also reports the key exchanges of SSH, so MonitorBot can check for the post-quantum one.
- `cstate runner status --json` prints one JSON object. The Mac app uses it.
- `cstate --version` and the MCP server now report the real version. They said 1.0.0 before.
- Added `cstate security responses`, `updates`, `servers`, `surface`, `news`, `suppliers` and `tests`.

## 2.0.0 — 2026-12-20

First npm release of the v7 CLI. It needs a cState v7 site and replaces the 1.0.0 package of December 2024. It holds everything listed under Unreleased below.

## Unreleased skills catalogue — 2026-12-19

- Added `cstate skills search <words>`. It searches the skills.sh catalogue and, with `CSTATE_URL` and `CSTATE_TOKEN`, the skills of the server. `--json` gives an install command for each result.
- `cstate mcp` now has thirteen tools: added `cstate_search_skills`.
- Added the internal `cstate _skills-helper` for the cState Mac app. It installs, removes, checks and updates agent skills with the `skills` package, a new dependency pinned at 1.11.0. It needs Node.js 22.20 or later; the public commands still run on Node.js 20. Telemetry to skills.sh is off unless a request turns it on.
- The bundled skills moved to `cstate/cstate-ai-skills` (`npx skills add cstate/cstate-ai-skills`). `skills/` now holds only a README that points there. It is removed in the next release.

## Unreleased security — 2026-12-15

- Added `cstate security` for MonitorBot's `/v1/security` routes: `status`, `repos` (`add`, `edit`, `delete`), `scan` (`--estimate`, `--batch`, `--wait`, `show`, `stop`), `scans`, `findings` (`show`, `dismiss`, `snooze`, `reopen`, `fix`, `agent`, `fix-pr`), `deps`, `providers`, `budget`, `sarif import|export`, `sbom export` and `ci`.
- `cstate security ci` scans, waits, prints a summary and exits 1 when findings at or above `--fail-on` stay open. README has a GitHub Actions and a GitLab CI example.
- Tokens and API keys for repositories and providers come from an environment variable or stdin; a value on the command line prints a warning.
- `cstate mcp` now has twelve tools: added `cstate_security_status`, `cstate_security_findings`, `cstate_security_finding`, `cstate_security_scan_start`, `cstate_security_finding_dismiss` and `cstate_security_finding_fix_diff`.
- Added the bundled skill `cstate-security`.

## Unreleased agent skills — 2026-12-12

- Added `cstate skills` (`list`, `show <slug>`, `pull <slug>|--all`, `push <folder>`, `rm <slug>`) for the agent skills that a MonitorBot server holds. `pull` writes to `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`, the project (`--project`) or a directory (`--to`), and does not overwrite other local content without `--force`.
- `cstate mcp` now has six tools: added `cstate_list_skills` and `cstate_get_skill`.
- Added the bundled skill `cstate-skills`.

## Unreleased v7 source — 2026-10-30

- Added `cstate validate --input file|- --site directory`: preview JSON/Markdown/path without creating content.
- Added checked offline agent drafts and all-nine-kind authoring fixtures; actual publication stays an explicit separate action.
- Added separate audience builds filtering public records, components, metrics and classified assets before Hugo. Existing source is left intact; hosting still enforces access.
- Added explicit npm runtime file list and clean-package verification. Existing 1.0.0 source identifier is retained; no npm version was published.
