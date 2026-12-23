// The cState skills helper. It reads one JSON request on stdin and writes one JSON result on stdout.
// The cState Mac app runs it to list, search, install, remove, check and update agent skills with the pinned
// `skills` package, so the folders and lock files are exactly what `npx skills` writes.
// Run it as `cstate _skills-helper` or as `node lib/skills-helper.js`. This file imports only Node built-ins at load
// time, so it runs on Node 20. `skills` needs Node 22.20 or later and is loaded with a dynamic import when an op needs it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const protocol = 1;
export const nodeRequired = '22.20.0';
const require = createRequire(import.meta.url);
const catalogue = 'https://skills.sh';

// With one of these set, `skills` decides it runs inside that agent and targets only that agent.
// The list is the one in skills 1.11.0 (dist/_chunks/libs/@vercel/detect-agent.mjs and dist/_chunks/detect.mjs).
export const agentMarkers = ['AI_AGENT', 'ANTIGRAVITY_AGENT', 'AUGMENT_AGENT', 'CLAUDECODE', 'CLAUDE_CODE', 'CLAUDE_CODE_IS_COWORK',
	'CODEX_CI', 'CODEX_SANDBOX', 'CODEX_THREAD_ID', 'COPILOT_ALLOW_ALL', 'COPILOT_GITHUB_TOKEN', 'COPILOT_MODEL', 'CURSOR_AGENT',
	'CURSOR_EXTENSION_HOST_ROLE', 'CURSOR_TRACE_ID', 'GEMINI_CLI', 'OPENCODE', 'OPENCODE_CLIENT', 'REPL_ID'];

export function cleanEnv(env = process.env) {
	const clean = { ...env };
	for (const name of agentMarkers) delete clean[name];
	return clean;
}

export function nodeSupported(version = process.versions.node) {
	const have = version.split('.').map(Number), need = nodeRequired.split('.').map(Number);
	for (let index = 0; index < 3; index++) if (have[index] !== need[index]) return have[index] > need[index];
	return true;
}

export class HelperError extends Error {
	constructor(code, message, extra = {}) { super(message); this.code = code; this.extra = extra; }
}

// Diagnostic codes of `skills` (docs/api.md, "Errors") to the helper's error codes. Other codes become "failed".
const diagnosticCodes = {
	bad_request: ['SKILLS_INVALID_OPTION_VALUE', 'SKILLS_INVALID_AGENTS', 'SKILLS_AMBIGUOUS_SKILL_SELECTOR', 'SKILLS_GLOBAL_INSTALL_UNSUPPORTED',
		'SKILLS_AGENT_NOT_ALLOWED', 'SKILLS_NO_TARGET_AGENTS', 'SKILLS_UNSUPPORTED_GIT_TRANSPORT'],
	not_found: ['SKILLS_LOCAL_PATH_NOT_FOUND', 'SKILLS_GIT_AUTH_FAILED', 'SKILLS_GIT_SAML_SSO_BLOCKED', 'SKILLS_NO_VALID_SKILLS', 'SKILLS_NO_MATCHING_SKILLS'],
	network: ['SKILLS_GIT_CLONE_TIMEOUT', 'SKILLS_SOURCE_FETCH_FAILED', 'SKILLS_SEARCH_FAILED'],
	conflict: ['SKILLS_DUPLICATE_SKILL_NAME', 'SKILLS_SKILL_CONTAINS_SYMLINKS', 'SKILLS_REMOVE_GLOBALLY_TRACKED', 'SKILLS_INVALID_LOCAL_LOCK',
		'SKILLS_INVALID_GLOBAL_LOCK', 'SKILLS_LOCK_WRITE_FAILED'],
};
const codeOf = diagnostic => Object.keys(diagnosticCodes).find(code => diagnosticCodes[code].includes(diagnostic)) || 'failed';
const networkCauses = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'];

export function errorResult(error) {
	if (error instanceof HelperError) return { ok: false, code: error.code, message: error.message, ...error.extra };
	if (typeof error?.code === 'string' && error.code.startsWith('SKILLS_')) return { ok: false, code: codeOf(error.code), message: error.message, diagnostic: error.code };
	if (['AbortError', 'TimeoutError'].includes(error?.name) || networkCauses.includes(error?.cause?.code) || error?.message === 'fetch failed')
		return { ok: false, code: 'network', message: `Network error: ${error.cause?.code || error.message}.` };
	return { ok: false, code: 'failed', message: error?.message || String(error) };
}

