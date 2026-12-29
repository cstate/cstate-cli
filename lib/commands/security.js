import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import chalk from 'chalk';
import { createClient, resolveConfig, seconds, CStateError } from '../agent/client.js';
import { registerWatch } from './security-watch.js';
import { createSecurityApi, severities, severityRank, scanKinds, findingStates, findingKinds, verdicts, reachabilities, endReasons, handoffRules } from '../agent/security.js';

// ---------- output helpers ----------
const print = value => console.log(JSON.stringify(value, null, 2));
const api = options => createSecurityApi(createClient(resolveConfig(options)));
const colorOn = stream => !!stream.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const paint = (stream = process.stdout) => new chalk.Instance({ level: colorOn(stream) ? 1 : 0 });
const severityPaint = (name, c) => ({ critical: c.red.bold, high: c.red, medium: c.yellow, low: c.blue, info: c.dim })[name] || (text => text);
const usd = cents => {
	if (cents === undefined || cents === null) return '-';
	const [whole, fraction = ''] = (cents / 100).toFixed(4).replace(/0+$/, '').split('.');
	return `$${whole}.${fraction.padEnd(2, '0')}`;
};
const when = iso => iso ? String(iso).slice(0, 16).replace('T', ' ') : '-';
const span = ms => { const total = Math.round(ms / 1000); return total < 60 ? `${total} s` : `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`; };
const clip = (text, max) => max > 1 && text.length > max ? text.slice(0, max - 1) + '…' : text;
const plural = (count, one, many = one + 's') => `${count} ${count === 1 ? one : many}`;
const where = finding => finding.file ? `${finding.file}${finding.start_line ? `:${finding.start_line}` : ''}` : finding.asset?.name || '-';
const countsLine = counts => severities.map(name => `${counts?.[name] ?? 0} ${name}`).join(', ');
const stateWord = finding => finding.state === 'open' && finding.verdict !== 'confirmed' ? 'unconfirmed' : finding.state;
const reach = finding => finding.reachability?.state?.replace('_', ' ') || '-';

// Aligned columns. A column is { head, get, right, paint }. The last column is cut to the terminal width on a TTY only.
function table(rows, columns, stream = process.stdout) {
	const c = paint(stream), cells = rows.map(row => columns.map(column => String(column.get(row) ?? '')));
	const widths = columns.map((column, index) => Math.max(column.head.length, ...cells.map(cell => cell[index].length)));
	const last = columns.length - 1, fit = stream.isTTY && stream.columns ? stream.columns : 0;
	const line = (values, styled) => {
		let used = 0;
		return values.map((value, index) => {
			const column = columns[index];
			if (index === last && !column.right) { const room = fit ? Math.max(8, fit - used - 1) : 0; return room ? clip(value, room) : value; }
			const padded = column.right ? value.padStart(widths[index]) : value.padEnd(widths[index]);
			used += widths[index] + 2;
			return styled && column.paint ? column.paint(padded, c) : padded;
		}).join('  ').trimEnd();
	};
	console.log(c.bold(line(columns.map(column => column.head), false)));
	cells.forEach(values => console.log(line(values, true)));
}
const sevColumn = { head: 'SEVERITY', get: row => row.severity, paint: (text, c) => severityPaint(text.trim(), c)(text) };

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	return Buffer.concat(chunks).toString('utf8');
}
async function confirm(question) {
	if (!process.stdin.isTTY) return false;
	const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
	try { return /^y(es)?$/i.test((await rl.question(`${question} (y/N) `)).trim()); } finally { rl.close(); }
}
// A secret comes from an environment variable or from stdin. A value on the command line works but gets a warning.
async function secretFrom({ env, stdin, inline }, flags) {
	const given = [env !== undefined, stdin === true, inline !== undefined].filter(Boolean).length;
	if (!given) return undefined;
	if (given > 1) throw new CStateError(`Use only one of ${flags.env}, ${flags.stdin} and ${flags.inline}.`);
	if (env !== undefined) {
		const value = process.env[env];
		if (!value?.trim()) throw new CStateError(`The environment variable ${env} is empty or not set.`);
		return value.trim();
	}
	if (stdin) {
		if (process.stdin.isTTY) throw new CStateError(`${flags.stdin} reads a pipe, for example: printenv NAME | cstate security ...`);
		const value = (await readStdin()).trim();
		if (!value) throw new CStateError('Nothing arrived on stdin.');
		return value;
	}
	console.error(`Warning: ${flags.inline} puts the secret in your shell history and in the process list. Use ${flags.env} or ${flags.stdin}.`);
	return inline;
}
const limitOf = (value, max, name = '--limit') => {
	if (value === undefined) return undefined;
	const number = Number(value);
	if (!Number.isInteger(number) || number < 1 || number > max) throw new CStateError(`${name} must be a whole number from 1 to ${max}.`);
	return number;
};
const oneOf = (value, list, name) => {
	if (value !== undefined && !list.includes(value)) throw new CStateError(`${name} must be ${list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : list[0]}.`);
	return value;
};
const dollarsToCents = (value, name) => {
	if (value === 'none') return null;
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0 || number > 100000) throw new CStateError(`${name} is an amount in US dollars from 0 to 100000, for example 2.50.`);
	return Math.round(number * 10000) / 100;
};

// ---------- scan progress ----------
function scanDetail(scan) {
	if (scan.state === 'waiting' && scan.waiting) return `Waiting for the provider (${scan.waiting.step}, ${plural(scan.waiting.requests, 'request')}). Batch results take up to 24 hours.`
		+ (scan.waiting.next_check_at ? ` Next check ${when(scan.waiting.next_check_at).slice(11)} UTC.` : '');
	return [scan.label || scan.state, scan.total_units ? `${scan.done_units}/${scan.total_units}` : '', scan.cost_cents ? usd(scan.cost_cents) : ''].filter(Boolean).join('  ');
}
const scanLine = (scan, elapsed) => [scan.repo_name || scan.repo_id, scanDetail(scan), elapsed === undefined ? '' : span(elapsed)].filter(Boolean).join('  ');
// One line that updates in place on a terminal. Without a terminal it prints a plain line when something changes.
function progressReporter(stream = process.stderr, now = Date.now) {
	const live = !!stream.isTTY, begun = now();
	let key = '', printed = 0, shown = false;
	return {
		tick(scan) {
			const plain = scanLine(scan);
			if (live) { stream.write(`\r\x1b[2K${clip(scanLine(scan, now() - begun), (stream.columns || 80) - 1)}`); shown = true; }
			else if (plain !== key || now() - printed > 300000) { stream.write(plain + '\n'); printed = now(); }
			key = plain;
		},
		end() { if (live && shown) stream.write('\r\x1b[2K'); },
	};
}
function scanVerdict(scan) {
	const counts = scan.counts || {};
	const result = `${counts.opened ?? 0} opened, ${counts.fixed ?? 0} fixed, ${counts.refuted ?? 0} refuted. Cost ${usd(scan.cost_cents)}.`;
	if (scan.state === 'done') return `Scan ${scan.id} is done: ${result}`;
	if (scan.state === 'partial') return `Scan ${scan.id} ended early because ${endReasons[scan.end_reason] || scan.end_reason || 'of a limit'}: ${result}`;
	return `Scan ${scan.id} failed${scan.error ? `: ${scan.error}` : '.'}`;
}
const scanExit = { done: 0, partial: 1, failed: 2 };

