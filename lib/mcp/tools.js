import os from 'node:os';
import { CStateError, outcomes } from '../agent/client.js';
import { how } from '../commands/care.js';
import { addressFields, monitorDefinition } from '../commands/server-monitor.js';
import { searchSkills, verifySkill } from '../agent/skills.js';
import { createSecurityApi } from '../agent/security.js';

// What each tool of the catalog does on this computer. A handler gets (input, context) and returns an object (sent as JSON) or an array of texts.

const part = encodeURIComponent, DAY = 86400000;
const finalRule = 'A denial is final: do not retry the action, do not ask again with other words, and do not reach the same result another way.';
const drop = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

/** 20 rows and a cursor, because an AI app cuts long answers. */
export function page(rows, { limit = 20, cursor } = {}) {
	const from = cursor === undefined ? 0 : Number(cursor);
	if (!Number.isInteger(from) || from < 0) throw new CStateError('This cursor is not valid. Start again without it.');
	const next = from + limit;
	return { rows: rows.slice(from, next), total: rows.length, ...(next < rows.length ? { next_cursor: String(next) } : {}) };
}
const stateOf = m => m.paused ? 'paused' : m.unknown ? 'unknown' : m.down || m.last && !m.last.ok ? 'down' : m.last ? 'up' : 'unknown';
const at = value => value === undefined || value === null || value === '' ? null : new Date(value).toISOString();
const monitorRow = m => drop({ id: m.id, name: m.name, state: stateOf(m), type: m.type, address: m.target || m.url || m.host || m.dnsConfig?.host, project: m.project || undefined, checked_at: at(m.last?.at), latency_ms: m.last?.latencyMs ?? undefined,
	reason: m.last && !m.last.ok ? m.last.reason : undefined, down_since: m.since || undefined, held_by: m.heldBy || undefined, gives_nothing: m.givesNothing || undefined });
const recordRow = r => drop({ id: r.id, kind: r.kind || 'incident', title: r.title, state: r.state, severity: r.severity, affected: r.affected, started_at: r.date, ended_at: r.resolvedAt || undefined, next_update: r.nextUpdate || undefined });
const time = (value, name) => { if (value === undefined) return undefined; if (!Number.isFinite(Date.parse(value))) throw new CStateError(`${name} is not a time. Use a time such as 2027-03-14T10:00:00Z.`); return new Date(value).toISOString(); };

const monitors = async client => (await client.request('GET', '/v1/monitors')).monitors;
const records = async client => (await client.request('GET', '/v1/records')).records;
async function monitorOf(client, id) {
	const all = await monitors(client), wanted = id.toLowerCase(), found = all.find(m => m.id === id) || all.filter(m => m.name?.toLowerCase() === wanted);
	const one = Array.isArray(found) ? found.length === 1 && found[0] : found;
	if (!one) throw new CStateError(`There is no monitor "${id}". See cstate_monitors_list.`);
	return one;
}
/** The answer of a person, in the words of the agent. */
export function decided(ask) {
	const decision = ask.state === 'pending' ? 'pending' : outcomes[ask.state].decision, result = ask.result;
	return drop({ decision, note: ask.note, answeredBy: ask.answeredBy, askId: ask.id, ...(ask.action || result ? { done: !!result?.ok, error: result && !result.ok ? result.error || 'The change did not work.' : undefined, result: result?.ok ? result.data : undefined } : {}) });
}
/** Makes a change. When this agent may not make it alone, it waits for a person, and cState makes it. */
async function change({ client, agent }, { method, path, body, held = {} }, { reason, wait_seconds: wait = 600, only = false }) {
	if (!only) {
		try { return { decision: 'not needed', done: true, result: await client.request(method, path, body, { timeout: 60000 }) }; }
		catch (error) { if (error.status !== 403) throw error; }
	}
	if (!(await client.status()).capabilities?.heldActions) throw new CStateError(only
		? 'This server cannot keep a post until a person approves it. Connect through cState Cloud, or use the cstate command.'
		: 'The token of this connection may not make this change.', { status: 403 });
	const action = { method, path: held.path || path, body: held.body || body || {} };
	const ask = await client.waitForAsk(await client.createAsk({ action, agent: agent(), device: os.hostname(), expiresIn: Math.max(wait, 600), ...(reason ? { detail: reason } : {}) }), wait);
	const answer = decided(ask);
	return ask.state === 'denied' ? { ...answer, instruction: finalRule } : ask.state === 'pending' ? { ...answer, instruction: `Nothing changed yet. Read the answer later with cstate_ask_status and the id ${ask.id}.` } : answer;
}
async function post(client, input) {
	const names = ((await client.request('GET', '/v1/components')).systems || []).map(s => typeof s === 'string' ? s : s.name).filter(Boolean);
	const known = (input.affected || []).map(name => names.find(n => n.toLowerCase() === name.toLowerCase()) || name), missing = known.filter(name => !names.includes(name));
	const kind = input.kind || 'incident', start = time(input.starts_at, 'starts_at'), end = time(input.ends_at, 'ends_at');
	if (kind === 'maintenance' && !(start && end && end > start)) throw new CStateError('A maintenance needs starts_at and a later ends_at.');
	if (kind !== 'maintenance' && (start || end)) throw new CStateError('Only a maintenance has starts_at and ends_at.');
	return { missing, names, record: drop({ title: input.title, kind, severity: input.severity || 'notice', affected: known, body: input.body || '', works: input.works, broken: input.broken, workaround: input.workaround, nextUpdate: time(input.next_update, 'next_update'), scheduledStart: start, scheduledEnd: end }) };
}

