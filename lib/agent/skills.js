// Agent skills held by a MonitorBot server: the same file rules and checksum as the server.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createClient, resolveConfig, CStateError } from './client.js';
import { catalogueFiles, isOfficial, officialMakers, searchCatalogue, textOnlyProblems } from '../skills-helper.js';

export const limits = Object.freeze({ files: 40, fileBytes: 256 * 1024, totalBytes: 1024 * 1024, depth: 4 });
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const bytewise = (a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path));

export const validSlug = slug => typeof slug === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(slug);

// Returns the reason a relative file path is refused, or null. A server answer is checked with it before any write.
export function pathProblem(file) {
	if (typeof file !== 'string' || !file) return 'A file path is empty.';
	if (!/^[A-Za-z0-9._\/-]+$/.test(file)) return `File path "${file.slice(0, 80)}" uses characters outside A-Z a-z 0-9 . _ / -.`;
	const parts = file.split('/');
	if (file.startsWith('/') || parts.includes('') || parts.includes('..')) return `File path "${file}" must be relative, without "..".`;
	if (parts.some(part => part.startsWith('.'))) return `File path "${file}" is hidden.`;
	if (parts.length > limits.depth) return `File path "${file}" is deeper than ${limits.depth} levels.`;
	return null;
}

// sha256 over path NUL content NUL for each file, files sorted by path in byte order.
export function checksum(files) {
	const hash = createHash('sha256');
	for (const file of [...files].sort(bytewise)) hash.update(file.path).update('\0').update(file.content).update('\0');
	return hash.digest('hex');
}

// Reads a local skill folder as [{path, content}], sorted by path. Hidden files and folders are left out and named in `skipped`.
export function readFolder(folder) {
	const files = [], skipped = [];
	let total = 0;
	const walk = (directory, prefix, depth) => {
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			const relative = prefix + entry.name;
			if (entry.name.startsWith('.')) { skipped.push(relative); continue; }
			if (entry.isSymbolicLink()) throw new CStateError(`"${relative}" is a symlink. A skill holds plain files only.`);
			if (entry.isDirectory()) {
				if (depth >= limits.depth) throw new CStateError(`"${relative}" is deeper than ${limits.depth} levels.`);
				walk(path.join(directory, entry.name), relative + '/', depth + 1);
				continue;
			}
			const problem = entry.isFile() ? pathProblem(relative) : `"${relative}" is not a regular file.`;
			if (problem) throw new CStateError(problem);
			if (files.length >= limits.files) throw new CStateError(`A skill has at most ${limits.files} files.`);
			const raw = fs.readFileSync(path.join(directory, entry.name));
			if (raw.length > limits.fileBytes) throw new CStateError(`"${relative}" is larger than 256 KB.`);
			total += raw.length;
			if (total > limits.totalBytes) throw new CStateError('The skill is larger than 1 MB.');
			let content;
			try { content = utf8.decode(raw); } catch { throw new CStateError(`"${relative}" is not UTF-8 text.`); }
			if (content.includes('\0')) throw new CStateError(`"${relative}" is not UTF-8 text.`);
			files.push({ path: relative, content });
		}
	};
	walk(folder, '', 1);
	return { files: files.sort(bytewise), skipped };
}

// Checks a skill that came from the server: file rules first, then the checksum.
export function verifySkill(skill) {
	if (!skill || !validSlug(skill.slug) || !Array.isArray(skill.files) || !skill.files.length || skill.files.length > limits.files)
		throw new CStateError('The server sent a skill that is not valid.');
	const seen = new Set();
	for (const file of skill.files) {
		const problem = typeof file?.content === 'string' ? pathProblem(file.path) : 'A file has no text content.';
		if (problem || seen.has(file.path.toLowerCase())) throw new CStateError(`The server sent a file that is not valid. ${problem || `"${file.path}" is used twice.`}`);
		seen.add(file.path.toLowerCase());
	}
	if (!skill.files.some(file => file.path === 'SKILL.md')) throw new CStateError('The server sent a skill without SKILL.md.');
	if (checksum(skill.files) !== skill.checksum) throw new CStateError(`The files of skill ${skill.slug} do not match its checksum.`);
	return skill;
}

// Where `skills pull` writes: a named agent folder under the home directory (or the project with --project), or any directory.
export function targetDirectory(to = 'claude', { project = false, home = os.homedir(), cwd = process.cwd() } = {}) {
	if (['claude', 'codex', 'agents'].includes(to)) return path.join(project ? cwd : home, `.${to}`, 'skills');
	if (project) throw new CStateError('--project works with --to claude, codex or agents.');
	return path.resolve(cwd, to);
}