// ---------- status ----------
export async function securityStatusCmd(options) {
	const security = api(options), overview = await security.overview();
	if (options.json) return print(overview);
	if (overview.enabled === false) return console.log(overview.message || 'Security scanning is off on this MonitorBot.');
	const { repos } = await security.listRepos(), counts = overview.counts || {};
	const open = severities.reduce((sum, name) => sum + (counts.open?.[name] || 0), 0);
	console.log(`cState Security: ${plural(overview.repos, 'repository', 'repositories')}.`);
	console.log(open ? `Open findings: ${countsLine(counts.open)}.` : 'Open findings: none in the last scan.');
	console.log(`Not confirmed: ${counts.unconfirmed ?? 0}. Dismissed: ${counts.dismissed ?? 0}. Snoozed: ${counts.snoozed ?? 0}. Fixed: ${counts.fixed ?? 0}.`);
	const scans = repos.map(repo => repo.last_scan).filter(Boolean).sort((a, b) => String(b.ended_at || b.started_at).localeCompare(String(a.ended_at || a.started_at)));
	console.log(scans.length ? `Last scan: ${scans[0].repo_name}, ${scans[0].state}, ${when(scans[0].ended_at || scans[0].started_at)} UTC.` : 'Last scan: none yet.');
	for (const scan of overview.running || []) console.log(`Running: ${scanLine(scan)}`);
	console.log(`Spend in ${overview.spend.month}: ${usd(overview.spend.cents)} of the ${usd(overview.spend.cap_cents)} monthly cap.`);
	console.log(overview.ai?.configured ? `AI: on, ${plural(overview.ai.providers, 'provider')}.` : 'AI: off. The dependency, secret and pattern steps still run. Add a provider with: cstate security providers add <kind>');
	const tools = overview.tools || {};
	console.log(`Tools: git ${tools.git ? 'yes' : 'no'}, gitleaks ${tools.gitleaks ? 'yes' : 'no'}, opengrep ${tools.opengrep ? 'yes' : 'no'}.`);
	if (overview.last_watch_at) console.log(`Advisory watch ran: ${when(overview.last_watch_at)} UTC.`);
}

// ---------- repositories ----------
export async function reposListCmd(options) {
	const result = await api(options).listRepos();
	if (options.json) return print(result);
	if (!result.repos.length) return console.log('No repositories. Add one with: cstate security repos add <url> --confirm-rights');
	table(result.repos, [
		{ head: 'ID', get: repo => repo.id }, { head: 'BRANCH', get: repo => repo.default_branch }, { head: 'SCHEDULE', get: repo => repo.schedule },
		{ head: 'AI', get: repo => repo.ai_enabled ? 'on' : 'off' },
		...['critical', 'high', 'medium', 'low'].map(name => ({ head: ({ critical: 'CRIT', high: 'HIGH', medium: 'MED', low: 'LOW' })[name], get: repo => repo.counts?.[name] ?? 0, right: true })),
		{ head: 'LAST SCAN (UTC)', get: repo => repo.last_scan ? `${when(repo.last_scan.ended_at || repo.last_scan.started_at)} ${repo.last_scan.state}` : 'never' },
		{ head: 'SPEND', get: repo => usd(repo.spend_month_cents), right: true }, { head: 'URL', get: repo => repo.url },
	]);
}

const tokenFlags = { env: '--token-env', stdin: '--token-stdin', inline: '--git-token' };
async function repoSecret(options) {
	if (!options.sshKey) return secretFrom({ env: options.tokenEnv, stdin: options.tokenStdin, inline: options.gitToken }, tokenFlags);
	if (options.tokenEnv !== undefined || options.tokenStdin || options.gitToken !== undefined) throw new CStateError('Use either --ssh-key or a token, not both.');
	let key;
	try { key = fs.readFileSync(options.sshKey, 'utf8'); } catch (error) { throw new CStateError(`Cannot read the key file ${options.sshKey} (${error.code || error.name}).`); }
	if (!key.includes('PRIVATE KEY')) throw new CStateError(`${options.sshKey} does not look like a private deploy key.`);
	return key.endsWith('\n') ? key : key + '\n';
}

export async function reposAddCmd(url, options) {
	if (options.path && (options.sshKey || options.tokenEnv !== undefined || options.tokenStdin || options.gitToken !== undefined)) throw new CStateError('A local path takes no token or key.');
	if (options.path && !path.isAbsolute(url)) throw new CStateError('--path needs an absolute path on the MonitorBot server, for example /srv/repos/api.');
	if (!options.path && !options.sshKey && /^(ssh:\/\/|git@)/.test(url)) throw new CStateError('An SSH URL needs a deploy key. Add --ssh-key <path to the private key file>.');
	const name = options.name || url.replace(/\/+$/, '').split(/[/:]/).pop().replace(/\.git$/, '');
	if (!/^[\w][\w .-]{0,59}$/.test(name)) throw new CStateError('Give the repository a name with --name: up to 60 letters, digits, spaces, dots and dashes.');
	const budget = options.budget === undefined ? undefined : dollarsToCents(options.budget, '--budget');
	const secret = await repoSecret(options);
	if (!options.confirmRights && !await confirm(`Do you have the right to scan the code in ${url}?`)) throw new CStateError('Add --confirm-rights to state that you have the right to scan this code.');
	const body = { name, url, auth_kind: options.path ? 'local' : options.sshKey ? 'ssh' : 'token', confirm_rights: true,
		...(options.branch ? { default_branch: options.branch } : {}), ...(options.schedule ? { schedule: oneOf(options.schedule, ['daily', 'weekly', 'manual'], '--schedule') } : {}),
		...(options.ai ? { ai_enabled: true } : {}), ...(budget !== undefined ? { budget_month_cents: budget } : {}), ...(secret ? { secret } : {}) };
	const { repo } = await api(options).createRepo(body);
	if (options.json) return print({ repo });
	console.log(`Added repository ${repo.id}.${repo.secret_hint ? ` Secret stored (ends ${repo.secret_hint}); MonitorBot never shows it again.` : ''}`);
	if (repo.ai_enabled) console.log('AI scanning is on. Scans may use your AI key, within the budget caps.');
	console.log(repo.last_scan ? `A first scan is queued. Follow it with: cstate security scan show ${repo.last_scan.id}` : 'Start a scan with: cstate security scan ' + repo.id);
}

