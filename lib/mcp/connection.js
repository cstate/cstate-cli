import { createClient, resolveConfig, CStateError } from '../agent/client.js';
import { localConfig } from '../agent/local.js';

// How an agent reaches cState. A named server uses the token that the person gave.
// On this computer the agent gets its own token from the engine: it can read and ask, and a person can end it. It never works with the token of the owner.

const names = { 'claude-code': 'Claude Code', 'claude-ai': 'Claude', 'claude-desktop': 'Claude', 'codex': 'Codex', 'codex-mcp-client': 'Codex', 'codex-cli': 'Codex', opencode: 'OpenCode', cursor: 'Cursor', 'cursor-vscode': 'Cursor' };
/** The name that a person knows, for the name that a program sends. */
export const agentName = name => { const plain = String(name || '').replace(/[\p{C}]/gu, '').trim(); return (names[plain.toLowerCase()] || plain || 'AI agent').slice(0, 60); };

export function createConnection(options = {}, env = process.env, name = () => options.agent) {
	const tokens = new Map();
	return async function connect() {
		if (options.url || options.token || env.CSTATE_URL || env.CSTATE_TOKEN) return { client: createClient(resolveConfig(options, env)), local: false };
		const local = localConfig(env);
		if (!local) throw new CStateError('No monitors run on this computer. Open cState, or set CSTATE_URL and CSTATE_TOKEN.');
		const agent = agentName(name()), key = `${local.base}\n${local.token}\n${agent}`;
		if (!tokens.has(key)) tokens.set(key, createClient(local).request('POST', '/v1/agents', { name: agent }).then(answer => answer.token, error => {
			// An engine from before agent tokens has no such route.
			if (error.status === 404) return local.token;
			tokens.delete(key);
			throw error;
		}));
		return { client: createClient({ base: local.base, token: await tokens.get(key), refused: `The access of ${agent} ended. A person can connect it again in cState, or with: cstate connect "${agent}"` }), local: true };
	};
}