// Strips control characters, so text from skills.sh is safe to print in a terminal.
const plain = value => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function names(value, field, { required = false } = {}) {
	if (value === undefined || value === null) {
		if (required) throw new HelperError('bad_request', `"${field}" must be a list of names.`);
		return undefined;
	}
	if (!Array.isArray(value) || (required && !value.length) || value.some(item => typeof item !== 'string' || !item || item.length > 200 || item.startsWith('-')))
		throw new HelperError('bad_request', `"${field}" must be a list of names that do not start with "-".`);
	return value.length ? [...new Set(value)] : undefined;
}
function scopeOf(request, allowed = ['global', 'project']) {
	const scope = request.scope ?? 'global';
	if (!allowed.includes(scope)) throw new HelperError('bad_request', `"scope" must be ${allowed.join(' or ')}.`);
	if (scope !== 'global' && request.project == null) throw new HelperError('bad_request', `Scope "${scope}" needs "project", the absolute path of the project folder.`);
	return scope;
}
function projectOf(request) {
	if (request.project == null) return os.homedir();
	if (typeof request.project !== 'string' || !path.isAbsolute(request.project)) throw new HelperError('bad_request', '"project" must be an absolute path.');
	let stat;
	try { stat = fs.statSync(request.project); } catch { stat = null; }
	if (!stat?.isDirectory()) throw new HelperError('bad_request', `"project" is not a folder: ${request.project}`);
	return request.project;
}

export function skillsVersion() {
	try { return require('skills/package.json').version; } catch { throw new HelperError('failed', 'The skills package is missing next to the helper.'); }
}
function requireNode() {
	if (!nodeSupported()) throw new HelperError('node_too_old', `This needs Node.js ${nodeRequired} or later. This is Node.js ${process.versions.node}.`,
		{ node: process.versions.node, nodeRequired });
}
async function loadSkills() {
	requireNode();
	try { return await import('skills'); } catch (error) { throw new HelperError('failed', `Cannot load the skills package (${error.code || error.message}).`); }
}

// Where `skills` keeps its lock files. Same rule as skills 1.11.0: getSkillLockPath() and getLocalLockPath().
export function lockPath(scope, cwd, env = process.env) {
	if (scope === 'project') return path.join(cwd, 'skills-lock.json');
	return env.XDG_STATE_HOME ? path.join(env.XDG_STATE_HOME, 'skills', '.skill-lock.json') : path.join(os.homedir(), '.agents', '.skill-lock.json');
}
function readLock(file) {
	try { const lock = JSON.parse(fs.readFileSync(file, 'utf8')); return object(lock?.skills) ? lock.skills : {}; } catch { return {}; }
}
const lockHash = entry => entry?.skillFolderHash ?? entry?.computedHash ?? null;

// A search hit as `owner/repo/slug` (the skills.sh id), with the source and skill name that `skills add` takes.
function hit(id, fields) {
	const parts = plain(id).split('/');
	return { id: parts.join('/'), source: parts.slice(0, -1).join('/'), skill: parts.at(-1), ...fields };
}

// Searches the skills.sh catalogue. With Node 22.20 or later it uses `searchSkills` of the pinned package, which also
// merges partial matches for a query of several words. On older Node it calls the same endpoint with fetch.
export async function searchCatalogue(query, { limit = 10, fetchImpl = fetch, useApi = nodeSupported() } = {}) {
	if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new HelperError('bad_request', '"query" must be text of 1 to 200 characters.');
	if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new HelperError('bad_request', '"limit" must be a whole number from 1 to 50.');
	if (useApi) {
		const { searchSkills } = await loadSkills();
		const result = await searchSkills(query.trim(), { limit });
		return result.skills.map(found => hit(found.url?.startsWith(`${catalogue}/`) ? found.url.slice(catalogue.length + 1) : found.source.replace('@', '/'),
			{ name: found.name, installs: found.installs ?? null, url: found.url ?? null, match: found.match }));
	}
	const response = await fetchImpl(`${catalogue}/api/search?${new URLSearchParams({ q: query.trim() })}`, { signal: AbortSignal.timeout(15000) });
	if (!response.ok) throw new HelperError('network', `skills.sh search answered HTTP ${response.status}.`);
	const data = await response.json().catch(() => null);
	if (!Array.isArray(data?.skills)) throw new HelperError('network', 'skills.sh search sent an answer that is not valid.');
	return data.skills.filter(found => typeof found?.id === 'string' && found.id.split('/').length >= 3).slice(0, limit)
		.map(found => hit(found.id, { name: plain(found.name || found.skillId), installs: Number.isFinite(found.installs) ? found.installs : null, url: `${catalogue}/${plain(found.id)}` }));
}

