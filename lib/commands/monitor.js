import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serverMonitorProgram, monitorbotWords } from './server-monitor.js';

// The program `cstate-monitor` runs the monitors on this computer. The Mac app has it inside, and the install script puts it on a server.
// This command gives it the same words, so both show and change the same monitors.

const here = fileURLToPath(new URL('../..', import.meta.url));
const runs = path => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };

export function monitorProgram() {
	const app = 'cState.app/Contents/Resources/cstate-monitor';
	return [
		process.env.CSTATE_MONITOR_BIN,
		// This command is in the Mac app too, next to the program.
		resolve(here, '../cstate-monitor'),
		...(process.platform === 'darwin' ? [join('/Applications', app), join(homedir(), 'Applications', app)] : []),
		...(process.env.PATH ?? '').split(delimiter).filter(Boolean).map(folder => join(folder, 'cstate-monitor')),
	].find(path => path && runs(path));
}

export function monitorCmd(args) {
	const program = monitorProgram();
	if (!program) {
		throw new Error((process.platform === 'darwin'
			? 'The monitor is part of the cState Mac app. Install it from https://cstate.app and run this again.'
			: 'The monitor is not on this computer. Install it: curl -fsSL https://cstate.app/install.sh | sh')
			+ ' For the monitors of your cState Monitor server, add --monitorbot.');
	}
	const { status, error } = spawnSync(program, args, { stdio: 'inherit' });
	if (error) throw error;
	process.exitCode = status ?? 1;
}

// `remote` adds --url and --token. With --monitorbot, cstate monitor uses the monitors of the cState Monitor server.
export function registerMonitor(program, remote) {
	const pass = (name, description, before = [], words = words => monitorCmd([...before, ...words])) => program.command(name)
		.description(description)
		.argument('[words...]')
		.allowUnknownOption()
		.passThroughOptions()
		.helpOption(false)
		.action(words);
	pass('monitor', 'Watch websites, ports and jobs from this computer: add, list, check, backup, history, invite. Add --monitorbot for the monitors of your cState Monitor server. See cstate monitor --help', [], words => {
		const server = monitorbotWords(words);
		if (server) return serverMonitorProgram(remote).parseAsync(server, { from: 'user' });
		monitorCmd(words);
		if (words.some(word => ['--help', '-h'].includes(word))) console.log('\nFor the monitors of your cState Monitor server: cstate monitor --monitorbot --help');
	});
	pass('locations', 'List the computers that run your monitors', ['locations']);
	pass('join', 'Connect this computer with a code from cState on your Mac or iPhone', ['join']);
}
