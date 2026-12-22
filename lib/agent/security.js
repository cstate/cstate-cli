// Client for MonitorBot's /v1/security routes (contract: monitorbot/docs/security-v7.md).
// It uses the same connection and token handling as every other Monitor command: createClient(resolveConfig(...)).
import { CStateError } from './client.js';

export const severities = ['critical', 'high', 'medium', 'low', 'info'];
export const severityRank = Object.fromEntries(severities.map((name, index) => [name, index]));
export const scanKinds = ['full', 'incremental', 'advisory'];
export const findingStates = ['open', 'fixed', 'dismissed', 'snoozed'];
export const findingKinds = ['advisory', 'secret', 'pattern', 'ai', 'import', 'server', 'surface', 'supplier', 'pentest'];
export const verdicts = ['confirmed', 'plausible'];
export const reachabilities = ['used', 'not_used', 'unknown'];
export const terminalScanStates = ['done', 'partial', 'failed'];

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const transient = error => error.unreachable || error.status === 429 || error.status >= 500;

// One plain sentence for the failures that every security route can give. Other texts come from MonitorBot as they are.
export function explain(error) {
	if (!(error instanceof CStateError) || !error.status) return error;
	const reword = message => Object.assign(new CStateError(message, { status: error.status }), { original: error.message });
	if (error.status === 401) return reword('MonitorBot did not accept the token. Check CSTATE_TOKEN.');
	if (error.status === 403) return reword('This token is not allowed to do that: reading needs the security scope, and changes need admin as well.');
	if (error.status === 404 && /^Endpoint not found\.?$/.test(error.message)) return reword('This MonitorBot does not have that security route.');
	if (error.status === 429) return reword('MonitorBot is limiting requests from this token. Try again in a minute.');
	return error;
}

const enc = encodeURIComponent;
// Keeps an empty string (state= means "every state"); drops undefined and null.
const query = params => {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params || {})) if (value !== undefined && value !== null) search.set(key, String(value));
	const text = search.toString();
	return text ? `?${text}` : '';
};

