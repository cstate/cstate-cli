import os from 'node:os';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createClient, resolveConfig, outcomes } from '../agent/client.js';
import { verifySkill } from '../agent/skills.js';

const finalRule = 'A denial is final: do not retry the action, do not ask again with other words, and do not reach the same result another way.';

export function createMcpServer(options = {}, { env = process.env, version = '1.0.0' } = {}) {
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

	return server;
}

export async function mcpCmd(options) {
	await createMcpServer(options).connect(new StdioServerTransport());
}
