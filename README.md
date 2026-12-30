# Command Line Tool for cState Status Page

A CLI tool to help you create and manage content for your [cState](https://cstate.dev/) status page.

## Requirements

This checkout targets cState v7 and needs Node.js 20 or later. Install Hugo separately and keep it on `PATH`; Hugo 0.158.0 or later is required by the v7 theme. The CLI does not publish content automatically.

The `skills` dependency needs Node.js 22.20 or later. Only the internal skills helper loads it (see [`cstate skills`](#cstate-skills)). Every public command still runs on Node.js 20.

## Installation

The Mac app and the cState Monitor installer for Linux include this command. You can also install `cstate-cli` globally using npm:

```bash
npm install -g cstate-cli
```

The direct version of the cState app for Mac brings the same command: open **AI → Automation → Runner** and press **Install**.

Or, you can use it directly with `npx`:

```bash
npx cstate-cli <command>
```

## Usage

### `cstate`

The main help command for `cstate-cli`.

### `cstate create`

Creates a new incident, informational post, or v7 operational record.

**Example:**

```bash
cstate create
```

This will guide you through an interactive prompt. Existing documents are protected: if the UTC date and title slug match an existing filename, creation fails with exit code 1 and keeps that file intact. Choose a different title or edit the existing file. `draft` uses the same protection, including concurrent writes.

Incidents still write to `content/issues`. v7 records write to their matching sections, such as `content/experiments`, `content/release-notes`, `content/evals`, or `content/agent-runs`.

Experiment records use `recordType: experiment` and `recordKind: experiment`. The CLI also asks whether an experiment should use `severity: notice` for component-level notice placement, whether it should set `pin: true` for the homepage announcement band, and an optional `summary`. It never writes a frontmatter key named `kind`.

Incident creation asks when the issue started. For an already resolved incident, enter its historical start and resolution times; the CLI preserves both `date` and `resolvedWhen`, rejects a resolution before the start or in the future, and retains the incident severity. Informational posts and operational records use the current publication time.

Local inputs use `YYYY-MM-DD HH:mm:ss` in the operator's system timezone. You can instead enter an ISO timestamp with `Z` or an explicit offset, for example `2026-05-09T10:00:00+03:00`. Output timestamps and filename dates use UTC. Invalid dates and local times skipped by daylight-saving changes are rejected; use an explicit offset for repeated autumn times. Maintenance end times must be at or after their start times and are written with explicit UTC offsets in the draft body.

### `cstate draft`

Creates a new post from a pre-defined template.

**Example:**

```bash
cstate draft
```

This will ask you to choose a template and then guide you through an interactive prompt.

**Available Templates:**

*   `Incident Post`
*   `Maintenance`
*   `Postmortem`
*   `Experiment`
*   `Release Note`
*   `Changelog Entry`
*   `Roadmap Update`
*   `Eval Report`
*   `Agent Run`
*   `Decision Record`
*   `Research Note`

Experiment drafts now use `content/experiments` with `recordType: experiment`, `recordKind: experiment`, `state`, `severity`, `pin`, `affected`, and optional `summary` frontmatter instead of incident-shaped informational posts.

### `cstate dev`

Runs the Hugo development server with the cState theme.

**Example:**

```bash
cstate dev
```

This is useful for previewing the cState root repository `exampleSite` locally during development.

### `cstate serve`

Runs `hugo server`. Hugo flags and their separate values are passed through in order.

**Example:**

```bash
cstate serve --contentDir=exampleSite/content
```

### `cstate build`

Runs Hugo's root build command. Build and server failures propagate Hugo's nonzero exit code, including in CI. `dev` also propagates failures and accepts extra Hugo options.

Value-taking flags and an optional leading `--` are supported:

```bash
cstate build --baseURL https://status.example.com/status/ --destination public
cstate serve -- --bind 127.0.0.1 --port 1313
```

The leading separator belongs to the CLI and is consumed. A later `--` is forwarded to Hugo. Titles and summaries preserve literal dollar replacement sequences, including dollar-plus-ampersand, apostrophe, and backtick.

**Example:**

```bash
cstate build
```

## Agent paging: approvals from the cState app

An AI coding agent asks a human for approval, the human answers in the cState iPhone or Mac app, and the agent gets the answer. The commands talk to a MonitorBot backend (see its `docs/response-v7.md`, section "Agent asks and pages").

Configuration comes from the environment, or from `--url` and `--token` on each command. Flags win. There is no config file.

```sh
export CSTATE_URL=https://status-api.example.com   # HTTP is accepted only for localhost
export CSTATE_TOKEN=<MonitorBot token with the agent role>
export CSTATE_AGENT="Claude Code"                  # optional default for --agent
```

### `cstate ask`

```sh
cstate ask "Push to main" --detail "git push origin main" --agent "Claude Code" --wait
```

Options: `--detail <text>`, `--agent <name>`, `--kind approval|question`, `--wait [seconds]` (default 600), `--expires <seconds>`, `--json`. Put the title before `--wait`, or give `--wait` a number.

Without `--wait` the command creates the ask, prints its id and exits 0. With `--wait` it long-polls until a human answers and prints the note, if any.

| Exit code | Meaning |
| --- | --- |
| 0 | Approved |
| 2 | Denied |
| 3 | Expired, or no answer in the wait time |
| 1 | Error: missing configuration, server unreachable, rejected request |

With `--wait`, the ask expires on the server after the wait time, so a late answer cannot approve an action that nobody waits for. `--expires` sets another lifetime (maximum 86400 seconds).

### `cstate asks`, `cstate answer`, `cstate page`, `cstate status`

```sh
cstate asks [--all] [--json]                     # pending asks; an agent token sees only its own
cstate ask answer <id> --approve|--deny [--note <text>]  # for humans; needs a responder token
cstate answer <id> approve|deny [--note <text>]  # the older form of the same answer
cstate page "Checkout API is down" [--detail <text>] [--agent <name>] [--json]
cstate status [--json]
```

`cstate page` pages the person on call through MonitorBot's on-call routes. `cstate status` prints the mode (live or dry run), the last monitor run and failed checks.

The note of an answer is 1 to 1000 characters. The agent gets it with the decision. An ask with the title `answer` must use `cstate ask --wait answer`, because `cstate ask answer` answers an ask.

### `cstate skills`

A MonitorBot server holds the agent skills of its environment: runbooks for these servers and these monitors. A skill is a folder with a `SKILL.md` at its root (YAML frontmatter with `name` and `description`, then instructions) and optional text files. See MonitorBot's `docs/response-v7.md`, section "Agent skills".

```sh
cstate skills [--json]                    # same as: cstate skills list
cstate skills search <words> [--limit <n>] [--json]   # skills.sh catalogue and the server
cstate skills show <slug> [--json]        # prints SKILL.md; --json prints every file
cstate skills pull <slug> [--to claude|codex|agents|<dir>] [--project] [--force] [--json]
cstate skills pull --all [--to ...]
cstate skills push <folder> [--slug <slug>] [--json]
cstate skills rm <slug> [--json]
```

`cstate skills` prints one line for each skill: slug, name, category, systems (`any system` when the skill is for every system) and the first 12 characters of the checksum. Every token can list, show and pull, including the `agent` role. `push` and `rm` need an owner token (or a token with the `control` scope).

`pull` writes the skill folder to one of these places:

| `--to` | Folder | With `--project` |
| --- | --- | --- |
| `claude` (default) | `~/.claude/skills/<slug>` | `./.claude/skills/<slug>` |
| `codex` | `~/.codex/skills/<slug>` | `./.codex/skills/<slug>` |
| `agents` | `~/.agents/skills/<slug>` | `./.agents/skills/<slug>` |
| a directory | `<dir>/<slug>` | not accepted |

- `pull` checks every file path and the checksum of the server answer before it writes.
- When the local folder holds the same files, `pull` writes nothing and reports that the folder is up to date. Hidden local files do not count.
- When the local folder holds other content, `pull` writes nothing for that skill and exits 1. `--force` replaces the whole folder.
- `push` uploads the folder with `PUT /v1/skills/<slug>` and replaces the skill on the server. The slug is the folder name unless you give `--slug`. Hidden files and folders are left out. Limits: 1 to 40 UTF-8 text files, 256 KB for each file, 1 MB in total, at most 4 path levels, no symlinks.

`search` looks in two places: the public [skills.sh](https://skills.sh) catalogue, and the skills of the server when `CSTATE_URL` and `CSTATE_TOKEN` (or `--url` and `--token`) are set. A server skill matches when every word is in its slug, name, description, category or systems.

```text
server  db-failover  db-failover  incident  db
skills.sh  supabase/agent-skills/supabase-postgres-best-practices  supabase-postgres-best-practices  525507 installs  official
```

- A server line is: `server`, slug, name, category, systems. A catalogue line is: `skills.sh`, the catalogue id (`owner/repo/skill`), name, installs, and `official`, `text only` or `not installable`.
- `--limit` sets the results from each place: 1 to 50, default 10.
- `--json` prints `{"query", "skills", "errors"}`. `install` is `cstate skills pull <slug>`, `npx skills add <owner/repo> --skill <skill>` for a skill from an official maker, or `cstate skills add <owner/repo/skill>` for a skill that is text only and offline. For every other catalogue skill `install` is `null`, because fake skills with malware are listed on skills.sh.
- When one place fails, the other still answers and the failure goes to stderr. The exit code is 1 only when nothing was found and a place failed.
- The query is sent to skills.sh. A catalogue skill is third-party text and scripts: read it before you install it.

`cstate skills add <owner/repo/skill>` installs one catalogue skill for Claude Code, or with `--to codex` or `--to agents` in `~/.agents/skills`. It needs git and Node.js 22.20 or later.

- A skill from an official maker installs as with `npx skills add`.
- Every other skill must be text only and offline: only Markdown, text, CSV and YAML files, no hidden or encoded text, no links, and no commands that download or install something. The command checks the files at one commit and installs that commit, so `npx skills update` does not change them later. If the check fails, it writes nothing, names the reasons and exits 1.
- The check finds what is written plainly. It cannot tell if the instructions are good, so read the skill first.

`cstate _skills-helper` is internal and hidden from help. The cState Mac app uses it to install, remove, check and update skills with the `skills` package (pinned at 1.11.0). It reads one JSON request on stdin and writes one JSON result. It turns telemetry to skills.sh off unless a request turns it on. Its request shape can change with the app.

### `cstate connect`

```sh
cstate connect                        # the AI apps on this computer, and which ones are connected
cstate connect claude-code --dry-run  # shows the change, does nothing
cstate connect claude-code            # claude-code, codex, opencode, claude or cursor
cstate disconnect claude-code
cstate disconnect "Fixer 1"           # an agent that you named with --agent
```

`connect` adds `cstate mcp` to the settings of the app. The settings hold only the name of the app, never a token. The cState engine on this computer gives each app its own access. `disconnect` removes the entry and ends that access at once. It also takes the name of any agent that `cstate connect` lists. To give an agent its access back, run `cstate connect "Fixer 1"`. If the app has another server with the name `cstate`, add `--replace`.

### `cstate mcp`

A stdio [MCP](https://modelcontextprotocol.io) server. It works with the cState engine on this computer and then has 30 tools. With `CSTATE_URL` and `CSTATE_TOKEN` it works with a MonitorBot server and adds the seven Security tools. A tool that the server cannot do says so.

| Group | Tools |
| --- | --- |
| People | `cstate_ask_approval`, `cstate_ask_status`, `cstate_list_asks`, `cstate_page_oncall`, `cstate_alert_me` |
| Status | `cstate_status`, `cstate_monitors_list`, `cstate_monitor_get`, `cstate_incidents_list`, `cstate_incident_get`, `cstate_oncall_now`, `cstate_vendors_list`, `cstate_care`, `cstate_how_it_runs` |
| Monitors | `cstate_monitor_add`, `cstate_monitor_update`, `cstate_monitor_pause`, `cstate_monitor_resume`, `cstate_monitor_run`, `cstate_quiet_start`, `cstate_quiet_end` |
| Posts | `cstate_incident_preview`, `cstate_incident_propose`, `cstate_incident_update_propose` |
| Library | `cstate_prompts_search`, `cstate_prompt_get`, `cstate_prompt_save`, `cstate_list_skills`, `cstate_get_skill`, `cstate_search_skills` |
| Security | Seven `cstate_security_*` tools, see [Security](#security-findings-and-scans-from-monitorbot) |

Your prompts are also there as MCP prompts. The two `propose` tools publish nothing: the post waits until a person approves it in cState.

For a MonitorBot server, add it to `.mcp.json` of Claude Code:

```json
{
  "mcpServers": {
    "cstate": {
      "command": "cstate",
      "args": ["mcp"],
      "env": { "CSTATE_URL": "https://status-api.example.com", "CSTATE_TOKEN": "<agent token>" }
    }
  }
}
```

Keep a real token out of files that go to Git; `.mcp.json` accepts `${CSTATE_TOKEN}` from your shell environment.

### `cstate hook claude-code`

A [Claude Code hook](https://code.claude.com/docs/en/hooks) for the `PermissionRequest` event. When Claude Code is about to show a permission prompt, the hook creates an ask (title: tool and command, detail: the full tool input, agent "Claude Code", device: the host name) and waits for the answer.

- Approved: the tool call runs. The hook prints `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`.
- Denied: the tool call is refused and Claude reads the human's note. The hook prints `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"..."}}}`.
- No answer in time, expired ask, server unreachable or missing configuration: the hook prints nothing and exits 0, so Claude Code shows its normal permission prompt. The hook never allows a call without a human approval.

Add it to `~/.claude/settings.json` (all projects) or `.claude/settings.json` (one project). `CSTATE_URL` and `CSTATE_TOKEN` must be in the environment that starts Claude Code, or in the `env` block of the settings file.

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "cstate hook claude-code --match '^Bash .*(git push|rm -rf|deploy|migrate)' --wait 300",
            "timeout": 330
          }
        ]
      }
    ]
  }
}
```

`matcher` selects the tools (for example `Bash`, `Edit|Write`, `mcp__.*`). `--match <regex>` narrows further: it is tested against `<tool name> <command, file path, URL or input JSON>`, and a call that does not match goes straight to the normal prompt. `--wait <seconds>` is how long the hook waits (default 300); keep the hook `timeout` (seconds) a little higher. `--agent <name>` changes the name the human sees.

The hook also accepts the `PreToolUse` event and then answers with `permissionDecision` `allow` or `deny`. `PreToolUse` runs before every matching tool call, including calls that are already allowed, so use it only with a narrow `--match`.

### Agent skills

The cState agent skills teach an agent when and how to use these commands. They are in [cstate/cstate-ai-skills](https://github.com/cstate/cstate-ai-skills): `cstate-ask-approval`, `cstate-page-oncall`, `cstate-status`, `cstate-post-update`, `cstate-skills`, `cstate-security` and more. Install them with the `skills` command:

```sh
npx skills add cstate/cstate-ai-skills --skill cstate-ask-approval --skill cstate-page-oncall --skill cstate-status
```

Add `-g` for all projects and `-a claude-code` (or `codex`, `cursor`) for one agent. Each skill carries the rule that a denial is final: the agent does not retry or work around it.

The `skills/` folder of this repository holds only a README that points there. It is removed in the next release.

## Your cState Monitor server: on call, monitors, incidents and alerts

These commands do on your MonitorBot server what the apps and the web do. They use the same `CSTATE_URL` and `CSTATE_TOKEN`, or `--url` and `--token`. Every command has `--json`, which prints the server JSON unchanged. Times are in your time zone.

### `cstate oncall`

```sh
cstate oncall                                    # who is on call now, the next shifts, open pages and cover requests
cstate oncall ack <page> [--member <id>]         # the repeats and escalation stop
cstate oncall resolve <page>
cstate oncall cover request --member bob --start 2026-12-27T08:00 --end 2026-12-27T20:00 [--schedule <id>] [--by <id>]
cstate oncall cover accept <cover>
cstate oncall cover decline <cover>
cstate oncall cover withdraw <cover>             # your own request
```

A token of a person knows its on-call member. An owner token without a member names one with `--member` (ack) or `--by` (cover request). `--schedule` can stay out when the server has one schedule. Pages, covers and acknowledgements need a responder token.

`decline` and `withdraw` need a newer server. The command reads `capabilities.coverDecline` from `/v1/status` first. An older server gets a plain message and exit code 1, and nothing changes.

### `cstate monitor --monitorbot`

`cstate monitor` uses the monitors on this computer. Add `--monitorbot` anywhere before `--`, and the same command uses the monitors of your MonitorBot server:

```sh
cstate monitor --monitorbot list
cstate monitor --monitorbot show <id>
cstate monitor --monitorbot add https://example.com [--name <name>] [--every <seconds>] [--contains <text>] [--paused]
cstate monitor --monitorbot add db.example.com:5432            # tcp, from the address
cstate monitor --monitorbot add --type heartbeat --name "Nightly backup" --every 86400
cstate monitor --monitorbot add --input monitors.json          # one monitor, a list, or {"monitors": [...]}
cstate monitor --monitorbot edit <id> [new address] [--name] [--every] [--contains] [--input changes.json]
cstate monitor --monitorbot pause|resume|run|archive <id>
cstate monitor --monitorbot uptime <id> [--days 7]
```

- The address tells the type, as on this computer: a URL is `http`, `host:port` is `tcp`, no address is `heartbeat`. `--type` is one of `http`, `api`, `tcp`, `udp`, `ping`, `dns`, `ssl` and `heartbeat`. The id comes from the name; `--id` sets another.
- A new heartbeat gets a random secret. With a control token the command prints the signal address; without one, the Console shows it.
- `pause` and `resume` work as in the apps: `resume` also starts a monitor that was added paused.
- `archive` keeps the history and the incidents. The Console restores an archived monitor.
- Adding and changing monitors needs the monitors scope.

### `cstate incident`

```sh
cstate incident [--all]                          # open incidents; --all adds resolved ones
cstate incident show <id>
cstate incident create "Login fails" [--severity notice|disrupted|down] [--affected "API, Website"] [--body <text>] [--summary <text>] [--pin]
cstate incident update <id> "A fix is out." [--severity <level>] [--title <title>] [--affected <systems>]
cstate incident resolve <id> ["All good now."]
```

The server writes the post on the status page. `cstate create` still writes a Hugo file in this folder. An update adds a paragraph at the end of the post, as on the web. Each write sends its own `Idempotency-Key`, and `update` and `resolve` send the revision they read in `If-Match`. When someone changed the incident in between, the command stops and asks you to run it again. A server in dry run saves nothing, so `update` and `resolve` find only incidents of a live server. Writes need the write scope.

### `cstate alerts`

```sh
cstate alerts [--all]                            # open and acknowledged alerts; --all adds the ones that are done
cstate alerts ack <id>                           # the repeats and alarms stop; needs a responder token
cstate alerts done <id>                          # it leaves every inbox
```

Scripts send these alerts, for example `cstate health`.

## Runner: let MonitorBot do the work on your computer

`cstate runner` is a program on your Mac or your server. It asks MonitorBot for work and does it: update a package, let an agent fix a finding, run a command that you named, look at your servers over SSH, or run a security test. MonitorBot never connects to your computer, and it cannot send a command or a script. It can only name something that is in your runner file.

```bash
cstate runner init              # writes ~/.config/cstate/runner.yml; asks for the token from cState (Security, Setup)
cstate runner add ~/code/api    # adds a repository with the setup and the checks it finds
cstate runner check             # checks the file, the sandbox, the agents, git, the servers and the connection
cstate runner try api "Fix the typo in the README"    # one task, prints the difference, sends nothing
cstate runner start             # waits for work
cstate runner service install   # keeps it at work: LaunchAgent on a Mac, systemd user service on Linux
```

```yaml
url: https://status-api.example.com
agents:
  - id: opencode
    model: lmstudio/qwen3.5-27b     # a local model; leave it out for the default of opencode
  - claude
  - codex
  - id: my-agent                    # any program; it gets the task on stdin
    run: [my-agent, --file, "{task_file}"]
repos:
  api:
    url: git@github.com:acme/api.git
    deliver: [pr, push]             # patch is always allowed
    setup: npm ci --ignore-scripts
    checks: { test: npm test }
    protect: ["infra/**"]           # an agent may propose a change here, never send it
commands:
  close-site:
    phase: contain
    run: ssh {server} sudo /usr/local/bin/office-only on
    undo: ssh {server} sudo /usr/local/bin/office-only off
    params: { server: [web-1, web-2] }
servers:
  web-1: { ssh: web-1, every: 15 }
live_tests: [staging.example.com]
budget_usd: 5
```

A command can also cut off a supplier. This one blocks the app of a supplier in Microsoft 365, so nobody and nothing signs in through it, and lets it in again with **Undo**. Use it in a rule for "supplier breach". Your Azure sign-in stays on this computer.

```yaml
commands:
  block-app:
    title: Block a supplier's app in Microsoft 365
    phase: contain
    run: >-
      az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/servicePrincipals(appId='{app}')" --body '{"accountEnabled":false}'
    undo: >-
      az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/servicePrincipals(appId='{app}')" --body '{"accountEnabled":true}'
    params: { app: [00000000-0000-0000-0000-000000000000] }   # the application id in Entra
```

How it works:

- **A fresh copy.** Each job clones the repository into its own folder and deletes it after. Your own folder is not touched. The git folder is outside the copy, so an agent cannot change hooks or settings.
- **A sandbox.** Setup, checks and agents run inside `sandbox-exec` on a Mac or `bubblewrap` on Linux. They cannot read your home folder, except the folders of your tools, and they cannot reach the sockets of other programs, such as Docker or PostgreSQL. Checks reach only localhost, unless you set `network: true`. Codex uses its own sandbox, which can read other files on the computer and has no network. Ubuntu 24.04 blocks `bubblewrap` for users other than root: `cstate runner check` prints the commands that allow it.
- **Agents have no shell.** They read and edit files in the copy. The runner makes the commit, runs your checks and sends the change.
- **The next agent takes over.** The first agent in the file does the work. When it fails or goes quiet for 4 minutes (Codex 8, a local model 15), the next one starts from a clean copy. Work of a local model never moves to a model in the cloud.
- **The careful way wins.** The runner pushes only when every check passed. It opens a pull request when no check is set, when a check failed before the change too, or when an agent changed a test. A change to a build file such as `.github/workflows` is only shown. A change that holds a key or a token does not leave the computer.
- **Timed commands end by themselves.** The runner writes the end down before it starts the command. It ends at its time also when MonitorBot is away or the runner restarts.
- **An agent in a window** opens on this Mac only when the file allows it: `open: true` for a repository (it opens in that repository's `folder`), or `open: true` at the top for a server or a host. An admin approves each one, because the agent works in your own folder and its task holds text from scanners.
- **Live tests** reach only the hosts under `live_tests`, through the command `cstate-request` with a limit on the number of requests. The runner repeats each request itself. Only then is a finding confirmed. Read the rules of your model provider first: some allow live tests only after they verify you.

## Health: know when PHP, Node or Rust is slow or stuck

`cstate health` is a small program on your Linux server. It looks at your apps every 15 seconds and sends an [alert](https://cstate.app/docs/alerts/) when a problem lasts. It only looks. It does not restart or change anything.

```bash
cstate health init              # writes /etc/cstate/health.yml with the PHP pools of this server
cstate health init --key-stdin  # keeps the alert key; without a key, alerts go only to the log
cstate health check             # looks once and prints the numbers; add --send for a test alert
cstate health service install   # keeps it at work with systemd (as root)
```

```yaml
url: https://cloud.cstate.app     # or your own MonitorBot
name: web-1
every: 15
checks:
  shop: { php: /etc/php/8.4/fpm/pool.d/www.conf }
  api: { node: /run/api-health }
  search: { rust: /run/search-health }
  shop-jobs: { laravel: /srv/shop/storage/app/queue.json }
```

| Alert | When | Level |
| --- | --- | --- |
| Not running, does not answer, or blocked | 30 seconds | `critical` |
| Requests wait for a PHP worker | 30 seconds | `time-sensitive` |
| 80% of the PHP workers are busy (`busy`) | 3 minutes | `normal` |
| Node or Rust starts late on a request (`lag_ms`, 200) | 30 seconds | `time-sensitive` |
| Node or Rust is 80% busy (`busy`) | 3 minutes | `normal` |
| The Node heap is 90% full (`memory`) | 3 minutes | `time-sensitive` |
| A Laravel job waits for 10 minutes (`wait_minutes`) | 1 minute | `time-sensitive` |
| The Laravel scheduler does not run | 5 minutes | `time-sensitive` |
| cState cannot read the numbers | 5 minutes | `normal` |

The word in brackets is the setting for that limit, for example `shop: { php: /etc/…, busy: 90 }`. An alert ends by itself after two quiet minutes.

**PHP.** Turn on the status page of the pool on a socket of its own, then reload PHP-FPM. Do not send this path through nginx. If a file holds more than one pool, add `pool: name`.

```ini
pm.status_path = /fpm-status
pm.status_listen = /run/php/www-status.sock
```

PHP-FPM does not count waiting requests on a file socket. On Linux, cState reads that number with `ss` (package iproute2).

**Node.** Copy the helper into the app and start the app with it. It has no dependencies and needs Node.js 20.

```bash
cstate health helper node > cstate-health.mjs
CSTATE_HEALTH=/run/api-health node --import ./cstate-health.mjs server.js
```

**Rust.** Copy the helper to `src/cstate_health.rs` and call `cstate_health::start()` inside the Tokio runtime. It needs only `tokio`.

```bash
cstate health helper rust > src/cstate_health.rs
```

The app must be able to write in its folder. With systemd, `RuntimeDirectory=api-health` makes `/run/api-health`. Use one folder for each app. Many processes of one app can share it.

**Laravel jobs.** Add this line to `routes/console.php`, with the names of your queues. It needs a Laravel version whose `queue:monitor` has `--json`.

```php
Schedule::command('queue:monitor default,mail --json')->everyMinute()->sendOutputTo(storage_path('app/queue.json'));
```

An alert holds the name of the server and the check, and numbers. It never holds addresses of pages or data of your visitors. When the whole server is off, this program is off too. Add a web check in MonitorBot for that.

## Security: findings and scans from MonitorBot

`cstate security` talks to the security module of MonitorBot (see its `docs/security-v7.md`). MonitorBot watches your code repositories. It reports advisories in packages, secrets, known bad code patterns and, with your own AI key, vulnerabilities that a model confirmed. Turn the module on with `MONITORBOT_SECURITY_ENABLED=true`.

It uses the same connection as the other commands: `CSTATE_URL` and `CSTATE_TOKEN`, or `--url` and `--token`. The token needs the `security` scope to read. Starting scans and changing repositories, providers or budgets also needs `admin`. A token with `security` and `ci` can import SARIF but cannot start a scan.

```sh
cstate security status                      # open findings by severity, last scan, spend this month, AI on or off
cstate security responses                   # what cState did or wants to do; also: show | approve | deny | stop | retry | undo
cstate security updates                     # package updates; also: run <repo> | auto <repo> on
cstate security servers                     # software and open ports of your servers; also: show | add | remove
cstate security surface                     # your hosts on the internet; also: domains | add | verify | scan
cstate security news                        # security news about what you use; also: suppliers
cstate security tests                       # security tests by an agent; also: start | show | stop | checks
cstate security repos                       # list; also: repos add | edit | delete
cstate security scan api --wait             # scan and follow it
cstate security findings --severity high    # open findings, worst first
cstate security findings show fnd-1a2b3c    # where, trace, why it was confirmed, reachability, history
cstate security findings fix fnd-1a2b3c | git apply
```

### Commands

| Command | What it does |
| --- | --- |
| `status` | Overview: open counts, last scan, spend, AI on or off |
| `repos`, `repos add <url>`, `repos edit <repo>`, `repos delete <repo>` | Manage repositories. A `<repo>` is the id or the name |
| `scan <repo>`, `scans`, `scan show <id>`, `scan stop <id>` | Start, list, read and stop scans |
| `findings`, `findings show <id>` | List and read findings |
| `findings dismiss <id> --reason ...` | Quiet for good, also when the problem comes back |
| `findings snooze <id> --hours N\|--days N\|--until DATE\|--until-fixed` | Quiet for a time, or until the problem is fixed |
| `findings reopen <id>` | Open a dismissed or snoozed finding again |
| `findings fix <id>`, `findings agent <id>`, `findings fix-pr <id>` | Fix diff, hand-off prompt for a coding agent, fix pull request |
| `deps [--repo] [--updates]` | Advisories in risk order with reachability, KEV and EPSS marks, then updates |
| `providers`, `providers add <kind>`, `providers test <id>`, `providers delete <id>` | AI providers (your own key) |
| `budget`, `budget set` | The three spend caps and the alert rules |
| `sarif import <repo> FILE\|-`, `sarif export <repo>`, `sbom export <repo>` | SARIF 2.1.0 in and out, CycloneDX SBOM out |
| `ci` | One command for a CI job (see below) |

Run `cstate security <command> --help` for the options.

### Output and exit codes

- Text by default, in aligned columns. Color shows only on a terminal and only when `NO_COLOR` is not set.
- `--json` is on every list and show command. It prints the MonitorBot JSON unchanged.
- Lists read one page. `--limit N` sets the page size (findings: up to 200; scans: up to 100). `--all` follows `next_cursor` to the end; `--cursor` continues from one.
- An error is one sentence on stderr and exit code 1.
- `scan --wait`: exit 0 done, 1 partial (it ended early), 2 failed, 3 still running at `--timeout`. Progress goes to stderr: one line that updates in place on a terminal, plain lines otherwise.

### Repositories and secrets

```sh
export GIT_TOKEN=...                        # an access token with read access
cstate security repos add https://github.com/acme/api.git --token-env GIT_TOKEN --confirm-rights
cstate security repos add git@github.com:acme/api.git --ssh-key ~/.ssh/deploy_key --confirm-rights
cstate security repos add /srv/repos/api --path --confirm-rights    # a path on the MonitorBot server
```

- `--confirm-rights` states that you have the right to scan this code. On a terminal the CLI asks when it is missing.
- A token or key comes from an environment variable (`--token-env`, `--key-env`) or from stdin (`--token-stdin`, `--key-stdin`). `--git-token` and `--key` accept the value on the command line and print a warning: the shell history and the process list keep it.
- MonitorBot stores the secret encrypted and never returns it. `repos` shows only the last characters.
- `repos delete <repo>` removes the repository and its findings and asks first (`--yes` skips the question). `repos delete <repo> --checkout` removes only the local copy of the code.

### Scans, cost and batch mode

```sh
cstate security scan api --estimate     # cost estimate, live and batch price; starts nothing
cstate security scan api --wait         # full scan, follow it
cstate security scan api --kind advisory --wait    # re-check stored packages; no AI, no cost
cstate security scan api --batch --wait --timeout 90000
```

- Without an AI provider, or with AI off for the repository, a scan runs the dependency, secret and pattern steps and costs nothing.
- `--batch` sends the AI steps to the provider's batch API at half the price. **Results take up to 24 hours**, often much less. The scan waits without holding a slot, and `--wait` prints a waiting line until the scan ends or `--timeout` runs out (default 1800 seconds, 90000 with `--batch`). Claude, OpenAI and Gemini offer batch mode.
- Caps stop a scan at its limit and keep what it confirmed. See and change them with `cstate security budget`. Amounts are US dollars. The numbers are estimates; the provider invoice is the truth.

### Findings

```sh
cstate security findings --repo api --severity high --reachability used
cstate security findings --state all --kind secret --all --json
cstate security findings dismiss fnd-1a2b3c --reason "test fixture, not deployed"
cstate security findings snooze fnd-1a2b3c --days 14
cstate security findings snooze fnd-1a2b3c --until-fixed
```

Filters: `--repo`, `--severity`, `--kind advisory|secret|pattern|ai|import`, `--state open|fixed|dismissed|snoozed|all` (default `open`), `--verdict confirmed|plausible`, `--reachability used|not_used|unknown`. A `plausible` finding shows as `unconfirmed`: a model suspected it but could not confirm it.

- `findings fix <id>` asks MonitorBot's review model for a patch and prints the diff alone on stdout, so it pipes into `git apply`. It needs `admin` and an AI provider, costs a small amount on your key, and changes nothing. The note and the cost go to stderr.
- `findings agent <id>` prints a prompt for a coding agent: MonitorBot's task text, then the steps of the team skill `fix-security-finding` (confirm the problem, smallest change, run the project's check, do not dismiss the finding). It adds a "sent to agent" entry to the finding's history.
- `findings fix-pr <id>` calls `POST /v1/security/findings/{id}/fix-pr`. A MonitorBot without that route answers with a plain message and exit code 1.

### `cstate security ci`

For a CI job. It starts a full scan, waits, prints a summary table of open findings by severity, and exits 1 when findings at or above `--fail-on` remain open.

```sh
cstate security ci --repo api --fail-on high --sarif-out cstate.sarif
```

| Option | Meaning |
| --- | --- |
| `--repo` | Repository id or name. Default: the only repository on the server |
| `--fail-on critical\|high\|medium\|low\|none` | Lowest severity that fails the job. Default `high` |
| `--new-only` | Count only findings first seen in this scan |
| `--sarif-out FILE` | Write the open findings as SARIF 2.1.0 |
| `--ai` | Allow the AI steps. Without it, a repository that has AI on is refused, so a CI job never spends your AI key by accident |
| `--timeout` | Seconds to wait for the scan. Default 1800 |
| `--json` | One JSON result: `scan`, `counts`, `failing`, `exit_code` |

Open means confirmed and not dismissed, snoozed or fixed. Exit codes: 0 no such findings, 1 findings remain (or an error), 2 the scan failed, 3 the scan was still running at the timeout. When a scan ends early (a limit or a budget cap), the CLI warns and judges the findings it has.

MonitorBot scans its own copy of the repository's tracked branch, not the CI workspace. Run the job after a merge or on a schedule.

GitHub Actions. Store `CSTATE_URL` and `CSTATE_TOKEN` as repository secrets. The token needs `security` and `admin`.

```yaml
name: cstate-security
on:
  push:
    branches: [main]
  schedule:
    - cron: '17 6 * * 1'
permissions:
  contents: read
  security-events: write
jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npx --yes cstate-cli security ci --repo api --fail-on high --sarif-out cstate.sarif
        env:
          CSTATE_URL: ${{ secrets.CSTATE_URL }}
          CSTATE_TOKEN: ${{ secrets.CSTATE_TOKEN }}
      - uses: github/codeql-action/upload-sarif@v3
        if: always() && hashFiles('cstate.sarif') != ''
        with:
          sarif_file: cstate.sarif
```

GitLab CI. Store `CSTATE_URL` and `CSTATE_TOKEN` as masked CI/CD variables.

```yaml
cstate-security:
  image: node:22
  stage: test
  rules:
    - if: '$CI_PIPELINE_SOURCE == "schedule"'
    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'
  script:
    - npx --yes cstate-cli security ci --repo api --fail-on high --sarif-out cstate.sarif
  artifacts:
    when: always
    paths:
      - cstate.sarif
```

To bring in SARIF from another scanner, run `cstate security sarif import api results.sarif` (or `-` for stdin). The findings get the kind `import`.

### Security tools for MCP

Seven tools of `cstate mcp` are for security. They use the same token. The scope rules above apply.

| Tool | Use |
| --- | --- |
| `cstate_security_status` | Overview. Read-only |
| `cstate_security_findings` | List findings with filters and a cursor. Read-only |
| `cstate_security_finding` | One finding with excerpt, trace, reachability and history. Read-only |
| `cstate_security_scan_start` | Start a scan. Default kind `advisory` (no AI). Optional `wait_seconds` |
| `cstate_security_finding_dismiss` | Dismiss for good, with a reason. Only when the user says so |
| `cstate_security_finding_snooze` | Quiet for a number of `hours`, or `until_fixed`. Only when the user says so |
| `cstate_security_finding_fix_diff` | A suggested diff as text. Costs a little on your AI key. Changes nothing |

The Claude Code hook (`cstate hook claude-code`) is unchanged: it asks a person about tool calls and has no security event.

## Servers, CI and scheduled jobs

The CLI runs on a server as well as on a local computer. Install Node.js and Hugo, check out the site's repository, and run builds from that site directory. The CLI is a one-shot authoring/build tool; use MonitorBot for persistent checks, authenticated APIs and webhook handling.

Use a supported Node LTS release (Node 24 recommended; Node 22 also supported). The engine compatibility floor of Node 20 does not imply that an end-of-life runtime is recommended for deployment. [Node release status](https://nodejs.org/en/about/previous-releases).

For authoring without a terminal, pass JSON by file or stdin:

```sh
cstate create --input /path/to/incident.json --site /srv/status-site --json
cstate create --input - --site /srv/status-site --json < /path/to/experiment.json
```

An incident input can be:

```json
{
  "recordType": "incident",
  "title": "API latency",
  "date": "2026-10-25T12:00:00Z",
  "severity": "disrupted",
  "affected": ["API"],
  "automated": true,
  "body": "Investigating elevated response times."
}
```

The default recordType is incident. All eight v7 record types are also supported: experiment, release-note, changelog, roadmap, eval-report, agent-run, decision and research-note. Non-incident records accept state (active/completed/archived) and severity (none/notice). Incidents accept resolved and resolvedWhen; informational posts use informational: true. Optional pin, summary and automated values are preserved. Affected names must match the site's config.yml. Use explicit UTC/offset timestamps for predictable server operation.

Success with --json emits one JSON object containing path and recordType. Invalid input and filename collisions exit nonzero; existing documents are never replaced. The command creates a local file only. Git commit/push and `cstate build` remain explicit steps, so a scheduled job can decide when to publish. Run scheduled jobs as the site owner with an explicit working directory and PATH. The interactive create/draft commands are still available over a normal SSH terminal.

## Verification

```bash
npm ci --ignore-scripts
CSTATE_V7_FIXTURE=/path/to/cstate/test/fixtures/v7-index.json CSTATE_REQUIRE_HUGO=1 npm test
npm audit --audit-level=moderate
```

The fixture path defaults to a sibling `cstate` theme checkout. The suite covers all eight operational record types, legacy incident/maintenance/postmortem templates, filesystem collisions, timezone and resolution chronology, actual Commander/execa forwarding and exit codes, and a real Hugo build when Hugo is installed. CI requires the Hugo integration gate; `CSTATE_THEME_DIR` can select a different local v7 theme checkout.

## Contributing

If you find a bug or have a feature request, please open an issue on the [GitHub repository](https://github.com/cstate/cstate-cli).

If you want to contribute code, please fork the repository and submit a pull request.

## License

[Mozilla Public License 2.0](LICENSE) (`MPL-2.0`). If you pass on a changed version, you share the source of the files that you changed. You can combine them with your own code under another license.

This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

Versions up to 2.0.0 were published under the MIT License and keep it.

(C) Mantas Vilčinskas