export function createSecurityApi(client) {
	const call = async (method, route, body, options) => {
		try { return await client.request(method, `/v1/security${route}`, body, options); } catch (error) { throw explain(error); }
	};
	const api = {
		call,
		overview: () => call('GET', ''),
		listRepos: () => call('GET', '/repos'),
		createRepo: body => call('POST', '/repos', body, { timeout: 60000 }),
		updateRepo: (id, body) => call('PATCH', `/repos/${enc(id)}`, body),
		deleteRepo: (id, { checkoutOnly = false } = {}) => call('DELETE', `/repos/${enc(id)}${checkoutOnly ? '?checkout=only' : ''}`, undefined, { timeout: 60000 }),
		estimate: id => call('GET', `/repos/${enc(id)}/estimate`),
		startScan: (id, { kind = 'full', batch = false } = {}) => call('POST', `/repos/${enc(id)}/scans`, { kind, ...(batch ? { batch: true } : {}) }),
		listScans: params => call('GET', `/scans${query(params)}`),
		getScan: async id => (await call('GET', `/scans/${enc(id)}`)).scan,
		stopScan: id => call('DELETE', `/scans/${enc(id)}`, undefined, { timeout: 60000 }),
		listFindings: params => call('GET', `/findings${query(params)}`),
		getFinding: id => call('GET', `/findings/${enc(id)}`),
		patchFinding: (id, body) => call('PATCH', `/findings/${enc(id)}`, body),
		fix: id => call('POST', `/findings/${enc(id)}/fix`, undefined, { timeout: 180000 }),
		agent: id => call('POST', `/findings/${enc(id)}/agent`),
		fixPr: id => call('POST', `/findings/${enc(id)}/fix-pr`, undefined, { timeout: 180000 }),
		dependencies: repo => call('GET', `/dependencies${query({ repo })}`),
		listProviders: () => call('GET', '/providers'),
		addProvider: body => call('POST', '/providers', body),
		testProvider: id => call('POST', `/providers/${enc(id)}/test`, undefined, { timeout: 90000 }),
		deleteProvider: id => call('DELETE', `/providers/${enc(id)}`),
		settings: () => call('GET', '/settings'),
		updateSettings: body => call('PATCH', '/settings', body),
		importSarif: (id, document) => call('POST', `/repos/${enc(id)}/sarif`, document, { timeout: 120000 }),
		exportRepo: (id, format) => call('GET', `/repos/${enc(id)}/export?format=${format}`, undefined, { timeout: 120000 }),

		// A repository is named by its id or by its name. One list call settles it.
		async resolveRepo(reference) {
			const { repos } = await api.listRepos();
			const text = String(reference), lower = text.toLowerCase();
			const found = repos.find(repo => repo.id === text) || repos.find(repo => repo.name.toLowerCase() === lower) || repos.find(repo => repo.id === lower);
			if (found) return found;
			throw new CStateError(repos.length ? `No repository named ${text}. Known repositories: ${repos.map(repo => repo.id).join(', ')}.`
				: `No repository named ${text}. MonitorBot has none yet: add one with cstate security repos add.`, { status: 404 });
		},

		// Lists findings and follows next_cursor. Without all, it reads one page.
		// With all, it joins the pages into one answer in the same shape as one page.
		async findings(params, { limit, all = false, cursor } = {}) {
			const base = { ...params, limit: all ? 200 : limit };
			let page = await api.listFindings({ ...base, cursor });
			if (!all) return page;
			const findings = [...page.findings], seen = new Set();
			while (page.next_cursor && !seen.has(page.next_cursor) && seen.size < 1000) {
				seen.add(page.next_cursor);
				page = await api.listFindings({ ...base, cursor: page.next_cursor });
				findings.push(...page.findings);
			}
			return { ...page, findings, next_cursor: null };
		},

		// Polls a scan until it ends or the time is up. A dropped connection is retried until the deadline.
		// Returns { scan, timedOut }. onTick gets every scan answer.
		async follow(scan, { timeout = 1800, onTick, now = Date.now, pause = wait } = {}) {
			const deadline = now() + timeout * 1000;
			let failure;
			onTick?.(scan);
			while (!terminalScanStates.includes(scan.state)) {
				const left = deadline - now();
				if (left <= 0) break;
				await pause(Math.min(left, scan.state === 'waiting' ? 15000 : 2000));
				try { scan = await api.getScan(scan.id); failure = undefined; onTick?.(scan); }
				catch (error) { if (!transient(error)) throw error; failure = error; }
			}
			if (!terminalScanStates.includes(scan.state) && failure) throw failure;
			return { scan, timedOut: !terminalScanStates.includes(scan.state) };
		},
	};
	return api;
}

export const endReasons = {
	budget: 'it reached a budget cap', limit_size: 'the repository is over the size limit', limit_files: 'the repository is over the file count limit',
	limit_time: 'it reached the time limit', stopped: 'a person stopped it', no_ai: 'no AI provider is set, so the AI steps were skipped',
	batch_failed: 'the provider batch job failed or expired', error: 'an error stopped it',
};

// The hand-off prompt of MonitorBot plus the steps of the team skill fix-security-finding
// (monitorbot/examples/skills/fix-security-finding/SKILL.md), so a pasted prompt and the skill say the same.
export const handoffRules = [
	'How to work (the team skill "fix-security-finding" has the same steps):',
	'1. Open the file and confirm the problem is still there. If the code changed, say so and stop.',
	'2. Make the smallest change that removes the problem. Do not refactor, rename or touch unrelated code.',
	'   - Injection: use placeholders or an argument array, never string building.',
	'   - Secret: remove it from the code, load it from the environment, and tell the owner to revoke it at the provider. Removing it from the code does not make it safe.',
	'   - Dependency advisory: raise the package to the fixed version, then update the lockfile with the project\'s own package manager.',
	'3. Run the project\'s own check for the area you changed. Report the result as it is.',
	'4. Do not dismiss or snooze the finding yourself. A person decides that in the console.',
	'5. Finish with one short note: what you changed, why it removes the problem, and what you did not check.',
].join('\n');