export async function reposEditCmd(reference, options) {
	const security = api(options), repo = await security.resolveRepo(reference);
	const secret = await repoSecret(options);
	const body = {
		...(options.name !== undefined ? { name: options.name } : {}), ...(options.gitUrl !== undefined ? { url: options.gitUrl } : {}), ...(options.branch !== undefined ? { default_branch: options.branch } : {}),
		...(options.schedule !== undefined ? { schedule: oneOf(options.schedule, ['daily', 'weekly', 'manual'], '--schedule') } : {}), ...(options.ai !== undefined ? { ai_enabled: options.ai } : {}),
		...(options.budget !== undefined ? { budget_month_cents: dollarsToCents(options.budget, '--budget') } : {}), ...(options.notes !== undefined ? { notes: options.notes } : {}),
		...(secret !== undefined ? { secret } : {}), ...(options.clearSecret ? { secret: '' } : {}),
	};
	if (!Object.keys(body).length) throw new CStateError('Nothing to change. Give an option such as --branch, --schedule or --no-ai.');
	const result = await security.updateRepo(repo.id, body);
	if (options.json) return print(result);
	console.log(`Updated repository ${result.repo.id}.`);
}

export async function reposDeleteCmd(reference, options) {
	const security = api(options), repo = await security.resolveRepo(reference);
	if (!options.checkout && !options.yes && !await confirm(`Delete repository ${repo.id} and all of its findings? This cannot be undone.`))
		throw new CStateError('Add --yes to delete the repository and its findings. This cannot be undone. --checkout removes only the local copy of the code.');
	const result = await security.deleteRepo(repo.id, { checkoutOnly: !!options.checkout });
	if (options.json) return print(result);
	console.log(options.checkout ? `Removed the checkout of ${repo.id}. Its findings stay. The next scan fetches the code again.` : `Deleted repository ${repo.id} and its findings.`);
}

// ---------- scans ----------
function printEstimate(repo, estimate, kind) {
	console.log(`Cost estimate for ${repo.id}, scan kind ${kind}:`);
	if (kind === 'advisory') return console.log('  An advisory scan uses no AI and costs nothing.');
	if (!estimate.available) return console.log('  No estimate yet. Run one scan first so MonitorBot can measure the repository.');
	if (!estimate.ai) return console.log(`  AI scanning is off for this repository, or no provider is set. The scan costs nothing and runs ${plural(estimate.units, 'unit')} of static steps.`);
	console.log(`  Live:   ${usd(estimate.cents_low)} to ${usd(estimate.cents_high)}`);
	console.log(estimate.batch?.available ? `  Batch:  ${usd(estimate.batch.cents_low)} to ${usd(estimate.batch.cents_high)} (half price; results take up to 24 hours)`
		: '  Batch:  not available. It needs a Claude, OpenAI or Gemini provider.');
	console.log(`  Tokens: ${estimate.tokens_low} to ${estimate.tokens_high} in ${plural(estimate.units, 'unit')}`);
	console.log(`  Scan cap: ${usd(estimate.cap_cents)}. ${estimate.within_cap ? 'The high estimate is within the cap.' : 'The high estimate is over the cap: the scan may stop early.'}`);
	console.log('  These are estimates from token counts. The provider invoice is the truth.');
}

// Exit 0 done, 1 partial, 2 failed, 3 still running when --timeout ended. Without --wait it exits 0 after the start.
export async function scanStartCmd(reference, options) {
	const kind = oneOf(options.kind ?? 'full', scanKinds, '--kind');
	const timeout = seconds(options.timeout, '--timeout', { fallback: options.batch ? 90000 : 1800, max: 172800 });
	const security = api(options), repo = await security.resolveRepo(reference);
	if (options.estimate) {
		const estimate = await security.estimate(repo.id);
		if (options.json) return print(estimate);
		return printEstimate(repo, estimate, kind);
	}
	const { scan } = await security.startScan(repo.id, { kind, batch: options.batch });
	const output = { scan };
	if (!options.json) {
		if (scan.state !== 'queued' || scan.kind !== kind) console.log(`A ${scan.kind} scan of ${repo.id} is already ${scan.state}. Following that one.`);
		console.log(`Scan ${scan.id} on ${repo.id}: ${scan.kind}, ${scan.mode}.`);
		if (scan.mode === 'batch') console.log('Batch mode: the AI steps go to the provider\'s batch API at half the price. Results take up to 24 hours, often much sooner. The scan holds no slot while it waits.');
		else if (options.batch) console.log('Batch mode was not used. It applies only to full scans of a repository that has AI on.');
		if (!options.wait) console.log(`Follow it with: cstate security scan show ${scan.id}`);
	}
	if (!options.wait) { if (options.json) print(output); return; }
	const progress = progressReporter();
	let result;
	try { result = await security.follow(scan, { timeout, onTick: progress.tick }); } finally { progress.end(); }
	if (options.json) print({ scan: result.scan, timed_out: result.timedOut });
	if (result.timedOut) {
		console.error(`Still ${result.scan.state === 'waiting' ? 'waiting for the provider' : 'running'} after ${span(timeout * 1000)}. The scan carries on by itself. Check it with: cstate security scan show ${scan.id}`);
		process.exitCode = 3; return;
	}
	if (!options.json) console.log(scanVerdict(result.scan));
	process.exitCode = scanExit[result.scan.state];
}

export async function scansListCmd(options) {
	const security = api(options), repo = options.repo ? (await security.resolveRepo(options.repo)).id : undefined;
	const result = await security.listScans({ repo, state: oneOf(options.state, ['running', 'ended'], '--state'), limit: limitOf(options.limit, 100) });
	if (options.json) return print(result);
	if (!result.scans.length) return console.log('No scans.');
	table(result.scans, [
		{ head: 'ID', get: scan => scan.id }, { head: 'REPO', get: scan => scan.repo_name }, { head: 'KIND', get: scan => scan.kind }, { head: 'MODE', get: scan => scan.mode },
		{ head: 'STATE', get: scan => scan.state }, { head: 'PROGRESS', get: scan => scan.total_units ? `${scan.done_units}/${scan.total_units}` : '-', right: true },
		{ head: 'COST', get: scan => usd(scan.cost_cents), right: true }, { head: 'STARTED (UTC)', get: scan => when(scan.started_at) },
	]);
}

export async function scanShowCmd(id, options) {
	const result = await api(options).getScan(id).then(scan => ({ scan }));
	if (options.json) return print(result);
	const scan = result.scan;
	console.log(`${scan.id}  ${scan.repo_name}  ${scan.kind}  ${scan.mode}  ${scan.state}`);
	console.log(`Commit ${scan.commit ? scan.commit.slice(0, 7) : 'none'}. Started ${when(scan.started_at)} UTC${scan.ended_at ? `, ended ${when(scan.ended_at)} UTC` : ''}.`);
	if (!['done', 'partial', 'failed'].includes(scan.state)) console.log(`Now: ${scanDetail(scan)}`);
	console.log(`Opened ${scan.counts?.opened ?? 0}, fixed ${scan.counts?.fixed ?? 0}, refuted ${scan.counts?.refuted ?? 0}. Cost ${usd(scan.cost_cents)} (${scan.tokens_in} tokens in, ${scan.tokens_out} out).`);
	if (scan.end_reason) console.log(`Ended because ${endReasons[scan.end_reason] || scan.end_reason}.`);
	if (scan.error) console.log(`Error: ${scan.error}`);
	if (scan.steps?.length) { console.log(''); table(scan.steps, [{ head: 'STEP', get: step => step.step }, { head: 'STATE', get: step => step.state }, { head: 'TIME', get: step => span(step.ms || 0), right: true }, { head: 'NOTE', get: step => step.note || '' }]); }
}

