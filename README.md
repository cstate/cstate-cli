# Command Line Tool for cState Status Page

A CLI tool to help you create and manage content for your [cState](https://cstate.dev/) status page.

## Requirements

This checkout targets cState v7 and needs Node.js 20 or later. Install Hugo separately and keep it on `PATH`; Hugo 0.158.0 or later is required by the v7 theme. The CLI does not publish content automatically.

## Installation

You can install `cstate-cli` globally using npm:

```bash
npm install -g cstate-cli
```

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
cstate answer <id> approve|deny [--note <text>]  # for humans and tests; needs a responder token
cstate page "Checkout API is down" [--detail <text>] [--agent <name>] [--json]
cstate status [--json]
```

`cstate page` pages the person on call through MonitorBot's on-call routes. `cstate status` prints the mode (live or dry run), the last monitor run and failed checks.

### `cstate skills`

A MonitorBot server holds the agent skills of its environment: runbooks for these servers and these monitors. A skill is a folder with a `SKILL.md` at its root (YAML frontmatter with `name` and `description`, then instructions) and optional text files. See MonitorBot's `docs/response-v7.md`, section "Agent skills".

```sh
cstate skills [--json]                    # same as: cstate skills list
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

### `cstate mcp`

A stdio [MCP](https://modelcontextprotocol.io) server with six tools: `cstate_ask_approval` (creates an ask, waits, returns `decision`, `note`, `answeredBy`), `cstate_page_oncall`, `cstate_status`, `cstate_list_asks`, `cstate_list_skills` (the skills of the server) and `cstate_get_skill` (returns `SKILL.md` and the other files of one skill as text, so an agent can load a runbook at run time). For Claude Code, add it to `.mcp.json`:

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

### Agent Skills

The `skills/` directory holds five [Agent Skills](https://code.claude.com/docs/en/skills) that teach an agent when and how to use these commands:

| Skill | Use |
| --- | --- |
| `cstate-ask-approval` | Ask before destructive, irreversible or production actions |
| `cstate-page-oncall` | Page the person on call |
| `cstate-status` | Read service status before and after risky work |
| `cstate-post-update` | Draft a status update and get approval before publishing |
| `cstate-skills` | List and load the server's skills before work on a monitored system |

Install them by copying or linking the folders into your skills directory:

```sh
# from an npm install
SKILLS="$(npm root -g)/cstate-cli/skills"
# or from a checkout: SKILLS=/path/to/cstate-cli/skills

mkdir -p ~/.claude/skills
cp -R "$SKILLS"/cstate-* ~/.claude/skills/           # copy, or
for s in "$SKILLS"/cstate-*; do ln -s "$s" ~/.claude/skills/; done   # symlink to follow updates
```

For one project, use `.claude/skills/` in that repository instead. Each skill carries the rule that a denial is final: the agent does not retry or work around it.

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

MIT

(C) Mantas Vilčinskas
