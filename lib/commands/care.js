import fs from 'node:fs';
import path from 'node:path';
import { CStateError } from '../agent/client.js';
import { anyClient } from '../agent/local.js';
import { facts, file, monitorsOf, text, write } from '../howto.js';

// `cstate care`: what your software needs from you, by date. `cstate how`: one file that says how a project runs.

const day = value => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
export const care = async (options, env) => (await anyClient(options, env).request('GET', `/v1/care?days=${Number(options.days) || 30}`)).care;
/** The file as it would be now. `stale` says that the file in the project is older. */
export async function how(options = {}, env = process.env) {
	const folder = path.resolve(options.folder || '.'); if (!fs.existsSync(path.join(folder, '.git'))) throw new CStateError('This is not the top folder of a project with Git.');
	let monitors = []; try { monitors = monitorsOf(folder, (await anyClient(options, env).request('GET', '/v1/monitors')).monitors || []); } catch { /* The rest of the file is still right. */ }
	const made = text(facts(folder, monitors)); let old = ''; try { old = fs.readFileSync(path.join(folder, file), 'utf8'); } catch { /* It is new. */ }
	return { folder, made, old, stale: !old.includes(made) };
}
export function registerCare(program) {
	const server = command => command.option('--url <url>', 'A Monitor server (default: this computer)').option('--token <token>', 'Its token').option('--json', 'Print JSON');
	const list = server(program.command('care').description('What your software needs from you, sorted by date')).option('--days <n>', 'How far to look. For a holiday, the days until you are back', '30').action(async options => {
		const answer = await care(options); if (options.json) return console.log(JSON.stringify(answer, null, '\t'));
		console.log(answer.text); for (const item of answer.items) console.log(`  ${day(item.due).padEnd(12)} ${item.title}\n${' '.repeat(15)}${item.project}. ${item.note}\n${' '.repeat(15)}${item.id}`);
		if (answer.ahead.length) { console.log('\nIn this time too:'); for (const item of answer.ahead) console.log(`  ${day(item.at).padEnd(12)} ${item.text}`); }
	});
	server(list.command('add').description('Add a date of your own').argument('<title>').requiredOption('--due <date>', 'Such as 2027-03-14').option('--every <days>', 'Comes back after this many days').option('--project <name>').option('--note <text>'))
		.action(async (title, options, command) => { const all = command.optsWithGlobals(); await anyClient(all).request('POST', '/v1/care', { title, due: options.due, every: options.every ? Number(options.every) : undefined, project: options.project, note: options.note }); console.log('Added.'); });
	server(list.command('done').description('You did it').argument('<id>')).action(async (id, options, command) => { await anyClient(command.optsWithGlobals()).request('POST', `/v1/care/${encodeURIComponent(id)}/done`, {}); console.log('Done.'); });
	program.command('how').description('Write how a project runs: commands, deploy, jobs, checks and names of logins').option('--folder <path>', 'The project (default: this folder)').option('--write', `Write it to ${file}`)
		.action(async options => { const answer = await how(options); if (!options.write) return console.log(answer.made); console.log(answer.stale ? `Written: ${path.relative(process.cwd(), write(answer.folder, answer.made))}` : 'Nothing changed.'); });
}