export async function scanStopCmd(id, options) {
	const { scan } = await api(options).stopScan(id);
	if (options.json) return print({ scan });
	console.log(scan.end_reason === 'stopped' ? `Stopped scan ${scan.id}. It keeps what it confirmed.` : `Scan ${scan.id} is already ${scan.state}.`);
}

// ---------- findings ----------
function findingFilters(options) {
	return { state: options.state === 'all' ? '' : oneOf(options.state, findingStates, '--state'), severity: oneOf(options.severity, severities, '--severity'), kind: oneOf(options.kind, findingKinds, '--kind'),
		verdict: oneOf(options.verdict, verdicts, '--verdict'), reachability: oneOf(options.reachability, reachabilities, '--reachability') };
}
const findingColumns = [
	{ head: 'ID', get: row => row.id }, sevColumn, { head: 'KIND', get: row => row.kind }, { head: 'STATE', get: row => stateWord(row) }, { head: 'REACH', get: reach },
	{ head: 'WHERE', get: where }, { head: 'TITLE', get: row => row.title },
];

export async function findingsListCmd(options) {
	const security = api(options), repo = options.repo ? (await security.resolveRepo(options.repo)).id : undefined;
	const result = await security.findings({ repo, ...findingFilters(options) }, { limit: limitOf(options.limit, 200), all: options.all, cursor: options.cursor });
	if (options.json) return print(result);
	if (!result.findings.length) return console.log(options.state && options.state !== 'open' || options.severity || options.kind || options.verdict || options.reachability || repo ? 'No findings match.' : 'No open findings in the last scan.');
	table(result.findings, findingColumns);
	const open = severities.reduce((sum, name) => sum + (result.counts?.open?.[name] || 0), 0);
	console.log(`\n${plural(result.findings.length, 'finding')} shown. Open and confirmed: ${open ? countsLine(result.counts.open) : 'none'}. Unconfirmed: ${result.counts?.unconfirmed ?? 0}.`);
	if (result.next_cursor) console.log(`More findings exist. Add --all, or continue with --cursor ${result.next_cursor}.`);
}

export async function findingShowCmd(id, options) {
	const result = await api(options).getFinding(id);
	if (options.json) return print(result);
	const f = result.finding, c = paint();
	const field = (label, value) => { if (value !== undefined && value !== null && value !== '') console.log(`${label.padEnd(15)}${value}`); };
	console.log(`${f.id}  ${severityPaint(f.severity, c)(f.severity)}  ${f.kind}  ${stateWord(f)}`);
	console.log(c.bold(f.title));
	console.log('');
	field('Repository', f.repo_name);
	field('Where', f.file ? `${f.file}${f.start_line ? `:${f.start_line}${f.end_line && f.end_line !== f.start_line ? `-${f.end_line}` : ''}` : ''}` : undefined);
	field('Link', f.git_url);
	field('Weakness', f.cwe);
	if (f.component) field('Package', `${f.component.name} ${f.component.version} (${f.component.ecosystem}, ${f.component.direct ? 'direct' : 'transitive'}), ${f.component.fixed_version ? `fixed in ${f.component.fixed_version}` : 'no fixed version known'}`);
	if (f.advisory) field('Advisory', [[f.advisory.id, ...(f.advisory.aliases || [])].join(', '), f.advisory.cvss != null && `CVSS ${f.advisory.cvss}`,
		f.advisory.epss != null && `EPSS ${(f.advisory.epss * 100).toFixed(1)}%`, f.advisory.kev && 'in the CISA KEV list'].filter(Boolean).join('  '));
	if (f.reachability) field('Reachability', `${f.reachability.state.replace('_', ' ')} (${f.reachability.basis} check). ${f.reachability.note || ''}${f.reachability.files?.length ? ` Files: ${f.reachability.files.join(', ')}.` : ''}`.trim());
	const basis = { advisory: 'A published advisory names this package version.', secret: 'The text matches a known token format.', pattern: 'The code matches a known bad pattern.', import: 'Imported from a SARIF file.' };
	field(f.verdict === 'confirmed' ? 'Why confirmed' : 'Not confirmed', f.verifier_note || (f.verdict === 'confirmed' ? basis[f.kind] || 'No note.' : 'The check kept it as plausible.'));
	field('Source', f.source); field('Sink', f.sink); field('Exploit', f.exploit); field('Suggested fix', f.fix);
	if (f.state !== 'open') field(f.state === 'snoozed' ? 'Snoozed' : f.state === 'dismissed' ? 'Dismissed' : 'State', [['dismissed', 'snoozed'].includes(f.state) && f.state_by && `by ${f.state_by}`, f.state === 'snoozed' && (f.snoozed_until ? `until ${when(f.snoozed_until)} UTC` : 'until it is fixed'), ['dismissed', 'snoozed'].includes(f.state) && f.state_reason].filter(Boolean).join(': ') || f.state);
	if (f.excerpt?.length) { console.log('\nCode'); for (const row of f.excerpt) console.log(`  ${String(row.line).padStart(5)} ${row.hit ? '>' : ' '} ${row.text}`); }
	if (f.trace?.length) { console.log('\nTrace'); f.trace.forEach((step, index) => console.log(`  ${index + 1}. ${step.file}:${step.line}  ${step.note}`)); }
	if (f.events?.length) { console.log('\nHistory (UTC)'); for (const event of f.events) console.log(`  ${when(event.at)}  ${event.kind}  by ${event.by}${event.note ? `: ${event.note}` : ''}`); }
}

export async function findingDismissCmd(id, options) {
	const result = await api(options).patchFinding(id, { state: 'dismissed', reason: options.reason });
	if (options.json) return print(result);
	console.log(`Dismissed ${result.finding.id} for good. Undo with: cstate security findings reopen ${result.finding.id}`);
}

// The end of a snooze. null means: until the problem is fixed.
function snoozeEnd({ until, days, hours, untilFixed }) {
	if ([until, days, hours, untilFixed || undefined].filter(value => value !== undefined).length !== 1) throw new CStateError('Give exactly one of --hours N, --days N, --until DATE and --until-fixed.');
	if (untilFixed) return null;
	if (days !== undefined) return new Date(Date.now() + limitOf(days, 3650, '--days') * 86400000).toISOString();
	if (hours !== undefined) return new Date(Date.now() + limitOf(hours, 8760, '--hours') * 3600000).toISOString();
	const time = Date.parse(until);
	if (!/^\d{4}-\d{2}-\d{2}/.test(until) || !Number.isFinite(time)) throw new CStateError('--until is a date such as 2026-12-22, or a date and time such as "2026-12-22 18:00".');
	if (time <= Date.now()) throw new CStateError('--until must be in the future.');
	return new Date(time).toISOString();
}

