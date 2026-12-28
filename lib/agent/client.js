// Client for the MonitorBot asks, pages and skills API. The token travels only in the Authorization header.
const loopback = ['localhost', '127.0.0.1', '[::1]'];

export class CStateError extends Error {
	constructor(message, { status, unreachable = false } = {}) { super(message); this.status = status; this.unreachable = unreachable; }
}

// Flags win over the environment. There is no config file: a token never lands on disk through this tool.
export function resolveConfig(options = {}, env = process.env) {
	const url = options.url || env.CSTATE_URL, token = options.token || env.CSTATE_TOKEN;
	if (!url) throw new CStateError('Set CSTATE_URL (or --url) to the MonitorBot address, for example https://status-api.example.com.');
	if (!token) throw new CStateError('Set CSTATE_TOKEN (or --token) to a MonitorBot token.');
	let base;
	try { base = new URL(url); } catch { throw new CStateError('CSTATE_URL is not a valid URL.'); }
	if (base.username || base.password || base.search || base.hash) throw new CStateError('CSTATE_URL must not hold credentials, a query or a fragment.');
	if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback.includes(base.hostname))) throw new CStateError('CSTATE_URL must use HTTPS. HTTP is accepted only for localhost.');
	return { base: base.href.replace(/\/+$/, ''), token };
}

export function createClient(config, { fetchImpl = fetch } = {}) {
	async function request(method, route, body, { timeout = 15000, headers = {} } = {}) {
		let response;
		try {
			response = await fetchImpl(config.base + route, { method, redirect: 'error', signal: AbortSignal.timeout(timeout),
				headers: { ...headers, Authorization: `Bearer ${config.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
				...(body ? { body: JSON.stringify(body) } : {}) });
		} catch (error) {
			throw new CStateError(`cState server is unreachable (${error.cause?.code || error.name}).`, { unreachable: true });
		}
		let data;
		try { data = await response.json(); } catch { data = null; }
		if (response.status === 401 && config.refused) throw new CStateError(config.refused, { status: 401 });
		if (!response.ok) throw new CStateError(data?.error || `cState server answered ${response.status}.`, { status: response.status });
		return data;
	}
	const client = {
		request,
		status: () => request('GET', '/v1/status'),
		createAsk: async input => (await request('POST', '/v1/asks', input)).ask,
		listAsks: async (state = 'pending') => (await request('GET', `/v1/asks?state=${state === 'all' ? 'all' : 'pending'}`)).asks,
		getAsk: async (id, wait = 0) => (await request('GET', `/v1/asks/${encodeURIComponent(id)}${wait ? `?wait=${wait}` : ''}`, undefined, { timeout: (wait + 15) * 1000 })).ask,
		answer: async (id, decision, note) => (await request('POST', `/v1/asks/${encodeURIComponent(id)}/answer`, { decision, ...(note ? { note } : {}) })).ask,
		page: async input => (await request('POST', '/v1/pages', input)).page,
		// Skills: every token reads them; only an owner (control scope) writes.
		listSkills: () => request('GET', '/v1/skills'),
		getSkill: async slug => (await request('GET', `/v1/skills/${encodeURIComponent(slug)}`)).skill,
		putSkill: async (slug, files) => (await request('PUT', `/v1/skills/${encodeURIComponent(slug)}`, { files }, { timeout: 60000 })).skill,
		deleteSkill: slug => request('DELETE', `/v1/skills/${encodeURIComponent(slug)}`),
		// Long-polls until the ask leaves pending or the time is up. A dropped connection is retried
		// until the deadline; the ask that comes back is still pending when nobody answered in time.
		async waitForAsk(ask, seconds, { now = Date.now, pause = 1000 } = {}) {
			const deadline = now() + seconds * 1000;
			let failure;
			while (ask.state === 'pending') {
				const left = Math.floor((deadline - now()) / 1000);
				if (left < 1) break;
				try { ask = await client.getAsk(ask.id, Math.min(55, left)); failure = undefined; }
				catch (error) {
					if (!(error.unreachable || error.status === 429 || error.status >= 500)) throw error;
					failure = error;
					await new Promise(resolve => setTimeout(resolve, Math.min(pause, Math.max(0, deadline - now()))));
				}
			}
			if (ask.state === 'pending' && failure) throw failure;
			return ask;
		},
	};
	return client;
}

// One vocabulary for every surface: CLI exit codes, MCP results and the hook.
export const outcomes = { approved: { exitCode: 0, decision: 'approved' }, denied: { exitCode: 2, decision: 'denied' },
	expired: { exitCode: 3, decision: 'expired' }, pending: { exitCode: 3, decision: 'timeout' } };

export function seconds(value, name, { fallback, min = 1, max = 86400 } = {}) {
	if (value === undefined || value === true) return fallback;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new CStateError(`${name} must be a whole number of seconds from ${min} to ${max}.`);
	return parsed;
}
