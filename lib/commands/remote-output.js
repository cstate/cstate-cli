import fs from 'node:fs/promises';
import { createClient, resolveConfig, CStateError } from '../agent/client.js';

// Shared by the commands that talk to a cState Monitor server: on call, server monitors, incidents and alerts.
export const print = value => console.log(JSON.stringify(value, null, 2));
export const connect = options => createClient(resolveConfig(options));
export const part = value => encodeURIComponent(value);

const pad = number => String(number).padStart(2, '0');
// Local time to the minute, for example 2026-12-24 14:05. The server sends ISO text or milliseconds.
export function when(value) {
	if (value === null || value === undefined || value === '') return '-';
	const at = new Date(value);
	if (Number.isNaN(at.getTime())) return String(value);
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

// A time the person typed, in their own time zone unless it names one. The server gets ISO text in UTC.
export function timeOption(value, flag) {
	const at = Date.parse(value ?? '');
	if (!Number.isFinite(at)) throw new CStateError(`${flag} needs a date and time, for example 2026-12-25T09:00.`);
	return new Date(at).toISOString();
}

export function wholeNumber(value, flag, { min = 1, max = 100000 } = {}) {
	if (value === undefined) return undefined;
	const number = Number(value);
	if (!Number.isInteger(number) || number < min || number > max) throw new CStateError(`${flag} must be a whole number from ${min} to ${max}.`);
	return number;
}

// Aligned columns. The last column is not padded.
export function table(rows, columns) {
	const cells = rows.map(row => columns.map(([, get]) => String(get(row) ?? '')));
	const widths = columns.map(([head], index) => Math.max(head.length, ...cells.map(cell => cell[index].length)));
	const line = values => values.map((value, index) => index === values.length - 1 ? value : value.padEnd(widths[index])).join('  ').trimEnd();
	console.log(line(columns.map(([head]) => head)));
	for (const values of cells) console.log(line(values));
}

// --input <file>, or - for stdin: one JSON value.
export async function readJson(file) {
	let text;
	if (file === '-') {
		const chunks = [];
		for await (const chunk of process.stdin) chunks.push(chunk);
		text = Buffer.concat(chunks).toString('utf8');
	} else {
		try { text = await fs.readFile(file, 'utf8'); } catch (error) { throw new CStateError(`Cannot read ${file}: ${error.code || error.message}.`); }
	}
	try { return JSON.parse(text); } catch { throw new CStateError(`${file === '-' ? 'stdin' : file} does not hold valid JSON.`); }
}

// --affected "API, Website" or --affected API --affected Website.
export const list = (value, previous = []) => [...previous, ...value.split(',').map(item => item.trim()).filter(Boolean)];
