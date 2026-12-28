import os from 'node:os';
import { seconds } from '../agent/client.js';
import { createConnection } from '../mcp/connection.js';

// Contract verified against https://code.claude.com/docs/en/hooks (PermissionRequest and PreToolUse).
// No output with exit 0 means "no decision": Claude Code continues with its normal permission prompt.
const clip = (text, max) => text.length > max ? text.slice(0, max - 1) + '…' : text;

const fileTools = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'], lines = count => `${count} line${count === 1 ? '' : 's'}`;
// What a person needs to decide, and no more: cState Cloud and the phones see the title and the start of the detail.
// A file change shows its path and its size, never its text. A command shows up to 1000 characters.
function shown(tool, value) {
	if (fileTools.includes(tool)) {
		const text = [value.content, value.new_string, value.new_source, ...(Array.isArray(value.edits) ? value.edits.map(edit => edit?.new_string) : [])].filter(item => typeof item === 'string').join('\n');
		return { line: String(value.file_path ?? value.notebook_path ?? ''), detail: [`file: ${value.file_path ?? value.notebook_path ?? 'unknown'}`, text ? `new text: ${Buffer.byteLength(text)} bytes, ${lines(text.split('\n').length)}` : ''].filter(Boolean).join('\n') };
	}
	if (tool === 'Bash' && typeof value.command === 'string') return { line: value.command, detail: clip(value.command, 1000) };
	const short = Object.entries(value).filter(([, item]) => typeof item === 'string' && item.length <= 200).map(([key, item]) => `${key}: ${item}`);
	return { line: typeof value.url === 'string' && value.url.length <= 200 ? value.url : short.join(' '), detail: short.join('\n') };
}
export function summarize(input) {
	const tool = String(input.tool_name || 'Tool'), value = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
	// --match reads the whole input. It stays on this computer.
	const short = typeof value.command === 'string' ? value.command : typeof value.file_path === 'string' ? value.file_path
		: typeof value.url === 'string' ? value.url : JSON.stringify(value);
	const one = text => text.replace(/\s+/g, ' ').trim(), { line, detail } = shown(tool, value);
	return { subject: `${tool} ${one(short)}`, title: clip(one(line) ? `${tool}: ${one(line)}` : tool, 200),
		detail: clip(`${input.cwd ? `cwd: ${input.cwd}\n` : ''}${detail}`, 4000) };
}

export function decisionOutput(event, ask) {
	const by = ask.answeredBy ? ` by ${ask.answeredBy}` : '';
	const note = ask.note ? ` Note: "${ask.note}".` : '';
	const reason = ask.state === 'approved' ? `Approved in cState${by}.${note}` : `Denied in cState${by}.${note} This denial is final. Do not retry the action or work around it.`;
	if (event === 'PreToolUse') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: ask.state === 'approved' ? 'allow' : 'deny', permissionDecisionReason: reason } };
	return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: ask.state === 'approved' ? { behavior: 'allow' } : { behavior: 'deny', message: reason } } };
}

// Returns the JSON to print, or null to fall through to the normal prompt. It never allows without a human approval.
export async function claudeCodeHook(raw, options = {}, { env = process.env, log = message => console.error(message) } = {}) {
	let input;
	try { input = JSON.parse(raw); } catch { log('cstate hook: stdin is not JSON; no decision made.'); return null; }
	const event = input?.hook_event_name;
	if (!['PermissionRequest', 'PreToolUse'].includes(event) || typeof input.tool_name !== 'string') return null;
	const { subject, title, detail } = summarize(input);
	if (options.match !== undefined && !new RegExp(options.match).test(subject)) return null;
	try {
		const wait = seconds(options.wait, '--wait', { fallback: 300, max: 3600 });
		const { client } = await createConnection(options, env, () => options.agent || 'Claude Code')();
		const ask = await client.waitForAsk(await client.createAsk({ title, detail, agent: options.agent || 'Claude Code', device: os.hostname(), kind: 'approval', expiresIn: wait }), wait);
		if (ask.state === 'approved' || ask.state === 'denied') return decisionOutput(event, ask);
		log(`cstate hook: no answer in cState (${ask.state === 'expired' ? 'expired' : 'timeout'}); using the normal permission prompt.`);
	} catch (error) {
		log(`cstate hook: ${error.message} Using the normal permission prompt.`);
	}
	return null;
}

export async function hookCmd(agent, options) {
	if (agent !== 'claude-code') throw new Error('Supported hook: claude-code.');
	if (options.match !== undefined) new RegExp(options.match);
	const chunks = [];
	for await (const chunk of process.stdin) chunks.push(chunk);
	const output = await claudeCodeHook(Buffer.concat(chunks).toString('utf8'), options);
	if (output) process.stdout.write(JSON.stringify(output) + '\n');
}
