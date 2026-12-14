---
name: cstate-post-update
description: Draft a status page update for a cState site (incident, maintenance notice, informational post, release note or other record) and get human approval before it is published. Use when the user asks to post, draft or publish a status update, or when an incident needs a public message.
---

# Post a status update with approval

You write the draft. A human approves the exact text. Only then do you create the record. Public text is never published without an approval.

## When to use

- The user asks for a status update, an incident post, a maintenance notice or a release note on the status page.
- An incident is open and the public page needs a message.

## Steps

1. Write the draft as JSON in a temporary file. Use the site's real component names in `affected`.

   ```json
   {
     "recordType": "incident",
     "title": "Checkout API errors",
     "date": "2026-12-01T14:02:00Z",
     "severity": "disrupted",
     "affected": ["API"],
     "body": "We are investigating elevated error rates on checkout. Next update in 30 minutes."
   }
   ```

   `recordType` is `incident` (default) or one of `experiment`, `release-note`, `changelog`, `roadmap`, `eval-report`, `agent-run`, `decision`, `research-note`. Incidents take `severity` (`notice`, `disrupted`, `down`), `resolved`, `resolvedWhen` and `informational`. Other records take `state` and `severity` (`none`, `notice`).

2. Validate and preview. This writes nothing.

   ```sh
   cstate validate --input /path/to/draft.json --site /path/to/status-site
   ```

   Exit 0 prints the path and the Markdown preview. A nonzero exit means the draft is invalid; fix it and validate again.

3. Ask for approval with the exact public text. The cState apps show only the title of an ask, so first show the full text to the user in the chat. The approver must have read it before they approve. If the approver is not in this chat, ask them to read the full text with `cstate asks --json` first.

   ```sh
   cstate ask "Publish status update: Checkout API errors" --detail "$(cat /path/to/draft.json)" --agent "Claude Code" --wait
   ```

4. Read the exit code.

   | Exit code | Meaning | What you do |
   | --- | --- | --- |
   | 0 | Approved | Go to step 5. Read the note first; apply a requested text change, then ask again with the new text. |
   | 2 | Denied | Stop. Do not create the record. Tell the user and give the note. |
   | 3 | Expired, or no answer in time | Stop. Do not create the record. Tell the user nobody answered. |
   | 1 | Error | Stop. Report the error. |

5. Create the record from the approved draft, unchanged.

   ```sh
   cstate create --input /path/to/draft.json --site /path/to/status-site --json
   ```

   Exit 0 prints `{"path": ..., "recordType": ...}`. The command creates one local Markdown file. It never replaces an existing file and never commits, pushes or builds.

6. Publish through the site's normal workflow (for example commit, push and `cstate build`) only when the approval or the user covered publication. Otherwise stop and tell the user the file is ready for review.

## Update or resolve an open incident

Do not create a second post for the same incident. `cstate create` cannot change a file.

1. Find the file in `content/issues/`.
2. Add the new update at the top of the body, with a label such as `*Monitoring*`.
3. To resolve, set `resolved: true` and `resolvedWhen`.
4. Get approval for the new text as in step 3 above. Only then commit or publish.

## Planned maintenance

The CLI rejects a `date` in the future. To announce maintenance, set `informational: true`, leave out `date`, and put the start and end time in the title and body.

## Rules

- The text you create is the text that was approved. Any change to the title, body, severity or affected components needs a new ask.
- A denial is final; do not retry or work around it. Do not publish the same message through another channel or with small changes.
- Put no secrets, internal host names, private logs or personal data in public text.
- State facts you have checked. Do not promise a recovery time that nobody gave you.