export async function findingSnoozeCmd(id, options) {
	const until = snoozeEnd(options);
	const result = await api(options).patchFinding(id, { state: 'snoozed', snoozed_until: until, ...(options.reason ? { reason: options.reason } : {}) });
	if (options.json) return print(result);
	console.log(result.finding.snoozed_until ? `Snoozed ${result.finding.id} until ${when(result.finding.snoozed_until)} UTC. If the problem is still there then, it opens again.`
		: `Snoozed ${result.finding.id} until it is fixed. If the problem comes back after that, it opens again.`);
}

export async function findingReopenCmd(id, options) {
	const result = await api(options).patchFinding(id, { state: 'open' });
	if (options.json) return print(result);
	console.log(`Reopened ${result.finding.id}.`);
}

// The diff goes to stdout and nothing else does, so it pipes into git apply.
export async function findingFixCmd(id, options) {
	const result = await api(options).fix(id);
	if (options.json) return print(result);
	if (!result.diff?.trim()) throw new CStateError('MonitorBot returned no patch for this finding.');
	process.stdout.write(result.diff.endsWith('\n') ? result.diff : result.diff + '\n');
	console.error(`${result.note ? `Note: ${result.note}\n` : ''}This diff is a suggestion and changes nothing. Review it before you apply it. The request cost about ${usd(result.cost_cents)} on your AI key.`);
}

export async function findingAgentCmd(id, options) {
	const result = await api(options).agent(id);
	if (options.json) return print(result);
	console.log(`${result.prompt.trimEnd()}\n\n${handoffRules}`);
	console.error(`The finding history now shows "sent to agent" for ${id}.`);
}

export async function findingFixPrCmd(id, options) {
	let result;
	try { result = await api(options).fixPr(id); } catch (error) {
		if (error.status === 404 && /does not have that security route/.test(error.message)) throw new CStateError('This MonitorBot does not offer fix pull requests. Use "cstate security findings fix" or "findings agent" instead.');
		throw error;
	}
	if (options.json) return print(result);
	const url = result.url || result.pr_url || result.pull_request?.url;
	console.log(url ? `Opened a fix pull request: ${url}` : JSON.stringify(result, null, 2));
}

// ---------- dependencies ----------
export async function depsCmd(options) {
	const security = api(options), repo = options.repo ? (await security.resolveRepo(options.repo)).id : undefined;
	const result = await security.dependencies(repo);
	if (options.json) return print(result);
	if (!result.advisories.length) console.log('No open advisories in the last scan.');
	else {
		table(result.advisories, [
			sevColumn, { head: 'PACKAGE', get: row => `${row.package}${row.direct ? '' : ' (transitive)'}` }, { head: 'VERSION', get: row => row.version }, { head: 'FIX', get: row => row.fixed_version || 'none' },
			{ head: 'REACH', get: reach }, { head: 'KEV', get: row => row.kev ? 'yes' : '-' }, { head: 'EPSS', get: row => row.epss == null ? '-' : `${(row.epss * 100).toFixed(1)}%`, right: true },
			{ head: 'REPO', get: row => row.repo_name }, { head: 'ADVISORY', get: row => row.advisory_id },
		]);
		console.log('\nRisk order from MonitorBot: CISA KEV and EPSS above 10% first, then reachability, severity, and direct before transitive packages.');
	}
	if (!options.updates) return;
	console.log('');
	if (!result.updates.length) return console.log('No updates listed.');
	table(result.updates, [
		{ head: 'PACKAGE', get: row => row.package }, { head: 'CURRENT', get: row => row.current }, { head: 'IN RANGE', get: row => row.newest_in_range || '-' }, { head: 'NEWEST', get: row => row.newest || '-' },
		{ head: 'FIXES', get: row => (row.removes || []).join(', ') || '-' }, { head: 'REPO', get: row => row.repo_id },
	]);
}

// ---------- providers ----------
export async function providersListCmd(options) {
	const result = await api(options).listProviders();
	if (options.json) return print(result);
	if (!result.providers.length) return console.log(`No AI provider. Without one, scans run the dependency, secret and pattern steps only.\nKinds: ${result.kinds.map(kind => kind.kind).join(', ')}. Add one with: cstate security providers add <kind> --key-env NAME`);
	table(result.providers, [
		{ head: 'ID', get: p => p.id }, { head: 'KIND', get: p => p.kind }, { head: 'TRIAGE MODEL', get: p => p.triage_model }, { head: 'REVIEW MODEL', get: p => p.review_model },
		{ head: 'BATCH', get: p => p.batch_supported ? (p.batch ? 'on' : 'off') : 'n/a' }, { head: 'KEY', get: p => p.key_hint }, { head: 'REAL FINDINGS', get: p => p.quality?.share == null ? '-' : `${Math.round(p.quality.share * 100)}% of ${p.quality.confirmed}` },
	]);
	for (const provider of result.providers) { console.log(`\n${provider.id}: ${provider.retention_note}`); if (provider.quality?.warning) console.log(`Warning: ${provider.quality.warning}`); }
}

const keyFlags = { env: '--key-env', stdin: '--key-stdin', inline: '--key' };
export async function providersAddCmd(kind, options) {
	const key = await secretFrom({ env: options.keyEnv, stdin: options.keyStdin, inline: options.key }, keyFlags);
	if (!key) throw new CStateError('Give the provider key with --key-env NAME or --key-stdin.');
	const body = { kind, key, ...(options.triageModel ? { triage_model: options.triageModel } : {}), ...(options.reviewModel ? { review_model: options.reviewModel } : {}),
		...(options.batch !== undefined ? { batch: options.batch } : {}), ...(options.zdr ? { zdr: true } : {}) };
	const { provider } = await api(options).addProvider(body);
	if (options.json) return print({ provider });
	console.log(`Added provider ${provider.id} (${provider.name}). Key ends ${provider.key_hint}; MonitorBot never shows it again.`);
	console.log(`Models: triage ${provider.triage_model}, review ${provider.review_model}. Batch: ${provider.batch_supported ? (provider.batch ? 'on' : 'off') : 'not offered'}.`);
	console.log(`Data use: ${provider.retention_note}`);
	console.log(`Check the key with: cstate security providers test ${provider.id}`);
}

export async function providersTestCmd(id, options) {
	const result = await api(options).testProvider(id);
	if (options.json) print(result);
	else if (result.ok) console.log(`Provider ${id} works: model ${result.model}, ${result.latency_ms} ms. ${result.retention_note || ''}`.trim());
	else console.log(`Provider ${id} failed: ${result.error}`);
	if (!result.ok) process.exitCode = 1;
}

export async function providersDeleteCmd(id, options) {
	if (!options.yes && !await confirm(`Delete provider ${id}? Scans then run without AI until you add another.`)) throw new CStateError('Add --yes to delete the provider. Scans then run without AI until you add another.');
	const result = await api(options).deleteProvider(id);
	if (options.json) return print(result);
	console.log(`Deleted provider ${id}.`);
}

