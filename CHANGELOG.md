# Changelog

## Unreleased agent skills — 2026-12-12

- Added `cstate skills` (`list`, `show <slug>`, `pull <slug>|--all`, `push <folder>`, `rm <slug>`) for the agent skills that a MonitorBot server holds. `pull` writes to `~/.claude/skills`, `~/.codex/skills`, `~/.agents/skills`, the project (`--project`) or a directory (`--to`), and does not overwrite other local content without `--force`.
- `cstate mcp` now has six tools: added `cstate_list_skills` and `cstate_get_skill`.
- Added the bundled skill `cstate-skills`.

## Unreleased v7 source — 2026-10-30

- Added `cstate validate --input file|- --site directory`: preview JSON/Markdown/path without creating content.
- Added checked offline agent drafts and all-nine-kind authoring fixtures; actual publication stays an explicit separate action.
- Added separate audience builds filtering public records, components, metrics and classified assets before Hugo. Existing source is left intact; hosting still enforces access.
- Added explicit npm runtime file list and clean-package verification. Existing 1.0.0 source identifier is retained; no npm version was published.
