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
