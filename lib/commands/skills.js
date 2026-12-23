import path from 'node:path';
import { createClient, resolveConfig, CStateError } from '../agent/client.js';
import { agentMarkers, isOfficial, officialMakers, runHelper } from '../skills-helper.js';
import { checksum, compareFolder, readFolder, searchSkills, targetDirectory, validSlug, verifySkill, writeFolder } from '../agent/skills.js';

const print = value => console.log(JSON.stringify(value, null, 2));
const short = value => String(value).slice(0, 12);
const count = files => `${files.length} ${files.length === 1 ? 'file' : 'files'}`;
const slugRule = 'A skill slug is 1 to 64 characters: a-z, 0-9 and "-", starting with a letter or digit.';

export async function skillsListCmd(options) {
	const result = await createClient(resolveConfig(options)).listSkills();
	if (options.json) return print(result);
	if (!result.enabled) return console.log('Skills are turned off on this server.');
	if (result.environment) console.log(`Environment: ${result.environment}`);
	if (!result.skills.length) return console.log('No skills on this server.');
	for (const skill of result.skills) console.log([skill.slug, skill.name, skill.category, skill.systems.length ? skill.systems.join(',') : 'any system', short(skill.checksum)].join('  '));
}

// One line per result: where it is, then slug, name, category and systems (server) or id, name, installs and maker (skills.sh).
// Exit 1 when no place could be searched.
export async function skillsSearchCmd(query, options) {
	const limit = options.limit === undefined ? 10 : Number(options.limit);
	const result = await searchSkills(query, { limit, options });
	if (options.json) print(result);
	else {
		for (const skill of result.skills) console.log(skill.origin === 'server'
			? ['server', skill.slug, skill.name, skill.category, skill.systems.length ? skill.systems.join(',') : 'any system'].join('  ')
			: ['skills.sh', skill.id, skill.name, skill.installs === null ? 'installs unknown' : `${skill.installs} installs`, skill.official ? 'official' : skill.textOnly ? 'text only' : 'not installable'].join('  '));
		if (!result.skills.length) console.log(`No skills match "${query}".`);
		for (const error of result.errors) console.error(`${error.origin}: ${error.message}`);
	}
	if (!result.skills.length && result.errors.length) process.exitCode = 1;
}

// Installs one skills.sh skill. A skill of a maker that is not official must be text only and offline.
export async function skillsAddCmd(id, options) {
	const [, source, skill] = id.match(/^([\w.-]+\/[\w.-]+)\/([\w.-]+)$/) ?? [];
	if (!source) throw new CStateError('Give a skills.sh id: owner/repo/skill.');
	const agent = { claude: 'claude-code', codex: 'codex', agents: 'universal' }[options.to];
	if (!agent) throw new CStateError('--to must be claude, codex or agents.');
	// When the makers cannot be read, the skill gets the check.
	const official = await officialMakers().then(makers => isOfficial(source, makers), () => false);
	for (const name of agentMarkers) delete process.env[name];
	const result = await runHelper({ op: 'add', source, skills: [skill], agents: [agent], textOnly: !official, ...(options.project ? { scope: 'project', project: process.cwd() } : {}) });
	if (options.json) print(result);
	else if (result.ok) for (const { name, targets } of result.results) console.log(`Installed ${name}: ${targets.map(target => target.path).join(', ')}`);
	else {
		console.error(result.message);
		for (const { reason, file, line } of (result.problems ?? []).slice(0, 10)) console.error(`  ${[file, line].filter(Boolean).join(':')}  ${reason}`);
	}
	if (!result.ok || !result.results.length) process.exitCode = 1;
}

export async function skillsShowCmd(slug, options) {
	const skill = await createClient(resolveConfig(options)).getSkill(slug);
	if (options.json) return print({ skill });
	const body = skill.files.find(file => file.path === 'SKILL.md')?.content ?? '';
	process.stdout.write(body.endsWith('\n') ? body : body + '\n');
}

// Exit 1 when a local folder holds other content and --force is absent. Nothing is written for that skill.
export async function skillsPullCmd(slug, options) {
	if (options.all ? slug : !slug) throw new CStateError('Give one skill slug, or --all.');
	const client = createClient(resolveConfig(options)), directory = targetDirectory(options.to, { project: options.project });
	const slugs = options.all ? (await client.listSkills()).skills.map(skill => skill.slug) : [slug];
	const results = [];
	for (const name of slugs) {
		const skill = verifySkill(await client.getSkill(name)), target = path.join(directory, skill.slug);
		const state = compareFolder(target, skill.files);
		const result = { slug: skill.slug, path: target, checksum: skill.checksum, files: skill.files.map(file => file.path),
			status: state === 'same' ? 'unchanged' : state === 'different' && !options.force ? 'refused' : 'written' };
		if (result.status === 'written') writeFolder(target, skill.files);
		results.push(result);
		if (options.json) continue;
		if (result.status === 'written') console.log(`Wrote ${target} (${count(skill.files)}, checksum ${short(skill.checksum)}): ${result.files.join(', ')}`);
		else if (result.status === 'unchanged') console.log(`${target} is up to date (checksum ${short(skill.checksum)}).`);
		else console.error(`Not written: ${target} holds other content. Use --force to replace the folder.`);
	}
	if (options.json) print({ skills: results });
	else if (!results.length) console.log('No skills on this server.');
	if (results.some(result => result.status === 'refused')) process.exitCode = 1;
}

export async function skillsPushCmd(folder, options) {
	const source = path.resolve(folder), slug = options.slug ?? path.basename(source);
	if (!validSlug(slug)) throw new CStateError(`${slugRule} Use --slug when the folder name is different.`);
	let local;
	try { local = readFolder(source); } catch (error) { throw error.code ? new CStateError(`Cannot read the skill folder ${source} (${error.code}).`) : error; }
	if (!local.files.some(file => file.path === 'SKILL.md')) throw new CStateError(`${source} has no SKILL.md at its root.`);
	if (!options.json) for (const name of local.skipped) console.error(`Left out (hidden): ${name}`);
	const skill = await createClient(resolveConfig(options)).putSkill(slug, local.files);
	if (skill.checksum !== checksum(local.files)) throw new CStateError(`The server stored ${slug} with another checksum. Read it back with: cstate skills show ${slug}`);
	if (options.json) return print({ skill });
	console.log(`Pushed ${skill.slug} (${count(local.files)}, checksum ${short(skill.checksum)}).`);
}

export async function skillsRmCmd(slug, options) {
	if (!validSlug(slug)) throw new CStateError(slugRule);
	await createClient(resolveConfig(options)).deleteSkill(slug);
	if (options.json) return print({ removed: slug });
	console.log(`Removed ${slug} from the server.`);
}
