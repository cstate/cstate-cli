import { spawn } from 'node:child_process';
import { CStateError } from '../agent/client.js';
import { anyClient } from '../agent/local.js';

// `cstate quiet shop --for 30m -- ./update.sh`: no alerts and no posts while you work. It ends with the script, or at the time limit.

const minutes = value => { const [, n, unit] = /^(\d{1,4})\s*(m|min|h)?$/.exec(value.trim()) || []; const made = n * (unit === 'h' ? 60 : 1); if (!(made >= 1 && made <= 1440)) throw new CStateError('--for is a time from 1m to 24h, such as 30m.'); return made; };
const names = list => list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
export const over = down => down.length ? `Work is over. ${down.length === 1 ? '1 thing is' : `${down.length} things are`} still down: ${names(down)}.` : 'Work is over. Everything works.';
const run = command => new Promise(done => {
	const child = spawn(command[0], command.slice(1), { stdio: 'inherit' }), pass = signal => child.kill(signal), signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
	for (const signal of signals) process.on(signal, pass);
	const end = code => { for (const signal of signals) process.off(signal, pass); done(code); };
	child.on('error', error => { console.error(error.code === 'ENOENT' ? `There is no command "${command[0]}".` : error.message); end(127); });
	child.on('close', (code, signal) => end(signal ? 1 : code));
});

export function registerQuiet(program) {
	const server = command => command.option('--url <url>', 'A Monitor server (default: this computer)').option('--token <token>', 'Its token').option('--json', 'Print JSON');
	const quiet = server(program.command('quiet').description('No alerts and no posts while you work on something. With -- <command> it ends when the command ends')
		.argument('[monitors...]', 'Names of monitors or a project (default: all). After --, the command to run').option('--for <time>', 'The longest time: 30m or 2h', '30m').option('--reason <text>', 'What you do'));
	quiet.action(async (words, options) => {
		// Commander drops the "--" itself, so the place of the command comes from the words of the shell.
		const split = process.argv.indexOf('--'), command = split < 0 ? [] : process.argv.slice(split + 1), monitors = command.length ? words.slice(0, words.length - command.length) : words;
		const client = anyClient(options), length = minutes(options.for), { quiet: one } = await client.request('POST', '/v1/quiet', { monitors, minutes: length, reason: options.reason || command.join(' ').slice(0, 200) });
		const until = new Date(one.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
		if (!command.length) { console.log(options.json ? JSON.stringify(one, null, '\t') : `Quiet until ${until}. End it earlier with: cstate quiet end ${one.id}`); return; }
		console.error(`Quiet until ${until}, or until the command ends.`);
		const code = await run(command);
		// The answer of the command stays, whatever the server says next.
		process.exitCode = code;
		// The limit can pass before the command ends. Then the alerts are on already.
		const answer = await client.request('DELETE', `/v1/quiet/${one.id}`, undefined, { timeout: 60000 }).catch(error => { if (error.status !== 404) console.error(`The quiet time did not end: ${error.message} It ends at ${until}.`); return error.status === 404 ? null : undefined; });
		if (answer !== undefined) console.error(answer ? over(answer.stillDown) : `The command took longer than ${options.for}. The alerts came back on at ${until}.`);
	});
	server(quiet.command('end').description('The work is over').argument('<id>')).action(async (id, options, command) => { const all = command.optsWithGlobals(), answer = await anyClient(all).request('DELETE', `/v1/quiet/${encodeURIComponent(id)}`, undefined, { timeout: 60000 }); console.log(all.json ? JSON.stringify(answer, null, '\t') : over(answer.stillDown)); });
	server(quiet.command('list').description('What is quiet now')).action(async (options, command) => { const all = command.optsWithGlobals(), { quiet: now } = await anyClient(all).request('GET', '/v1/quiet'); if (all.json) return console.log(JSON.stringify(now, null, '\t')); if (!now.length) console.log('Nothing is quiet.'); for (const one of now) console.log(`${one.id}  until ${new Date(one.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}  ${one.reason || 'no reason given'}`); });
}
