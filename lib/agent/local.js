// The monitors of this computer. The engine writes its port and token in a file that only this person can read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createClient, resolveConfig, CStateError } from './client.js';

export function localConfig(env = process.env) {
	const folder = env.CSTATE_MONITOR_DATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/cState/Monitor') : '/var/lib/cstate-monitor');
	try { const { port, token } = JSON.parse(fs.readFileSync(path.join(folder, 'engine.json'), 'utf8')); return port && token ? { base: `http://127.0.0.1:${port}`, token } : null; } catch { return null; }
}
/** The server that the person named, or else the monitors of this computer. */
export function anyClient(options = {}, env = process.env) {
	const named = options.url || env.CSTATE_URL, local = named ? null : localConfig(env);
	if (!named && !local) throw new CStateError('No monitors run on this computer. Add one in cState, or set CSTATE_URL and CSTATE_TOKEN.');
	return createClient(local || resolveConfig(options, env));
}