// ---------- budget ----------
const alertFlags = { criticalPush: 'critical_push', secretPush: 'secret_push', pageOncall: 'page_oncall', scanFailedInbox: 'scan_failed_inbox' };
export async function budgetShowCmd(options) {
	const security = api(options), settings = await security.settings();
	if (options.json) return print(settings);
	const { budgets, alerts } = settings, overview = await security.overview().catch(() => null);
	console.log('Budget caps (US dollars; MonitorBot stops a scan at a cap and keeps what it confirmed):');
	console.log(`  Per scan:                ${usd(budgets.scan_cents)}`);
	console.log(`  Per repository a month:  ${usd(budgets.repo_month_cents)}`);
	console.log(`  Whole workspace a month: ${usd(budgets.workspace_month_cents)}`);
	if (overview?.spend) console.log(`Spent in ${overview.spend.month}: ${usd(overview.spend.cents)}. The numbers are estimates; the provider invoice is the truth.`);
	console.log('Alert rules:');
	console.log(`  Push for a critical or KEV finding: ${alerts.critical_push ? 'on' : 'off'}`);
	console.log(`  Push for a secret in the default branch: ${alerts.secret_push ? 'on' : 'off'}`);
	console.log(`  Page the person on call: ${alerts.page_oncall ? 'on' : 'off'}`);
	console.log(`  Inbox item when a scan fails: ${alerts.scan_failed_inbox ? 'on' : 'off'}`);
	console.log(`  Digest of medium and low findings: ${alerts.digest}`);
}

export async function budgetSetCmd(options) {
	const body = {};
	for (const [field, value, flag] of [['scan_cents', options.scan, '--scan'], ['repo_month_cents', options.repoMonth, '--repo-month'], ['workspace_month_cents', options.workspaceMonth, '--workspace-month']]) {
		if (value === undefined) continue;
		const amount = dollarsToCents(value, flag);
		if (amount === null) throw new CStateError(`${flag} is an amount in US dollars. Use 0 to stop all AI spend.`);
		(body.budgets ||= {})[field] = amount;
	}
	for (const [flag, field] of Object.entries(alertFlags)) if (options[flag] !== undefined) {
		const name = `--${flag.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())}`;
		(body.alerts ||= {})[field] = oneOf(options[flag], ['on', 'off'], name) === 'on';
	}
	if (options.digest !== undefined) (body.alerts ||= {}).digest = oneOf(options.digest, ['off', 'daily', 'weekly'], '--digest');
	if (!Object.keys(body).length) throw new CStateError('Nothing to change. Give --scan, --repo-month, --workspace-month, or an alert option such as --critical-push on.');
	const settings = await api(options).updateSettings(body);
	if (options.json) return print(settings);
	console.log(`Saved. Caps: ${usd(settings.budgets.scan_cents)} a scan, ${usd(settings.budgets.repo_month_cents)} a repository a month, ${usd(settings.budgets.workspace_month_cents)} for the workspace a month.`);
}

// ---------- SARIF and SBOM ----------
export async function sarifImportCmd(reference, file, options) {
	const security = api(options), repo = await security.resolveRepo(reference);
	let text;
	try { text = file === '-' ? await readStdin() : fs.readFileSync(file, 'utf8'); } catch (error) { throw new CStateError(`Cannot read ${file} (${error.code || error.name}).`); }
	if (Buffer.byteLength(text) > 10 * 1024 * 1024) throw new CStateError('MonitorBot accepts a SARIF file up to 10 MB.');
	let document;
	try { document = JSON.parse(text); } catch { throw new CStateError(`${file === '-' ? 'The input' : file} is not valid JSON.`); }
	if (!Array.isArray(document?.runs)) throw new CStateError(`${file === '-' ? 'The input' : file} is not a SARIF document: it has no "runs" list.`);
	const result = await security.importSarif(repo.id, document);
	if (options.json) return print(result);
	console.log(`Imported ${result.imported}, updated ${result.updated}, skipped ${result.skipped} in ${repo.id}.`);
}

async function exportCmd(reference, format, label, options) {
	const security = api(options), repo = await security.resolveRepo(reference);
	const document = await security.exportRepo(repo.id, format), text = JSON.stringify(document, null, 2) + '\n';
	if (!options.out) return void process.stdout.write(text);
	try { fs.writeFileSync(options.out, text); } catch (error) { throw new CStateError(`Cannot write ${options.out} (${error.code || error.name}).`); }
	console.log(`Wrote ${label} for ${repo.id} to ${options.out}.`);
}
export const sarifExportCmd = (reference, options) => exportCmd(reference, 'sarif', 'SARIF 2.1.0', options);
export const sbomExportCmd = (reference, options) => exportCmd(reference, 'cyclonedx', 'a CycloneDX SBOM', options);

