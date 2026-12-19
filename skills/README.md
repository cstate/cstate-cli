# The cState agent skills moved

The cState agent skills are now in one place: [cstate/cstate-ai-skills](https://github.com/cstate/cstate-ai-skills). It holds the skills that were in this folder (`cstate-ask-approval`, `cstate-page-oncall`, `cstate-post-update`, `cstate-security`, `cstate-skills`, `cstate-status`) and the other cState skills.

Install them with the `skills` command:

```sh
npx skills add cstate/cstate-ai-skills
```

Add `--skill <name>` for one skill, `-g` for all projects and `-a claude-code` (or `codex`, `cursor`) for one agent. Update later with `npx skills update`.

This folder is removed in the next release of the CLI.