// The local state of <directory>/<slug> against the server files: missing, same or different.
export function compareFolder(target, files) {
	let stat;
	try { stat = fs.lstatSync(target); } catch (error) { if (error.code === 'ENOENT') return 'missing'; throw error; }
	if (!stat.isDirectory()) return 'different';
	try { return checksum(readFolder(target).files) === checksum(files) ? 'same' : 'different'; } catch (error) { if (error instanceof CStateError) return 'different'; throw error; }
}

// Writes the files to a temporary sibling folder, then swaps it in with a rename. An existing folder is replaced whole.
export function writeFolder(target, files) {
	const parent = path.dirname(target), mark = randomBytes(8).toString('hex');
	fs.mkdirSync(parent, { recursive: true });
	const temp = path.join(parent, `.${path.basename(target)}.tmp-${mark}`), old = path.join(parent, `.${path.basename(target)}.old-${mark}`);
	const exists = fs.existsSync(target);
	try {
		fs.mkdirSync(temp);
		for (const file of files) {
			const full = path.join(temp, ...file.path.split('/'));
			fs.mkdirSync(path.dirname(full), { recursive: true });
			fs.writeFileSync(full, file.content, { flag: 'wx' });
		}
		if (exists) fs.renameSync(target, old);
		try { fs.renameSync(temp, target); } catch (error) { if (exists) fs.renameSync(old, target); throw error; }
	} catch (error) { fs.rmSync(temp, { recursive: true, force: true }); throw error; }
	if (exists) fs.rmSync(old, { recursive: true, force: true });
}

// Searches the skills.sh catalogue and, when a server is configured (flags or CSTATE_URL and CSTATE_TOKEN), the skills of
// that MonitorBot server. A place that fails is named in `errors`; the other place still answers.
// A skills.sh skill has an install command when its maker is official, or when it is text only and offline. `cstate skills add`
// checks the second kind again, on the files that it installs.
// Server skills match when every word of the query is in the slug, name, description, category or systems.
export async function searchSkills(query, { limit = 10, options = {}, env = process.env } = {}) {
	if (typeof query !== 'string' || !query.trim() || query.length > 200) throw new CStateError('Give a search query of 1 to 200 characters.');
	if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new CStateError('--limit must be a whole number from 1 to 50.');
	const words = query.toLowerCase().split(/\s+/).filter(Boolean), skills = [], errors = [];
	const serverWanted = options.url || options.token || env.CSTATE_URL || env.CSTATE_TOKEN;
	const [server, catalogue, makers] = await Promise.allSettled([
		serverWanted ? (async () => createClient(resolveConfig(options, env)).listSkills())() : Promise.resolve(null),
		searchCatalogue(query, { limit }),
		officialMakers(),
	]);
	if (server.status === 'rejected') errors.push({ origin: 'server', message: server.reason.message });
	else if (server.value?.enabled) {
		const found = server.value.skills.filter(skill => {
			const text = [skill.slug, skill.name, skill.description, skill.category, ...(skill.systems ?? [])].join(' ').toLowerCase();
			return words.every(word => text.includes(word));
		});
		for (const { slug, name, description, category, systems, checksum } of found.slice(0, limit))
			skills.push({ origin: 'server', environment: server.value.environment ?? null, slug, name, description, category, systems, checksum, install: `cstate skills pull ${slug}` });
	}
	if (catalogue.status === 'rejected') errors.push({ origin: 'skills.sh', message: catalogue.reason.message });
	else {
		if (makers.status === 'rejected') errors.push({ origin: 'skills.sh', message: makers.reason.message });
		const rows = catalogue.value.map(found => ({ origin: 'skills.sh', ...found, official: makers.status === 'fulfilled' && isOfficial(found.source, makers.value), textOnly: null, install: null }));
		const waiting = rows.filter(row => !row.official);
		await Promise.all(Array.from({ length: 8 }, async () => {
			// A skill that cannot be read keeps null: unknown, and no install command.
			for (let row; (row = waiting.shift());) try { row.textOnly = !textOnlyProblems(await catalogueFiles(row.source, row.skill)).length; } catch {}
		}));
		for (const row of rows) {
			// The id comes from skills.sh and lands in a command, so it must be plain.
			if (!/^[\w.-]+\/[\w.-]+\/[\w.-]+$/.test(row.id)) row.textOnly = null;
			else if (row.official) row.install = `npx skills add ${row.source} --skill ${row.skill}`;
			else if (row.textOnly) row.install = `cstate skills add ${row.id}`;
		}
		skills.push(...rows);
	}
	return { query, skills, errors };
}