export const handlers = {
	// MARK: people
	async cstate_ask_approval({ title, detail, kind = 'approval', wait_seconds: wait = 600 }, { client, agent }) {
		const ask = await client.waitForAsk(await client.createAsk({ title, kind, agent: agent(), device: os.hostname(), expiresIn: wait, ...(detail ? { detail } : {}) }), wait);
		// The request ends with the wait, so nobody approves it after the agent went on.
		const { decision } = outcomes[ask.state];
		return { decision, note: ask.note, answeredBy: ask.answeredBy, askId: ask.id,
			instruction: decision === 'approved' ? 'Approved. Do exactly the action you described, nothing more.' : `Not approved (${decision}). Do not do the action. ${finalRule}` };
	},
	cstate_ask_status: async ({ id, wait_seconds: wait = 0 }, { client }) => { const ask = await client.getAsk(id, wait); return { title: ask.title, ...decided(ask), expiresAt: ask.expiresAt }; },
	cstate_list_asks: async ({ state = 'pending' }, { client }) => ({ asks: (await client.listAsks(state)).map(ask => drop({ id: ask.id, title: ask.title, kind: ask.kind, state: ask.state, note: ask.note, answeredBy: ask.answeredBy, createdAt: ask.createdAt, expiresAt: ask.expiresAt, done: ask.result ? ask.result.ok : undefined })) }),
	async cstate_page_oncall({ title, detail }, { client, agent }) {
		const made = await client.page({ title, agent: agent(), ...(detail ? { detail } : {}) });
		return { pageId: made.id, status: made.status, recipients: made.recipients || [] };
	},
	cstate_alert_me: async ({ title, message, level = 'normal', key }, { client }) => { const { alert } = await client.request('POST', '/v1/alerts', drop({ title, message, level, key })); return { alertId: alert.id, state: alert.state, level: alert.level }; },

	// MARK: status
	async cstate_status(_, { client }) {
		const status = await client.status(), answer = drop({ name: status.name, apiVersion: status.apiVersion, dryRun: status.dryRun, running: status.running, lastRun: status.lastRun, principal: status.principal });
		// An agent token of a server reads no monitors. The summary is still useful.
		const [all, open] = await Promise.all([monitors(client).catch(() => null), records(client).catch(() => null)]);
		if (all) { const count = state => all.filter(m => stateOf(m) === state).length; answer.monitors = { total: all.length, up: count('up'), down: count('down'), paused: count('paused'), unknown: count('unknown') }; answer.down = all.filter(m => stateOf(m) === 'down').slice(0, 20).map(monitorRow); }
		if (open) answer.open_incidents = open.filter(r => r.state === 'active').slice(0, 20).map(recordRow);
		return answer;
	},
	async cstate_monitors_list({ state = 'all', query = '', ...rest }, { client }) {
		const words = query.toLowerCase(), found = (await monitors(client)).map(monitorRow).filter(m => (state === 'all' || m.state === state) && [m.id, m.name, m.address].some(text => String(text ?? '').toLowerCase().includes(words)));
		const { rows, ...more } = page(found, rest);
		return { monitors: rows, ...more };
	},
	async cstate_monitor_get({ id, days = 7 }, { client }) {
		const one = await monitorOf(client, id), to = Date.now();
		const metrics = await client.request('GET', `/v1/monitors/${part(one.id)}/metrics?${new URLSearchParams({ from: new Date(to - days * DAY).toISOString(), to: new Date(to).toISOString() })}`);
		return { ...monitorRow(one), every_seconds: one.interval ? Math.round(one.interval / 1000) : undefined, uptime_percent: metrics.availability ?? null, days: (metrics.days || []).map(d => drop({ date: d.date, checks: d.checks, failures: d.failures, average_ms: d.averageMs ?? undefined })),
			failures: (metrics.samples || []).filter(s => !s.ok).slice(-10).reverse().map(s => ({ at: at(s.at), reason: s.reason })) };
	},
	async cstate_incidents_list({ state = 'active', ...rest }, { client }) {
		const { rows, ...more } = page((await records(client)).filter(r => r.state !== 'archived' && (state === 'all' || r.state === 'active')).map(recordRow), rest);
		return { incidents: rows, ...more };
	},
	cstate_incident_get: async ({ id }, { client }) => { const { record } = await client.request('GET', `/v1/records/${part(id)}`); return { ...recordRow(record), summary: record.summary || undefined, body: record.body, works: record.works, broken: record.broken, workaround: record.workaround, scheduled_start: record.scheduledStart || undefined, scheduled_end: record.scheduledEnd || undefined, cause: record.cause || undefined, fix: record.fix || undefined, revision: record.revision }; },
	async cstate_oncall_now(_, { client }) {
		const data = await client.request('GET', '/v1/oncall'), name = id => id ? data.members?.[id]?.name || id : null;
		const pages = Object.values(data.pages || {}).filter(p => p.status !== 'resolved').map(p => ({ id: p.id, title: p.title, status: p.status, since: at(p.createdAt) }));
		// A computer without schedules pages the people who can see it.
		if (!data.current) return { schedules: [], reached: Object.values(data.members || {}).map(m => m.name), open_pages: pages };
		return { schedules: data.current.map(entry => { const [now, next] = entry.shifts || []; return drop({ schedule: data.schedules?.[entry.scheduleId]?.name || entry.scheduleId, on_call: name(entry.member), until: entry.member && now?.end ? at(now.end) : undefined, next: next ? { who: name(next.memberId), from: at(next.start), to: at(next.end) } : undefined }); }), open_pages: pages };
	},
	async cstate_vendors_list(_, { client }) {
		try { return { vendors: (await client.request('GET', '/v1/vendors')).watched.map(v => drop({ id: v.id, name: v.name, they_say: v.status, our_check_works: v.ok, outage: v.outage || undefined })) }; }
		catch (error) { if (error.status === 404) return { vendors: [], note: 'This computer watches no vendors. A cState Monitor server can.' }; throw error; }
	},
	cstate_care: async ({ days = 30 }, { client }) => (await client.request('GET', `/v1/care?days=${days}`)).care,

	// MARK: monitors
	async cstate_monitor_add({ name, address = '', type, every_seconds: every, contains, dns_record: record, ...rest }, context) {
		const { id, enabled, secret, ...definition } = monitorDefinition(address, { name, type, every, contains, record });
		// The engine chooses a free id and makes the secret itself. A server wants both.
		return change(context, { method: 'POST', path: '/v1/monitors', body: context.local ? definition : { id, enabled, ...definition, ...(secret ? { secret } : {}) } }, rest);
	},
	async cstate_monitor_update({ id, name, address, every_seconds: every, contains, ...rest }, context) {
		const one = await monitorOf(context.client, id), web = ['http', 'api'].includes(one.type);
		if (contains !== undefined && !web) throw new CStateError('contains works with http and api monitors.');
		const body = drop({ name, ...(address ? addressFields(one.type, address, {}) : {}), ...(every ? one.type === 'heartbeat' ? { period: every } : { interval: every * 1000 } : {}), ...(contains !== undefined ? { assertions: contains ? [{ type: 'body', operator: 'contains', value: contains }] : [] } : {}) });
		if (!Object.keys(body).length) throw new CStateError('Nothing to change. Give a name, an address, every_seconds or contains.');
		return change(context, { method: 'PATCH', path: `/v1/monitors/${part(one.id)}`, body }, rest);
	},
	cstate_monitor_pause: async ({ id, ...rest }, context) => { const one = await monitorOf(context.client, id); return change(context, { method: 'POST', path: `/v1/monitors/${part(one.id)}/disable`, held: { path: `/v1/monitors/${part(one.id)}/pause` } }, rest); },
	cstate_monitor_resume: async ({ id, ...rest }, context) => { const one = await monitorOf(context.client, id); return change(context, { method: 'POST', path: `/v1/monitors/${part(one.id)}/enable`, held: { path: `/v1/monitors/${part(one.id)}/resume` } }, rest); },
	async cstate_monitor_run({ id }, { client }) {
		const one = await monitorOf(client, id), result = await client.request('POST', `/v1/monitors/${part(one.id)}/run`, {}, { timeout: 330000 });
		if (result.skipped?.includes(one.id)) return { ...monitorRow(one), note: 'It did not run: it is paused, or other computers run it.' };
		return monitorRow(result.monitor || await monitorOf(client, one.id));
	},
	cstate_quiet_start: async ({ monitors: which = [], minutes = 30, reason, wait_seconds }, context) => change(context, { method: 'POST', path: '/v1/quiet', body: drop({ monitors: which, minutes, reason }) }, { wait_seconds }),
	cstate_quiet_end: async ({ id, wait_seconds }, context) => change(context, { method: 'DELETE', path: `/v1/quiet/${part(id)}` }, { wait_seconds }),

	// MARK: posts
	async cstate_incident_preview(input, { client }) {
		const { record, missing, names } = await post(client, input), line = (label, value) => value ? `${label}: ${value}` : null;
		const text = [`# ${record.title}`, [line('Severity', record.severity), line('Affects', record.affected.join(', ')), line('From', record.scheduledStart), line('To', record.scheduledEnd), line('Next update', record.nextUpdate)].filter(Boolean).join('\n'), line('What does not work', record.broken), line('What works', record.works), line('What you can do', record.workaround), record.body].filter(Boolean).join('\n\n');
		return { kind: record.kind, text, unknown_components: missing, ...(missing.length ? { components: names.slice(0, 100) } : {}), published: false };
	},
	async cstate_incident_propose({ reason, wait_seconds, ...input }, context) {
		const { record, missing } = await post(context.client, input);
		if (missing.length) throw new CStateError(`These components do not exist: ${missing.join(', ')}. See cstate_incident_preview.`);
		return change(context, { method: 'POST', path: '/v1/records', body: record }, { reason, wait_seconds, only: true });
	},
	async cstate_incident_update_propose({ id, message, resolves = false, severity, next_update: next, reason, wait_seconds }, context) {
		const { record } = await context.client.request('GET', `/v1/records/${part(id)}`);
		if (record.state !== 'active') throw new CStateError('This incident is over already.');
		const body = drop({ body: `${record.body || ''}\n\n${message.trim()}`.trim(), state: resolves ? 'completed' : undefined, severity, nextUpdate: resolves && record.nextUpdate ? null : time(next, 'next_update') });
		return change(context, { method: 'PATCH', path: `/v1/records/${part(record.id)}`, body }, { reason, wait_seconds, only: true });
	},

	// MARK: library
	async cstate_prompts_search({ query = '', ...rest }, { client }) {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean), found = (await prompts(client)).filter(p => { const text = [p.title, ...(p.labels || []), p.body].join(' ').toLowerCase(); return words.every(w => text.includes(w)); });
		const { rows, ...more } = page(found, rest);
		return { prompts: rows.map(p => ({ id: p.id, title: p.title, labels: p.labels || [], start: p.body.slice(0, 160) })), ...more };
	},
	async cstate_prompt_get({ id }, { client }) {
		const one = (await prompts(client)).find(p => p.id.toLowerCase() === id.toLowerCase());
		if (!one) throw new CStateError('There is no such prompt. See cstate_prompts_search.');
		return [one.body];
	},
	cstate_prompt_save: async ({ title, text, labels = [], wait_seconds }, context) => change(context, { method: 'POST', path: '/v1/prompts', body: { title, body: text, labels } }, { wait_seconds }),
	async cstate_list_skills(_, { client }) {
		try {
			const result = await client.listSkills();
			return { enabled: result.enabled, environment: result.environment, skills: result.skills.map(({ slug, name, description, category, systems, checksum }) => ({ slug, name, description, category, systems, checksum })) };
		} catch (error) { if ([403, 404].includes(error.status)) return { enabled: false, skills: [], note: error.status === 404 ? 'This computer holds no skills. A cState Monitor server or cState Cloud can.' : error.message }; throw error; }
	},
	async cstate_get_skill({ slug }, { client }) {
		const skill = verifySkill(await client.getSkill(slug)), main = skill.files.find(file => file.path === 'SKILL.md');
		return [main.content, ...skill.files.filter(file => file !== main).map(file => `File: ${file.path}\n\n${file.content}`)];
	},
	cstate_search_skills: ({ query, limit = 10 }, { options, env }) => searchSkills(query, { limit, options, env }),

	// MARK: project
	async cstate_how_it_runs({ folder }, { options, env }) { const answer = await how({ ...options, folder }, env); return [answer.stale ? answer.made : answer.old, ...(answer.stale && answer.old ? ['The file in the project is older than its code:\n\n' + answer.old] : [])]; },

	// MARK: security. The token needs the security scope; a scan and a fix diff also need admin.
	cstate_security_status: (_, { client }) => createSecurityApi(client).overview(),
	async cstate_security_findings({ repo, state, limit = 20, cursor, ...filters }, { client }) {
		const api = createSecurityApi(client);
		return api.listFindings({ ...filters, repo: repo ? (await api.resolveRepo(repo)).id : undefined, state: state === 'all' ? '' : state, limit, cursor });
	},
	cstate_security_finding: async ({ id }, { client }) => (await createSecurityApi(client).getFinding(id)).finding,
	async cstate_security_scan_start({ repo, kind = 'advisory', batch = false, wait_seconds: wait }, { client }) {
		const api = createSecurityApi(client), found = await api.resolveRepo(repo), { scan } = await api.startScan(found.id, { kind, batch });
		if (!wait) return { scan };
		const result = await api.follow(scan, { timeout: wait });
		return { scan: result.scan, timedOut: result.timedOut };
	},
	async cstate_security_finding_dismiss({ id, reason }, { client }) {
		const { finding } = await createSecurityApi(client).patchFinding(id, { state: 'dismissed', reason });
		return { id: finding.id, state: finding.state, reason: finding.state_reason, by: finding.state_by };
	},
	async cstate_security_finding_snooze({ id, hours, until_fixed: untilFixed, reason }, { client }) {
		if ((hours === undefined) === !untilFixed) throw new CStateError('Give hours, or until_fixed: true. Not both.');
		const { finding } = await createSecurityApi(client).patchFinding(id, { state: 'snoozed', snoozed_until: untilFixed ? null : new Date(Date.now() + hours * 3600000).toISOString(), ...(reason ? { reason } : {}) });
		return { id: finding.id, state: finding.state, until: finding.snoozed_until || 'until it is fixed', reason: finding.state_reason, by: finding.state_by };
	},
	async cstate_security_finding_fix_diff({ id }, { client }) {
		const result = await createSecurityApi(client).fix(id);
		return [result.diff, `Note: ${result.note || 'none'}. Cost: ${result.cost_cents} cents. This diff is a suggestion; review it before you apply it.`];
	},
};
export async function prompts(client) {
	try { return (await client.request('GET', '/v1/prompts')).prompts; }
	catch (error) { if (error.status === 404) throw new CStateError('This server holds no prompts. They are in cState on your devices and in cState Cloud.'); throw error; }
}