// Which public skills cState installs, since 2026-12-23: every skill of an official maker, and a skill of another maker
// when it is text only and offline (textOnlyProblems). Fake skills with malware copy the names of real ones and pass the
// audits, but they need a script. A skill on a website never counts.

// The GitHub accounts that skills.sh marks as official in its popular list, in lower case. Search results have no such mark.
// The Mac app has the same rule (CSSkillCatalog.isOfficial).
export async function officialMakers({ fetchImpl = fetch } = {}) {
	const response = await fetchImpl(`${catalogue}/api/skills/all-time/0`, { signal: AbortSignal.timeout(15000) });
	if (!response.ok) throw new HelperError('network', `The list of official makers answered HTTP ${response.status}.`);
	const data = await response.json().catch(() => null);
	if (!Array.isArray(data?.skills)) throw new HelperError('network', 'The list of official makers is not valid.');
	return new Set(data.skills.filter(skill => skill?.isOfficial === true && onGitHub(skill.source)).map(skill => skill.source.split('/')[0].toLowerCase()));
}
const onGitHub = source => typeof source === 'string' && /^[\w.-]+\/[\w.-]+$/.test(source);
export const isOfficial = (source, makers) => onGitHub(source) && makers.has(source.split('/')[0].toLowerCase());

// Why a skill is not text only and offline: a list of { reason, file, line }, empty when it is. It is strict on purpose:
// a skill that only mentions a download is refused too. It cannot tell if the instructions themselves are good.
const textFile = /\.(md|mdx|markdown|txt|csv|ya?ml)$|^(licen[cs]e|notice|copying|authors|readme|changelog)$/i;
const textRules = [
	// Claude Code runs !`command` and a ```! block when it loads the skill, before the person sees anything.
	['It runs a command when an agent loads it.', /!`|^\s*(`{3,}|~{3,})\s*!/m],
	['It has text that you cannot see.', /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069]|[\u{e0000}-\u{e007f}]/u],
	['It has encoded text.', /[A-Za-z0-9+/]{200,}|\bbase64\b|\batob\s*\(|\bfromCharCode\b/i],
	['It tells the agent to go online or to install something.', new RegExp([
		String.raw`\b(curl|wget|npx|bunx|uvx|pipx|scp|rsync|telnet|ncat|iwr|irm)[\s\\]`, String.raw`\b(npm|pnpm|yarn|bun|deno|pip3?|uv|brew|cargo|go|gem|apt|apt-get|dnf|winget|choco|composer|conda|poetry|pod)\s+(i|install|add|dlx|create|exec|x|sync|get|require|tool)\b`,
		String.raw`\b(git|gh)\s+(clone|pull|fetch|push|submodule|repo|api|release|gist|extension)\b`, String.raw`\bssh\s+\S*@`, String.raw`\bInvoke-(WebRequest|RestMethod|Expression)\b`,
		String.raw`\bWeb\s?(Fetch|Search)\b`, String.raw`\b(search|browse)\s+(the\s+)?(web|internet|online)\b`, String.raw`\bMCP\b|\bmcp__`, String.raw`\bfetch\s*\(`, String.raw`\burllib\b|\brequests\.(get|post)\b`].join('|'), 'i')],
	['It runs code directly.', /\b(ba|z|da)?sh\s+-c\b|\b(python3?|node|perl|ruby|php|osascript|deno|bun)\s+-(c|e|r)\b|\bosascript\b|\bpowershell(\.exe)?\s+-|\bsudo\s|\beval\s*[("'$]|\bchmod\s+\S*[x7]/i],
	['It links to a website.', /\b(https?|ftp|wss?):\/\/|\bwww\.\w/i],
];
const headerRules = [
	['Its header sets hooks. They run commands.', /["']?\bhooks["']?\s*:|\\[xuU0-7]/],
	['Its header allows commands or online tools.', /\b(Bash|Shell|PowerShell|Web(Fetch|Search)|mcp)/i],
];
export function textOnlyProblems(files) {
	const problems = [];
	if (!files.some(file => file.path === 'SKILL.md')) return [{ reason: 'It has no SKILL.md.', file: null, line: null }];
	for (const { path: name, content } of files) {
		const found = (reason, index = null) => problems.push({ reason, file: plain(name), line: index === null ? null : content.slice(0, index).split('\n').length });
		const parts = name.split('/');
		if (parts.some(part => part.startsWith('.')) || !textFile.test(parts.at(-1))) { found('It has a file that is not plain text.'); continue; }
		if (content.startsWith('#!') || content.includes('\0') || content.includes('\ufffd')) { found('It has a script or a program.'); continue; }
		const header = content.match(/^\ufeff?\s*---[^\n]*\n[\s\S]*?\n---/)?.[0] ?? '';
		for (const [reason, rule] of headerRules) { const at = header.search(rule); if (at >= 0) found(reason, at); }
		for (const [reason, rule] of textRules) {
			// A license names its own web page.
			if (reason === 'It links to a website.' && /^licen[cs]e/i.test(parts.at(-1))) continue;
			const at = content.search(rule);
			if (at >= 0) found(reason, at);
		}
	}
	return problems;
}

// The files of a GitHub skill as skills.sh has them. They can be older than the repository, so they are only for a first
// look: `add` with "textOnly" checks the files that it installs.
export async function catalogueFiles(source, skill, { fetchImpl = fetch } = {}) {
	if (!onGitHub(source)) throw new HelperError('bad_request', 'Only a skill on GitHub can be checked.');
	const response = await fetchImpl(`${catalogue}/api/download/${[...source.split('/'), skill].map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(15000) });
	if (!response.ok) throw new HelperError('network', `skills.sh answered HTTP ${response.status}.`);
	const data = await response.json().catch(() => null);
	if (!Array.isArray(data?.files) || data.files.some(file => typeof file?.path !== 'string' || typeof file.contents !== 'string')) throw new HelperError('network', 'skills.sh sent files that are not valid.');
	return data.files.map(file => ({ path: file.path, content: file.contents }));
}

// Every file of an installed skill folder. A link or bytes that are not UTF-8 text give content that textOnlyProblems refuses.
function folderFiles(root) {
	const files = []; let total = 0;
	const walk = folder => {
		for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
			const full = path.join(folder, entry.name), name = path.relative(root, full).split(path.sep).join('/');
			if (entry.isDirectory()) { walk(full); continue; }
			const size = entry.isFile() ? fs.statSync(full).size : 0;
			if ((total += size) > 4 << 20 || files.length >= 500) throw new HelperError('not_text_only', 'The skill is too large to check.', { problems: [] });
			files.push({ path: name, content: entry.isFile() ? fs.readFileSync(full, 'utf8') : '\0' });
		}
	};
	walk(root);
	return files;
}

// Checks a skill of a maker that is not official and returns its source at one commit. The person then gets exactly the
// files that were checked, and `skills update` stays at that commit, so a later change of the repository cannot add a script.
async function checkedSource(installSkills, source, skills) {
	if (!onGitHub(source) || skills.length !== 1) throw new HelperError('bad_request', '"textOnly" needs one skill and a source such as "owner/repo".');
	const url = `https://github.com/${source}`;
	const commit = await new Promise((resolve, reject) => execFile('git', ['ls-remote', '--', url, 'HEAD'], { timeout: 30000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
		(error, stdout) => error ? reject(new HelperError(error.code === 'ENOENT' ? 'failed' : 'network', error.code === 'ENOENT' ? 'This needs git.' : `Cannot read ${url}.`)) : resolve(stdout.slice(0, 40))));
	if (!/^[0-9a-f]{40}$/.test(commit)) throw new HelperError('not_found', `${url} has no commit.`);
	const pinned = `${url}#${commit}`, temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cstate-skill-'));
	try {
		// The package picks and copies the files, so the check sees the same ones that the real install writes.
		const { installed, failed } = await installSkills(pinned, { cwd: temp, scope: 'project', mode: 'copy', skills, agents: ['claude-code'], telemetry: false });
		if (installed.length !== 1) throw new HelperError('not_found', failed[0]?.message ?? `The skill was not found in ${source}.`);
		const problems = textOnlyProblems(folderFiles(installed[0].path));
		if (problems.length) throw new HelperError('not_text_only', `Not installed. ${source} is not an official maker, and this skill is not text only and offline. ${[...new Set(problems.map(problem => problem.reason))].join(' ')}`, { problems });
		return pinned;
	} finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

// The `skills` command line of the pinned package, run with this Node. Used for check and update, which have no API.
// Never prompts: stdin is closed and -y is passed. Colors are off, so the text can be read.
function runCli(args, cwd) {
	const bin = path.join(path.dirname(require.resolve('skills/package.json')), 'bin', 'cli.mjs');
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bin, ...args], { cwd, env: { ...cleanEnv(), NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
		const stop = () => child.kill('SIGTERM');
		process.once('SIGTERM', stop);
		let stdout = '', stderr = '';
		child.stdout.on('data', chunk => { if (stdout.length < 1e6) stdout += chunk; });
		child.stderr.on('data', chunk => { if (stderr.length < 1e6) stderr += chunk; });
		child.on('error', error => { process.off('SIGTERM', stop); reject(error); });
		child.on('close', status => { process.off('SIGTERM', stop); resolve({ status, stdout, stderr }); });
	});
}

// `skills check` and `skills update` print text only (skills 1.11.0). This builds one result per lock entry from
// three things: the lock file before and after the run, the exit code, and the lines the CLI prints.
// Exact: "updated" when the lock hash or updatedAt of a skill changed.
// Read from text, so approximate: "update_available" ("↑ <name> has an update"), "modified" ("✎ <name> has local
// changes", project scope only), "failed" ("✗ Failed to update <name>"), "unreachable" ("✗ Failed to check skills
// from <source>", matched to every skill of that source), "skipped" (the "cannot be checked automatically" list, and
// project skills from a local folder or node_modules, which the CLI leaves out).
// "current" means the CLI named no problem for the skill. A new wording in a later `skills` release turns these into
// "current", so bump the pin only after a check. Phase 7 of the skills plan asks upstream for JSON output.
export function summarizeRun(scope, requested, before, after, run) {
	const text = (run.stdout + '\n' + run.stderr).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
	const wanted = name => !requested || requested.some(item => item.toLowerCase() === name.toLowerCase());
	const results = new Map();
	const set = (name, status, extra = {}) => {
		const known = results.get(name) ?? { name, scope, source: (after[name] ?? before[name])?.source ?? null };
		results.set(name, { ...known, status, ...extra });
	};
	for (const [name, entry] of Object.entries(before)) if (wanted(name)) {
		set(name, 'current');
		if (scope === 'project' && ['local', 'node_modules'].includes(entry.sourceType)) set(name, 'skipped', { reason: entry.sourceType === 'local' ? 'Local path' : 'node_modules' });
	}
	const bySource = (source, status, reason) => {
		for (const [name, entry] of Object.entries(before)) if (wanted(name) && [entry.source, entry.sourceUrl].includes(source)) set(name, status, { reason });
	};
	let skippedList = false, match;
	for (const line of text.split('\n').map(line => line.trim())) {
		if (/cannot be (checked|updated) automatically/.test(line)) { skippedList = true; continue; }
		if (skippedList && (match = line.match(/^• (.+) \((.+)\)$/))) { for (const name of match[1].split(', ')) set(name, 'skipped', { reason: match[2] }); continue; }
		if (skippedList && line.startsWith('To ')) continue;
		skippedList = false;
		if ((match = line.match(/^↑ (\S+) has an update$/))) set(match[1], 'update_available');
		else if ((match = line.match(/^✎ (\S+) has local changes$/))) set(match[1], 'modified');
		else if ((match = line.match(/^✓ Updated (\S+)$/))) set(match[1], 'updated');
		else if ((match = line.match(/^✗ Failed to update (\S+?)(?:: (.*))?$/))) set(match[1], 'failed', { reason: match[2] || null });
		else if ((match = line.match(/^✗ (\S+) is no longer in this download$/))) set(match[1], 'unreachable', { reason: 'Not in the source any more' });
		else if ((match = line.match(/^✗ Failed to check (?:skills|for deleted skills) from (\S+?)(?::\s.*)?$/))) bySource(match[1], 'unreachable', 'Cannot fetch the source');
		else if ((match = line.match(/^✗ Cannot update (\S+): (.+)$/))) {
			if (before[match[1]]) set(match[1], 'failed', { reason: match[2] });
			else bySource(match[1], 'failed', match[2]);
		}
	}
	for (const [name, entry] of Object.entries(after)) {
		const old = before[name];
		if (wanted(name) && old && (lockHash(entry) !== lockHash(old) || entry.updatedAt !== old.updatedAt)) set(name, 'updated');
	}
	for (const result of results.values()) result.hash = lockHash(after[result.name] ?? before[result.name]);
	const notFound = (requested ?? []).filter(name => ![...results.keys()].some(known => known.toLowerCase() === name.toLowerCase()));
	return { results: [...results.values()], notFound, exitCode: run.status, output: text.trim().slice(-20000) };
}

const ops = {
	async version() {
		return { protocol, skills: skillsVersion(), node: process.versions.node, nodeRequired, nodeSupported: nodeSupported() };
	},

	async agents(request) {
		const { getSupportedAgents, detectAgents } = await loadSkills();
		const detected = new Set((await detectAgents({ cwd: projectOf(request) })).agents.map(agent => agent.id));
		return { agents: getSupportedAgents().map(agent => ({ id: agent.id, displayName: agent.name, projectSkillsDir: agent.projectSkillsDir,
			globalSkillsDir: agent.globalSkillsDir, universal: agent.universal, detected: detected.has(agent.id) })) };
	},

	async installed(request) {
		const { listSkills } = await loadSkills();
		const scope = scopeOf(request, ['global', 'project', 'all']), warnings = [];
		const result = await listSkills({ cwd: projectOf(request), scope, agents: names(request.agents, 'agents'), onWarning: warn(warnings) });
		return { skills: result.skills, lockFiles: result.lockFiles, warnings };
	},

	async search(request) {
		return { skills: await searchCatalogue(request.query, { limit: request.limit ?? 10 }) };
	},

	// The first look at a skill, before an install: is it text only and offline?
	async text_only(request) {
		if (!Array.isArray(request.files) || request.files.some(file => typeof file?.path !== 'string' || typeof file.content !== 'string')) throw new HelperError('bad_request', '"files" must be a list of { path, content }.');
		return { problems: textOnlyProblems(request.files) };
	},

	// "textOnly": true is for a maker that is not official. The install then happens only when the check passes.
	async add(request) {
		const { installSkills } = await loadSkills();
		const scope = scopeOf(request), cwd = projectOf(request), warnings = [];
		if (typeof request.source !== 'string' || !request.source || request.source.length > 2048 || request.source.startsWith('-'))
			throw new HelperError('bad_request', '"source" must be a skills source, for example "vercel-labs/agent-skills" or an absolute folder path.');
		if (request.mode !== undefined && !['auto', 'symlink', 'copy'].includes(request.mode)) throw new HelperError('bad_request', '"mode" must be auto, symlink or copy.');
		const skills = names(request.skills, 'skills', { required: true }), agents = names(request.agents, 'agents', { required: true });
		const source = request.textOnly === true ? await checkedSource(installSkills, request.source, skills) : request.source;
		const result = await installSkills(source, { cwd, scope, skills, agents, telemetry: request.telemetry === true,
			...(request.mode ? { mode: request.mode } : {}), onWarning: warn(warnings) });
		const lock = readLock(lockPath(scope, cwd)), grouped = new Map();
		for (const target of result.installed) {
			const entry = grouped.get(target.skill) ?? { name: target.skill, status: 'installed', path: target.canonicalPath ?? target.path,
				agents: [], mode: target.mode, targets: [], hash: lockHash(lock[target.skill]) };
			entry.agents.push(target.agent);
			entry.targets.push({ agent: target.agent, path: target.path, mode: target.mode });
			if (target.mode === 'copy') entry.mode = 'copy';
			grouped.set(target.skill, entry);
		}
		const failed = result.failed.map(({ skill, agent, code, message }) => ({ skill, agent, code, message }));
		if (!grouped.size && failed.length) throw new HelperError(codeOf(failed[0].code), failed[0].message, { failed });
		return { source: result.source, results: [...grouped.values()], skipped: result.skipped, failed, warnings };
	},

	// Removes only skills that `skills` tracks in its lock file. A skill of another manager (a plugin, another tool)
	// is refused with "conflict" unless the request sets "allowUntracked": true after the person confirmed it.
	async remove(request) {
		const { listSkills, removeSkills } = await loadSkills();
		const scope = scopeOf(request), cwd = projectOf(request), warnings = [];
		const skills = names(request.skills, 'skills', { required: true }), agents = names(request.agents, 'agents');
		if (request.allowUntracked !== true) {
			const wanted = new Set(skills.map(name => name.toLowerCase()));
			const untracked = (await listSkills({ cwd, scope })).skills.filter(skill => skill.status === 'untracked' && wanted.has(skill.name.toLowerCase())).map(skill => skill.name);
			if (untracked.length) throw new HelperError('conflict', `Not installed with skills, so not removed: ${untracked.join(', ')}.`, { untracked });
		}
		const result = await removeSkills(skills, { cwd, scope, agents, telemetry: request.telemetry === true, onWarning: warn(warnings) });
		const failed = result.failed.map(({ skill, code, message }) => ({ skill, code, message }));
		if (!result.removed.length && failed.length) throw new HelperError(codeOf(failed[0].code), failed[0].message, { failed });
		return { removed: result.removed, notFound: result.notFound, failed, warnings };
	},

	check: request => checkOrUpdate('check', request),
	update: request => checkOrUpdate('update', request),
};

async function checkOrUpdate(mode, request) {
	requireNode();
	const scope = scopeOf(request), cwd = projectOf(request), skills = names(request.skills, 'skills');
	const lockFile = lockPath(scope, cwd), before = readLock(lockFile);
	// User config (~/.config/skills/config.yaml) is read as in a terminal run; only telemetry is turned off by flag.
	const run = await runCli([mode, ...(skills ?? []), scope === 'global' ? '-g' : '-p', '-y', ...(request.telemetry === true ? [] : ['--no-telemetry'])], cwd);
	const summary = summarizeRun(scope, skills, before, readLock(lockFile), run);
	const error = run.status !== 0 && summary.output.match(/^Error: (.+)$/m);
	if (error) throw new HelperError(codeOf(summary.output.match(/SKILLS_[A-Z_]+/)?.[0]), error[1], { output: summary.output });
	return summary;
}

const warn = list => warning => list.push({ code: warning.code ?? null, message: warning.message });

// Runs one request and returns the result object. Never throws.
export async function runHelper(request) {
	try {
		if (!object(request)) throw new HelperError('bad_request', 'The request must be one JSON object.');
		if (typeof request.op !== 'string' || !Object.hasOwn(ops, request.op)) throw new HelperError('bad_request', `"op" must be one of: ${Object.keys(ops).join(', ')}.`);
		return { ok: true, ...(await ops[request.op](request)) };
	} catch (error) {
		return errorResult(error);
	}
}

async function readInput(stream, max = 1024 * 1024) {
	let text = '';
	for await (const chunk of stream) {
		text += chunk;
		if (text.length > max) throw new HelperError('bad_request', 'The request is larger than 1 MB.');
	}
	return text;
}

// Reads the request, writes the result, exits 0 when "ok" is true and 1 otherwise.
export async function helperMain() {
	for (const name of agentMarkers) delete process.env[name];
	let result;
	try {
		const text = await readInput(process.stdin);
		let request;
		try { request = JSON.parse(text); } catch { throw new HelperError('bad_request', 'stdin must hold one JSON object.'); }
		result = await runHelper(request);
	} catch (error) {
		result = errorResult(error);
	}
	await new Promise(resolve => process.stdout.write(JSON.stringify(result) + '\n', resolve));
	process.exit(result.ok ? 0 : 1);
}

const direct = (() => { try { return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (direct) await helperMain();