// ---------- ci ----------
const failLevels = ['critical', 'high', 'medium', 'low', 'none'];
// Exit 0 when nothing at or above --fail-on remains open, 1 when something does, 2 when the scan failed, 3 when it was still running at --timeout.
// A scan that ends early (partial) is judged by its findings and prints a warning.
export async function ciCmd(options) {
	const failOn = oneOf(options.failOn ?? 'high', failLevels, '--fail-on');
	const timeout = seconds(options.timeout, '--timeout', { fallback: 1800, max: 86400 });
	const security = api(options);
	let repo;
	if (options.repo) repo = await security.resolveRepo(options.repo);
	else {
		const { repos } = await security.listRepos();
		if (repos.length !== 1) throw new CStateError(repos.length ? `Name the repository with --repo. Known repositories: ${repos.map(item => item.id).join(', ')}.` : 'MonitorBot has no repository yet. Add one with: cstate security repos add');
		repo = repos[0];
	}
	if (repo.ai_enabled && !options.ai) throw new CStateError(`Repository ${repo.id} has AI scanning on, so this scan would use your AI key. Add --ai to allow that, or turn AI off with: cstate security repos edit ${repo.id} --no-ai`);
	if (options.ai && !repo.ai_enabled) console.error(`Note: AI scanning is off for ${repo.id}, so only the dependency, secret and pattern steps run.`);
	if (options.ai && repo.ai_enabled) {
		const estimate = await security.estimate(repo.id).catch(() => null);
		if (estimate?.ai) console.error(`AI scan estimate: ${usd(estimate.cents_low)} to ${usd(estimate.cents_high)}, scan cap ${usd(estimate.cap_cents)}.`);
	}
	const { scan: started } = await security.startScan(repo.id, { kind: 'full' });
	const progress = progressReporter();
	let result;
	try { result = await security.follow(started, { timeout, onTick: progress.tick }); } finally { progress.end(); }
	const scan = result.scan, stopped = (code, message) => {
		process.exitCode = code;
		if (options.json) print({ scan, repo: repo.id, fail_on: failOn, new_only: !!options.newOnly, counts: null, failing: [], timed_out: result.timedOut, exit_code: code });
		console.error(message);
	};
	if (result.timedOut) return stopped(3, `The scan is still ${scan.state} after ${span(timeout * 1000)}. Check it with: cstate security scan show ${scan.id}`);
	if (scan.state === 'failed') return stopped(2, scanVerdict(scan));
	const page = await security.findings({ repo: repo.id, state: 'open', verdict: 'confirmed' }, { all: true });
	const begun = Date.parse(scan.started_at);
	const fresh = page.findings.filter(finding => Date.parse(finding.first_seen) >= begun);
	const judged = options.newOnly ? fresh : page.findings;
	const failing = failOn === 'none' ? [] : judged.filter(finding => severityRank[finding.severity] <= severityRank[failOn]);
	if (options.sarifOut) {
		const document = await security.exportRepo(repo.id, 'sarif');
		try { fs.writeFileSync(options.sarifOut, JSON.stringify(document, null, 2) + '\n'); } catch (error) { throw new CStateError(`Cannot write ${options.sarifOut} (${error.code || error.name}).`); }
	}
	const tally = list => Object.fromEntries(severities.map(name => [name, list.filter(finding => finding.severity === name).length]));
	process.exitCode = failing.length ? 1 : 0;
	if (options.json) return print({ scan, repo: repo.id, fail_on: failOn, new_only: !!options.newOnly, counts: { open: tally(page.findings), new: tally(fresh) }, failing, exit_code: process.exitCode });
	console.log(scanVerdict(scan));
	if (scan.state === 'partial') console.log('Warning: the scan ended early, so the list below can be incomplete.');
	console.log('');
	table(severities.map(name => ({ severity: name, open: page.findings.filter(finding => finding.severity === name).length, fresh: fresh.filter(finding => finding.severity === name).length })), [
		{ head: 'SEVERITY', get: row => row.severity, paint: (text, c) => severityPaint(text.trim(), c)(text) }, { head: 'OPEN', get: row => row.open, right: true }, { head: 'NEW', get: row => row.fresh, right: true },
	]);
	console.log('Open means confirmed and not dismissed, snoozed or fixed. New means first seen in this scan.');
	if (options.sarifOut) console.log(`SARIF written to ${options.sarifOut}.`);
	if (failOn === 'none') return console.log('Not failing on findings (--fail-on none).');
	if (!failing.length) return console.log(`No ${options.newOnly ? 'new ' : ''}findings at or above ${failOn}.`);
	console.log('');
	table(failing.slice(0, 15), findingColumns);
	if (failing.length > 15) console.log(`... and ${failing.length - 15} more: cstate security findings --repo ${repo.id} --severity ${failOn}`);
	console.log(`\n${plural(failing.length, 'finding')} at or above ${failOn} ${options.newOnly ? 'first seen in this scan' : 'remain open'}. Exit code 1.`);
}

