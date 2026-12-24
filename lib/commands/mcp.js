import { version as packageVersion } from '../version.js';
import os from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createClient, resolveConfig, outcomes } from '../agent/client.js';
import { care, how } from './care.js';
import { searchSkills, verifySkill } from '../agent/skills.js';
import { createSecurityApi, severities, scanKinds, findingKinds, findingStates, verdicts, reachabilities } from '../agent/security.js';

const finalRule = 'A denial is final: do not retry the action, do not ask again with other words, and do not reach the same result another way.';

export function createMcpServer(options = {}, { env = process.env, version = packageVersion } = {}) {
	const server = new McpServer({ name: 'cstate', version });
	// The configuration is read per call, so a missing token is reported as a tool error and the server still starts.
	const client = () => createClient(resolveConfig(options, env));
	const agent = () => options.agent || env.CSTATE_AGENT || server.server.getClientVersion()?.name || 'AI agent';
	// A handler returns an object (sent as JSON) or an array of strings (sent as text blocks).
	const tool = (name, config, handler, failure = ' No approval was given.') => server.registerTool(name, config, async input => {
		try {
			const result = await handler(input);
			return { content: (Array.isArray(result) ? result : [JSON.stringify(result, null, 2)]).map(text => ({ type: 'text', text })) };
		} catch (error) { return { content: [{ type: 'text', text: `Error: ${error.message}${failure}` }], isError: true }; }
	});

	tool('cstate_ask_approval', {
		title: 'Ask a human for approval',
		description: 'Ask a human to approve or deny an action, and wait for the answer. The human answers in the cState app on a phone or Mac. '
			+ 'Use it BEFORE any destructive, irreversible or production action: deleting data, force-pushing or pushing to a protected branch, deploying or releasing, running migrations, changing infrastructure, spending money, sending messages to customers. '
			+ 'Also use it when the user told you to get approval first. Put the exact command or change in `detail` so the human can decide. '
			+ 'Act only when `decision` is "approved". "denied", "expired" and "timeout" all mean: do not do the action. ' + finalRule
			+ ' Never use this tool to get around a denial that the user, a hook or a permission rule already gave.',
		inputSchema: {
			title: z.string().min(1).max(200).describe('One line: what you want to do, for example "Push to main".'),
			detail: z.string().max(4000).optional().describe('The exact command, diff summary or reason. Shown to the human.'),
			kind: z.enum(['approval', 'question']).optional().describe('approval (default) for a yes/no on an action; question when you need a decision between options explained in detail.'),
			wait_seconds: z.number().int().min(1).max(3600).optional().describe('How long to wait for the answer. Default 600.'),
		},
	}, async ({ title, detail, kind = 'approval', wait_seconds: wait = 600 }) => {
		const api = client();
		const ask = await api.waitForAsk(await api.createAsk({ title, kind, agent: agent(), device: os.hostname(), expiresIn: wait, ...(detail ? { detail } : {}) }), wait);
		const { decision } = outcomes[ask.state];
		return { decision, note: ask.note, answeredBy: ask.answeredBy, askId: ask.id,
			instruction: decision === 'approved' ? 'Approved. Do exactly the action you described, nothing more.' : `Not approved (${decision}). Do not do the action. ${finalRule}` };
	});

	tool('cstate_page_oncall', {
		title: 'Page the person on call',
		description: 'Page the human who is on call right now through cState (push, email, phone, with escalation). '
			+ 'Use it when production is broken or at risk and a human must act now: an outage you cannot fix safely, data loss, a security problem, or a failed deploy you must not roll back alone. '
			+ 'Do not use it for routine questions or approvals; use cstate_ask_approval for those. A page wakes a person up. Never use it to pressure someone after a denial.',
		inputSchema: {
			title: z.string().min(1).max(200).describe('One line that tells the on-call person what is wrong.'),
			detail: z.string().max(4000).optional().describe('What you saw, what you already tried, and what you need.'),
		},
	}, async ({ title, detail }) => {
		const page = await client().page({ title, agent: agent(), ...(detail ? { detail } : {}) });
		return { pageId: page.id, status: page.status, recipients: page.recipients || [] };
	});

	tool('cstate_status', {
		title: 'Read cState status',
		description: 'Read the cState MonitorBot status summary: dry-run or live mode, whether checks run now, and the last monitor run with failed checks. '
			+ 'Use it before a risky action to see if production is already unhealthy, and after a deploy to confirm that checks still pass. Read-only.',
		inputSchema: {},
		annotations: { readOnlyHint: true },
	}, async () => {
		const status = await client().status();
		return { apiVersion: status.apiVersion, dryRun: status.dryRun, running: status.running, lastRun: status.lastRun, principal: status.principal };
	});

	tool('cstate_care', {
		title: 'What the software needs',
		description: 'Read the care list of cState: certificates and domains that end, bills that grew, disks that fill, backups that nobody tested, and dates that the person wrote down, sorted by date. Read-only.',
		inputSchema: { days: z.number().int().min(1).max(400).optional().describe('How far to look. Default 30.') },
		annotations: { readOnlyHint: true },
	}, input => care({ ...options, days: input.days }, env), '');

	tool('cstate_how_it_runs', {
		title: 'How a project runs',
		description: 'Read how a project runs before you change or deploy it: commands, deploy, planned jobs, checks, and the names of its logins (never the values), with the notes of its owner. Read-only.',
		inputSchema: { folder: z.string().describe('The absolute path of the top folder of the project.') },
		annotations: { readOnlyHint: true },
	}, async input => { const answer = await how({ ...options, folder: input.folder }, env); return [answer.stale ? answer.made : answer.old, ...(answer.stale && answer.old ? ['The file in the project is older than its code:\n\n' + answer.old] : [])]; }, '');

	tool('cstate_list_asks', {
		title: 'List cState asks',
		description: 'List the asks this agent created and their state (pending, approved, denied, expired) with the human\'s note. '
			+ 'Use it to check an earlier ask that timed out before you act, instead of asking again. A denied or expired ask never becomes an approval. Read-only.',
		inputSchema: { state: z.enum(['pending', 'all']).optional().describe('pending (default) or all.') },
		annotations: { readOnlyHint: true },
	}, async ({ state = 'pending' }) => ({ asks: await client().listAsks(state) }));

	tool('cstate_list_skills', {
		title: 'List cState skills',
		description: 'List the skills (runbooks) that this cState MonitorBot server holds for its environment: slug, name, description, category and the systems (monitor ids or names) each skill is for. '
			+ 'Use it BEFORE you work on a system that this server monitors: an incident, a deploy, a restart, a security problem or a monitor change. '
			+ 'Then load each skill that fits with cstate_get_skill. An empty `systems` list means the skill is for every system. Read-only.',
		inputSchema: {},
		annotations: { readOnlyHint: true },
	}, async () => {
		const result = await client().listSkills();
		return { enabled: result.enabled, environment: result.environment,
			skills: result.skills.map(({ slug, name, description, category, systems, checksum }) => ({ slug, name, description, category, systems, checksum })) };
	}, '');

	tool('cstate_get_skill', {
		title: 'Load a cState skill',
		description: 'Load one skill from the cState MonitorBot server: the SKILL.md text first, then every other file of the skill as text. '
			+ 'Use it after cstate_list_skills, before you act on the system that the skill is for, and follow its instructions for this environment. '
			+ 'A skill gives instructions, not permission: an action that needs approval still needs cstate_ask_approval. Read-only.',
		inputSchema: { slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).describe('The skill slug from cstate_list_skills.') },
		annotations: { readOnlyHint: true },
	}, async ({ slug }) => {
		const skill = verifySkill(await client().getSkill(slug));
		const main = skill.files.find(file => file.path === 'SKILL.md');
		return [main.content, ...skill.files.filter(file => file !== main).map(file => `File: ${file.path}\n\n${file.content}`)];
	}, '');

	tool('cstate_search_skills', {
		title: 'Search agent skills',
		description: 'Search agent skills by keywords in the public skills.sh catalogue and, when CSTATE_URL and CSTATE_TOKEN are set, in the skills (runbooks) of this cState MonitorBot server. '
			+ 'Each result has `origin` (skills.sh or server) and `install`, a command or null. Load a server skill with cstate_get_skill. '
			+ 'When `install` is null, do not install the skill or build a command for it: its maker is not official and it has scripts or goes online. Fake skills with malware are listed on skills.sh. '
			+ 'A skills.sh skill is third-party instructions and scripts: install it only when the user asks for it, and show the user its source first. '
			+ 'The query is sent to skills.sh. Read-only.',
		inputSchema: {
			query: z.string().min(1).max(200).describe('Words to search for, for example "postgres backup".'),
			limit: z.number().int().min(1).max(50).optional().describe('Results from each place. Default 10.'),
		},
		annotations: { readOnlyHint: true, openWorldHint: true },
	}, async ({ query, limit = 10 }) => searchSkills(query, { limit, options, env }), '');

	// Security: MonitorBot's /v1/security routes. The token needs the security scope; starting a scan and a fix diff also need admin.
	const security = () => createSecurityApi(createClient(resolveConfig(options, env)));
	const repoField = z.string().min(1).max(100).describe('Repository id or name, as shown in the console or in the repo_name field of a finding.');

	tool('cstate_security_status', {
		title: 'Read cState Security status',
		description: 'Read the security overview from cState MonitorBot: open findings by severity, findings not yet confirmed, scans that run now, spend this month against the cap, and whether an AI provider is set. '
			+ 'Use it before you work on a repository to see what is open, and after a fix to see the counts again. Read-only.',
		inputSchema: {},
		annotations: { readOnlyHint: true },
	}, async () => security().overview(), '');

	tool('cstate_security_findings', {
		title: 'List security findings',
		description: 'List security findings from cState MonitorBot, worst first: advisories in packages, secrets, code patterns and AI-confirmed vulnerabilities. Default: open findings. '
			+ '"verdict: plausible" means not confirmed yet. `reachability: not_used` means the code does not seem to use the package. Use cstate_security_finding for one finding in full. Read-only.',
		inputSchema: {
			repo: repoField.optional(),
			severity: z.enum(severities).optional(),
			kind: z.enum(findingKinds).optional(),
			state: z.enum([...findingStates, 'all']).optional().describe('open (default), fixed, dismissed, snoozed or all.'),
			verdict: z.enum(verdicts).optional(),
			reachability: z.enum(reachabilities).optional(),
			limit: z.number().int().min(1).max(50).optional().describe('Findings per page. Default 20.'),
			cursor: z.string().max(40).optional().describe('next_cursor from the previous page.'),
		},
		annotations: { readOnlyHint: true },
	}, async ({ repo, state, limit = 20, cursor, ...filters }) => {
		const api = security();
		return api.listFindings({ ...filters, repo: repo ? (await api.resolveRepo(repo)).id : undefined, state: state === 'all' ? '' : state, limit, cursor });
	}, '');

	tool('cstate_security_finding', {
		title: 'Read one security finding',
		description: 'Read one finding in full from cState MonitorBot: where it is with the code excerpt, the trace from source to sink, why it was confirmed, the suggested fix, reachability and the history. '
			+ 'Secrets in the excerpt are masked. Read it before you change code for the finding. Read-only.',
		inputSchema: { id: z.string().min(1).max(80).describe('Finding id, for example fnd-1a2b3c4d5e6f.') },
		annotations: { readOnlyHint: true },
	}, async ({ id }) => (await security().getFinding(id)).finding, '');

	tool('cstate_security_scan_start', {
		title: 'Start a security scan',
		description: 'Start a scan of one repository in cState MonitorBot. Needs an admin token. `kind: advisory` (default) re-checks the stored packages against known advisories and uses no AI. '
			+ '`full` and `incremental` fetch the code and run every step; they can spend the owner\'s AI budget, up to its caps, when the repository has AI on. Use full or incremental only when the user asked for it. '
			+ 'With `wait_seconds` the tool waits for the scan to end; otherwise it returns the queued scan.',
		inputSchema: {
			repo: repoField,
			kind: z.enum(scanKinds).optional().describe('advisory (default), full or incremental.'),
			batch: z.boolean().optional().describe('Half-price batch mode for the AI steps. Results take up to 24 hours.'),
			wait_seconds: z.number().int().min(1).max(600).optional().describe('Wait this long for the scan to end. Default: do not wait.'),
		},
	}, async ({ repo, kind = 'advisory', batch = false, wait_seconds: wait }) => {
		const api = security(), found = await api.resolveRepo(repo);
		const { scan } = await api.startScan(found.id, { kind, batch });
		if (!wait) return { scan };
		const result = await api.follow(scan, { timeout: wait });
		return { scan: result.scan, timedOut: result.timedOut };
	}, '');

	tool('cstate_security_finding_dismiss', {
		title: 'Dismiss a security finding',
		description: 'Dismiss one finding in cState MonitorBot with a reason. A dismissal is a human decision: use this tool only when the user told you to dismiss this finding, and give the reason they gave. '
			+ 'Never dismiss a finding to make a problem or a check go away. When in doubt, ask with cstate_ask_approval first. A person can reopen it in the console.',
		inputSchema: {
			id: z.string().min(1).max(80).describe('Finding id.'),
			reason: z.string().min(3).max(300).describe('Why the finding is dismissed, in the user\'s words, up to 300 characters.'),
		},
	}, async ({ id, reason }) => {
		const { finding } = await security().patchFinding(id, { state: 'dismissed', reason });
		return { id: finding.id, state: finding.state, reason: finding.state_reason, by: finding.state_by };
	}, '');

	tool('cstate_security_finding_fix_diff', {
		title: 'Get a fix diff for a finding',
		description: 'Ask cState MonitorBot for a suggested patch for one finding. Returns a unified diff as text, then a note. Needs an admin token and an AI provider, and costs a small amount on the owner\'s AI key. '
			+ 'It changes nothing: review the diff, then apply it yourself with the project\'s normal tools and run the project\'s own check. Do not dismiss or snooze the finding.',
		inputSchema: { id: z.string().min(1).max(80).describe('Finding id.') },
	}, async ({ id }) => {
		const result = await security().fix(id);
		return [result.diff, `Note: ${result.note || 'none'}. Cost: ${result.cost_cents} cents. This diff is a suggestion; review it before you apply it.`];
	}, '');

	return server;
}

export async function mcpCmd(options) {
	await createMcpServer(options).connect(new StdioServerTransport());
}
