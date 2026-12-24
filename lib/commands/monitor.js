import { spawnSync } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
		throw new Error(process.platform === 'darwin'
			? 'The monitor is part of the cState Mac app. Install it from https://cstate.app and run this again.'
			: 'The monitor is not on this computer. Install it: curl -fsSL https://cstate.app/install.sh | sh');
	}
	const { status, error } = spawnSync(program, args, { stdio: 'inherit' });
	if (error) throw error;
	process.exitCode = status ?? 1;
}

export function registerMonitor(program) {
	const pass = (name, description, before = []) => program.command(name)
		.description(description)
		.argument('[words...]')
		.allowUnknownOption()
		.passThroughOptions()
		.helpOption(false)
		.action(words => monitorCmd([...before, ...words]));
	pass('monitor', 'Watch websites, ports and jobs from this computer: add, list, check, backup, history, invite. See cstate monitor --help');
	pass('locations', 'List the computers that run your monitors', ['locations']);
	pass('join', 'Connect this computer with a code from cState on your Mac or iPhone', ['join']);
}