// ---------- command tree ----------
export function registerSecurity(program, remote) {
	const security = program.command('security')
		.description('Repository security: advisories, secrets, code patterns and AI-confirmed findings from MonitorBot (needs the security scope)');
	const json = (command, text = 'Print the MonitorBot JSON unchanged') => command.option('--json', text);
	const leaf = (parent, spec, description, options = {}) => remote(parent.command(spec, options)).description(description);

	json(leaf(security, 'status', 'Open findings by severity, last scan, spend this month and whether AI is on')).action(securityStatusCmd);

	const repos = security.command('repos').description('List (default), add, edit and delete the repositories MonitorBot scans');
	json(leaf(repos, 'list', 'List repositories with open counts and the last scan', { isDefault: true })).allowExcessArguments(false).action(reposListCmd);
	json(leaf(repos, 'add', 'Add a repository and start its first scan'))
		.argument('<url>', 'HTTPS or SSH git URL, or with --path an absolute path on the MonitorBot server')
		.option('--name <name>', 'Name (default: the last part of the URL)')
		.option('--branch <branch>', 'Default branch (default: main)')
		.option('--token-env <VAR>', 'Read the HTTPS access token from this environment variable')
		.option('--token-stdin', 'Read the HTTPS access token from stdin')
		.option('--git-token <token>', 'The token itself (shows in shell history and the process list; prefer the two options above)')
		.option('--ssh-key <path>', 'Private deploy key file for an SSH URL')
		.option('--path', 'The URL is a local path on the MonitorBot server')
		.option('--schedule <schedule>', 'daily, weekly or manual (default: weekly)')
		.option('--ai', 'Turn AI scanning on for this repository (uses your AI key)')
		.option('--budget <usd>', 'Monthly cap for this repository in US dollars')
		.option('--confirm-rights', 'State that you have the right to scan this code (asked on a terminal when missing)')
		.action(reposAddCmd);
	json(leaf(repos, 'edit', 'Change a repository'))
		.argument('<repo>', 'Repository id or name')
		.option('--name <name>').option('--git-url <url>', 'New git URL').option('--branch <branch>', 'Default branch').option('--schedule <schedule>', 'daily, weekly or manual')
		.option('--ai', 'Turn AI scanning on').option('--no-ai', 'Turn AI scanning off')
		.option('--budget <usd|none>', 'Monthly cap in US dollars, or none').option('--notes <text>', 'Notes, up to 4000 characters')
		.option('--token-env <VAR>', 'Replace the access token from this environment variable').option('--token-stdin', 'Replace the access token from stdin')
		.option('--git-token <token>', 'Replace the access token (shows in shell history; prefer the two options above)')
		.option('--ssh-key <path>', 'Replace the deploy key').option('--clear-secret', 'Remove the stored token or key')
		.action(reposEditCmd);
	json(leaf(repos, 'delete', 'Delete a repository and its findings, or with --checkout only its local copy of the code'))
		.argument('<repo>', 'Repository id or name')
		.option('--checkout', 'Remove only the checkout. The repository and its findings stay')
		.option('--yes', 'Do not ask for confirmation')
		.action(reposDeleteCmd);

	const scan = leaf(security, 'scan', 'Start a scan of a repository. Subcommands: show <id> and stop <id>')
		.addHelpText('after', '\nWithout --wait the command prints the scan id and exits 0.')
		.argument('<repo>', 'Repository id or name')
		.option('--kind <kind>', 'full (default), incremental or advisory (advisory re-checks stored packages and uses no AI)')
		.option('--batch', 'Half-price batch mode for the AI steps: results take up to 24 hours (Claude, OpenAI, Gemini)')
		.option('--wait', 'Follow the scan; exit 0 done, 1 partial, 2 failed, 3 still running at --timeout')
		.option('--timeout <seconds>', 'How long --wait waits (default 1800; with --batch 90000)')
		.option('--estimate', 'Print the cost estimate (live and batch) and exit without a scan')
		.option('--json', 'Print the scan JSON; with --wait the finished scan and timed_out');
	scan.action(scanStartCmd);
	json(leaf(scan, 'show', 'Show one scan with its steps')).argument('<id>', 'Scan id').action(scanShowCmd);
	json(leaf(scan, 'stop', 'Stop a scan; it keeps what it confirmed')).argument('<id>', 'Scan id').action(scanStopCmd);
	json(leaf(security, 'scans', 'List scans')).option('--repo <repo>', 'Only this repository').option('--state <state>', 'running or ended').option('--limit <n>', 'Up to 100 (default 20)').action(scansListCmd);

	const findings = security.command('findings').description('List (default) and handle findings. Filters: cstate security findings list --help');
	json(leaf(findings, 'list', 'List findings, worst first (default: open ones)', { isDefault: true })).allowExcessArguments(false)
		.option('--repo <repo>', 'Only this repository').option('--severity <severity>', severities.join(', '))
		.option('--kind <kind>', findingKinds.join(', ')).option('--state <state>', 'open (default), fixed, dismissed, snoozed or all')
		.option('--verdict <verdict>', 'confirmed or plausible (unconfirmed)').option('--reachability <state>', 'used, not_used or unknown (advisories)')
		.option('--limit <n>', 'Findings per page, up to 200 (default 50)').option('--cursor <cursor>', 'Continue from a next_cursor value').option('--all', 'Read every page')
		.action(findingsListCmd);
	json(leaf(findings, 'show', 'Show one finding: where, trace, why it was confirmed, reachability, history')).argument('<id>', 'Finding id').action(findingShowCmd);
	json(leaf(findings, 'dismiss', 'Dismiss a finding for good, with a reason')).argument('<id>', 'Finding id').requiredOption('--reason <text>', 'Why, up to 300 characters').action(findingDismissCmd);
	json(leaf(findings, 'snooze', 'Keep a finding quiet for a time, or until it is fixed')).argument('<id>', 'Finding id')
		.option('--hours <n>', 'A number of hours from now').option('--days <n>', 'A number of days from now').option('--until <date>', 'A date such as 2026-12-22 (UTC), or "2026-12-22 18:00" (your time)')
		.option('--until-fixed', 'Until the problem is gone. If it comes back later, it opens again').option('--reason <text>', 'Why').action(findingSnoozeCmd);
	json(leaf(findings, 'reopen', 'Open a dismissed or snoozed finding again')).argument('<id>', 'Finding id').action(findingReopenCmd);
	json(leaf(findings, 'fix', 'Print a fix diff to stdout, for git apply (needs admin and an AI provider)')).argument('<id>', 'Finding id').action(findingFixCmd);
	json(leaf(findings, 'agent', 'Print the hand-off prompt for a coding agent (adds "sent to agent" to the history)')).argument('<id>', 'Finding id').action(findingAgentCmd);
	json(leaf(findings, 'fix-pr', 'Ask MonitorBot to open a fix pull request, when this MonitorBot offers it')).argument('<id>', 'Finding id').action(findingFixPrCmd);

	json(leaf(security, 'deps', 'Advisories in risk order with reachability, KEV and EPSS marks; --updates adds the update list'))
		.option('--repo <repo>', 'Only this repository').option('--updates', 'Also list available updates').action(depsCmd);

	registerWatch(security, { leaf, json, table, print, confirm, call: options => api(options).call });

	const providers = security.command('providers').description('AI providers for scans (needs admin): list (default), add, test, delete');
	json(leaf(providers, 'list', 'List providers', { isDefault: true })).allowExcessArguments(false).action(providersListCmd);
	json(leaf(providers, 'add', 'Add a provider with your own API key'))
		.argument('<kind>', 'anthropic, openai, gemini, deepseek or openrouter')
		.option('--key-env <VAR>', 'Read the API key from this environment variable').option('--key-stdin', 'Read the API key from stdin')
		.option('--key <key>', 'The key itself (shows in shell history and the process list; prefer the two options above)')
		.option('--triage-model <id>', 'Model for the map and reachability steps').option('--review-model <id>', 'Model for the hunt and verify steps')
		.option('--batch', 'Use batch mode for scheduled full scans (default where offered)').option('--no-batch', 'Do not use batch mode')
		.option('--zdr', 'OpenRouter only: ask for zero data retention')
		.action(providersAddCmd);
	json(leaf(providers, 'test', 'Send one small request and report model, latency and data use')).argument('<id>', 'Provider id').action(providersTestCmd);
	json(leaf(providers, 'delete', 'Delete a provider')).argument('<id>', 'Provider id').option('--yes', 'Do not ask for confirmation').action(providersDeleteCmd);

	const budget = security.command('budget').description('Spend caps and alert rules: show (default) and set');
	json(leaf(budget, 'show', 'Show the three caps, spend this month and the alert rules', { isDefault: true })).allowExcessArguments(false).action(budgetShowCmd);
	json(leaf(budget, 'set', 'Change caps (US dollars) and alert rules (needs admin)'))
		.option('--scan <usd>', 'Cap for one scan').option('--repo-month <usd>', 'Cap for one repository a month').option('--workspace-month <usd>', 'Cap for the whole workspace a month')
		.option('--critical-push <on|off>', 'Push for a critical or KEV finding').option('--secret-push <on|off>', 'Push for a secret in the default branch')
		.option('--page-oncall <on|off>', 'Page the person on call for critical findings').option('--scan-failed-inbox <on|off>', 'Inbox item when a scan fails')
		.option('--digest <off|daily|weekly>', 'Digest of medium and low findings').action(budgetSetCmd);

	const sarif = security.command('sarif').description('Import findings from a SARIF file, or export open findings as SARIF 2.1.0');
	json(leaf(sarif, 'import', 'Import SARIF as findings of kind import (up to 10 MB)')).argument('<repo>', 'Repository id or name').argument('<file>', 'SARIF file, or - for stdin').action(sarifImportCmd);
	leaf(sarif, 'export', 'Print open findings as SARIF 2.1.0').argument('<repo>', 'Repository id or name').option('--out <file>', 'Write to a file').action(sarifExportCmd);
	const sbom = security.command('sbom').description('Software bill of materials');
	leaf(sbom, 'export', 'Print the packages of a repository as a CycloneDX SBOM').argument('<repo>', 'Repository id or name').option('--out <file>', 'Write to a file').action(sbomExportCmd);

	json(leaf(security, 'ci', 'For CI: scan, wait, print a summary and fail when open findings reach --fail-on'), 'Print one JSON result: scan, counts, failing findings and exit_code')
		.option('--repo <repo>', 'Repository id or name (default: the only repository)')
		.option('--fail-on <level>', 'critical, high (default), medium, low or none')
		.option('--new-only', 'Count only findings first seen in this scan')
		.option('--sarif-out <file>', 'Write the open findings as SARIF 2.1.0 to this file')
		.option('--ai', 'Allow the AI steps for a repository that has AI on (uses your AI key). Without it such a repository is refused')
		.option('--timeout <seconds>', 'How long to wait for the scan (default 1800)')
		.addHelpText('after', '\nExit codes: 0 no finding at or above --fail-on, 1 such findings remain open (or an error), 2 the scan failed, 3 the scan was still running at --timeout.')
		.action(ciCmd);
}
