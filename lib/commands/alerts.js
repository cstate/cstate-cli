import { print, connect, part, when, table } from './remote-output.js';

// Person alerts on a cState Monitor server (/v1/alerts): the alerts in the cState inbox of the people of the workspace.
// Scripts send them (cstate health does). Here a person reads them, acknowledges them and marks them done.

async function listCmd(options) {
	const { alerts } = await connect(options).request('GET', `/v1/alerts?state=${options.all ? 'all' : 'open'}`);
	if (options.json) return print({ alerts });
	if (!alerts.length) return console.log(options.all ? 'No alerts.' : 'No open alerts.');
	table(alerts, [['ID', a => a.id], ['STATE', a => a.state], ['LEVEL', a => a.level], ['SINCE', a => when(a.createdAt)],
		['TITLE', a => `${a.title}${a.count > 1 ? ` (${a.count} times)` : ''}${a.acknowledgedBy ? ` - seen by ${a.acknowledgedBy}` : ''}`]]);
}

async function ackCmd(id, options) {
	const { alert } = await connect(options).request('POST', `/v1/alerts/${part(id)}/acknowledge`, {});
	if (options.json) return print({ alert });
	console.log(alert.state === 'resolved' ? `Alert ${alert.id} is already done.` : `Alert ${alert.id} is acknowledged. The repeats and alarms stop.`);
}

async function resolveCmd(id, options) {
	const { alert } = await connect(options).request('POST', `/v1/alerts/${part(id)}/resolve`, {});
	if (options.json) return print({ alert });
	console.log(`Alert ${alert.id} is done. It leaves every inbox.`);
}

export function registerAlerts(program, remote) {
	const alerts = program.command('alerts').description('Alerts in the cState inbox of your team: list, acknowledge and mark done');
	const leaf = (name, description, settings) => remote(alerts.command(name, settings)).description(description).option('--json', 'Print the server JSON');
	leaf('list', 'List open and acknowledged alerts, newest first', { isDefault: true }).allowExcessArguments(false).option('--all', 'Also alerts that are done').action(listCmd);
	leaf('ack', 'Acknowledge an alert: the repeats and alarms stop (needs a responder token)').alias('acknowledge').argument('<id>', 'Alert id').action(ackCmd);
	leaf('resolve', 'Mark an alert done: it leaves every inbox').alias('done').argument('<id>', 'Alert id').action(resolveCmd);
}
