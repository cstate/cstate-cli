# Offline agent / CI drafts

These scripts call no model, execute no generated command and publish nothing by default. An agent can emit the same JSON as `draft.mjs`; validate its output before authoring a file.

From the CLI checkout:

```sh
node examples/agents/draft.mjs --type agent-run --title 'Nightly docs review' > /tmp/cstate-draft.json
node bin/cstate.js validate --input /tmp/cstate-draft.json --site /path/to/status
# After reviewing the emitted Markdown, explicitly write a new local content file:
node bin/cstate.js create --input /tmp/cstate-draft.json --site /path/to/status --json
node bin/cstate.js build --source /path/to/status
```

The resulting Markdown remains a normal Git change for review/commit/publication through the site's existing workflow. `validate` returns a preview and does not create content directories. All nine kinds are checked against the theme's shared authoring fixture. `--type eval-report`, `experiment`, `roadmap`, `decision` and the other supported kinds work the same way. Public prose needs review; include no keys, prompts, private logs or personal data.

The companion MonitorBot example `examples/agents/record.mjs` prepares an HTTP request locally, and only calls the configured backend when passed `--publish`. It supports create and explicit incident resolution with a revision/idempotency key. It does not auto-commit or silently retry an uncertain publication.
