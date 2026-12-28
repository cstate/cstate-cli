#!/usr/bin/env node

import { program } from 'commander';
import { version } from '../lib/version.js';
import {audienceBuild} from '../lib/commands/audiences.js';
import createCmd from '../lib/commands/create.js';
import createInputCmd from '../lib/commands/create-input.js';
import draftCmd from '../lib/commands/draft.js';
import devCmd from '../lib/commands/dev.js';
import * as hugo from '../lib/hugo.js';
import { askCmd, asksCmd, answerCmd, askAnswerCmd, pageCmd, statusCmd } from '../lib/commands/agent.js';
import { hookCmd } from '../lib/commands/hook.js';
import { skillsListCmd, skillsSearchCmd, skillsAddCmd, skillsShowCmd, skillsPullCmd, skillsPushCmd, skillsRmCmd } from '../lib/commands/skills.js';
import { registerSecurity } from '../lib/commands/security.js';
import { registerRunner } from '../lib/commands/runner.js';
import { registerHealth } from '../lib/commands/health.js';
import { registerMonitor } from '../lib/commands/monitor.js';
import { registerConnect } from '../lib/commands/connect.js';
import { registerOncall } from '../lib/commands/oncall.js';
import { registerIncident } from '../lib/commands/incident.js';
import { registerAlerts } from '../lib/commands/alerts.js';
import { registerJob } from '../lib/commands/job.js';
import { registerNight } from '../lib/commands/night.js';
import { registerCare } from '../lib/commands/care.js';
import { registerQuiet } from '../lib/commands/quiet.js';
import { registerVendor } from '../lib/commands/vendor.js';

program
	.name('cstate')
	.description('CLI to manage your cState status pages')
	.version(version)
	.enablePositionalOptions();

program.command('create')
	.description('Create a new incident or informational post')
	.option('--input <file>', 'Create without prompts from a JSON file, or - for stdin')
	.option('--site <directory>', 'Target site directory (defaults to the current directory)')
	.option('--json', 'Print the created record path and type as JSON')
	.action(async (options) => {
		if (options.input) return createInputCmd(options);
		if (options.json) throw new Error('--json requires --input.');
		if (!process.stdin.isTTY) throw new Error('Interactive authoring requires a terminal. Use cstate create --input <file|-> for automation.');
		return createCmd({ cwd: options.site });
	});

program.command('validate')
 .description('Validate and preview a JSON draft without writing files')
 .requiredOption('--input <file>', 'JSON draft file or - for stdin')
 .option('--site <directory>', 'Target site configuration')
 .action(options=>createInputCmd({...options,validate:true,json:true}));

program.command('draft')
	.description('Create a new post from a pre-defined template')
	.action(draftCmd);

program.command('audiences')
 .description('Build separate audience-filtered static sites')
 .requiredOption('--config <file>', 'Audience YAML configuration')
 .requiredOption('--output <directory>', 'Empty output directory outside the source site')
 .option('--site <directory>', 'Source site directory')
 .option('--theme-root <directory>', 'Use a local cState theme checkout')
 .action(audienceBuild);

// Agent paging: an agent asks a human through MonitorBot and waits for the answer.
// Connection: --url/--token, or the environment variables CSTATE_URL and CSTATE_TOKEN.
const remote = command => command
	.option('--url <url>', 'MonitorBot address (default: CSTATE_URL)')
	.option('--token <token>', 'MonitorBot token (default: CSTATE_TOKEN)');

// Monitors that run on this computer, or with --monitorbot the monitors of the cState Monitor server.
registerMonitor(program, remote);

// Positional options: `cstate ask answer ... --json` gives --json to answer, not to ask.
const ask = remote(program.command('ask'))
	.enablePositionalOptions()
	.helpCommand(false)
	.description('Ask a human for approval; with --wait exit 0 approved, 2 denied, 3 expired or no answer. cstate ask answer answers one')
	.argument('[title]', 'What you want to do, up to 200 characters')
	.option('--detail <text>', 'The exact command or reason, up to 4000 characters')
	.option('--agent <name>', 'Who asks', process.env.CSTATE_AGENT || 'cstate-cli')
	.option('--kind <kind>', 'approval or question', 'approval')
	.option('--wait [seconds]', 'Wait for the answer (default 600 seconds)')
	.option('--expires <seconds>', 'When the ask expires (default: the --wait time, else 3600)')
	.option('--json', 'Print JSON')
	.action((title, options) => {
		// `cstate ask --wait "Push to main"`: the title was read as the wait time.
		if (title === undefined && typeof options.wait === 'string' && !/^\d+$/.test(options.wait)) { title = options.wait; options.wait = true; }
		if (!title) throw new Error('Give the ask a title, for example: cstate ask "Push to main" --wait');
		return askCmd(title, options);
	});

remote(ask.command('answer'))
	.description('Approve or deny an ask, with a note for the agent (needs a responder token)')
	.argument('<id>', 'Ask id')
	.option('--approve', 'Approve')
	.option('--deny', 'Deny')
	.option('--note <text>', 'Note for the agent, up to 1000 characters')
	.option('--json', 'Print JSON')
	// --url, --token or --json given before the word answer belong to ask; they count here too.
	.action((id, options, command) => askAnswerCmd(id, { ...command.parent.opts(), ...options }));

remote(program.command('asks'))
	.description('List pending asks')
	.option('--all', 'Include answered and expired asks')
	.option('--json', 'Print JSON')
	.action(asksCmd);

remote(program.command('answer'))
	.description('Answer an ask (needs a responder token)')
	.argument('<id>', 'Ask id')
	.argument('<decision>', 'approve or deny')
	.option('--note <text>', 'Note for the agent, up to 1000 characters')
	.option('--json', 'Print JSON')
	.action(answerCmd);

remote(program.command('page'))
	.description('Page the person on call')
	.argument('<title>', 'What is wrong, up to 200 characters')
	.option('--detail <text>', 'What you saw and what you need')
	.option('--agent <name>', 'Who pages', process.env.CSTATE_AGENT || 'cstate-cli')
	.option('--json', 'Print JSON')
	.action(pageCmd);

remote(program.command('status'))
	.description('Show the MonitorBot status summary')
	.option('--json', 'Print JSON')
	.action(statusCmd);

remote(program.command('mcp'))
	.description('Run the MCP server of cState on stdio. It finds the monitors of this computer by itself. See cstate connect --help')
	.option('--only <groups>', 'Only these groups of tools: status, people, library, monitors, posts, project, security')
	.option('--agent <name>', 'Agent name shown to the human (default: the MCP client name)')
	.action(async options => (await import('../lib/commands/mcp.js')).mcpCmd(options));

remote(program.command('hook'))
	.description('Agent hook: reads the hook JSON on stdin and asks a human before the tool runs')
	.argument('<agent>', 'claude-code')
	.option('--match <regex>', 'Only ask when "<tool name> <command or input>" matches, for example "^Bash .*(git push|rm -rf)"')
	.option('--wait <seconds>', 'How long to wait before the normal prompt takes over (default 300)')
	.option('--agent <name>', 'Agent name shown to the human', 'Claude Code')
	.action(hookCmd);

// On call, incidents and person alerts on the cState Monitor server. Same connection options as above.
registerOncall(program, remote);
registerConnect(program);
registerIncident(program, remote);
registerAlerts(program, remote);

// Agent skills: runbooks (a folder with SKILL.md) that the MonitorBot server holds for its environment.
const skills = program.command('skills')
	.description('List, read, pull and push the agent skills of the MonitorBot server, and search the skills.sh catalogue');

remote(skills.command('list', { isDefault: true }))
	.description('List the skills on the server: slug, name, category, systems, short checksum')
	.option('--json', 'Print JSON')
	.action(skillsListCmd);

remote(skills.command('search'))
	.description('Search the skills.sh catalogue and, when CSTATE_URL and CSTATE_TOKEN are set, the skills of the server')
	.argument('<query...>', 'Words to search for')
	.option('--limit <number>', 'Results from each place, 1 to 50 (default 10)')
	.option('--json', 'Print JSON')
	.action((words, options) => skillsSearchCmd(words.join(' '), options));

skills.command('add')
	.description('Install a skills.sh skill of an official maker, or one that is text only and offline')
	.argument('<id>', 'owner/repo/skill')
	.option('--to <target>', 'claude (~/.claude/skills), or codex or agents (~/.agents/skills)', 'claude')
	.option('--project', 'Use the current project and not the home directory')
	.option('--json', 'Print JSON')
	.action(skillsAddCmd);

remote(skills.command('show'))
	.description('Print the SKILL.md of a skill')
	.argument('<slug>', 'Skill slug')
	.option('--json', 'Print the skill with all files as JSON')
	.action(skillsShowCmd);

remote(skills.command('pull'))
	.description('Write a skill folder to a local skills directory; exit 1 when a local folder holds other content')
	.argument('[slug]', 'Skill slug')
	.option('--all', 'Pull every skill on the server')
	.option('--to <target>', 'claude (~/.claude/skills), codex (~/.codex/skills), agents (~/.agents/skills) or a directory', 'claude')
	.option('--project', 'Use the current project (./.claude/skills) and not the home directory')
	.option('--force', 'Replace a local folder that holds other content')
	.option('--json', 'Print JSON')
	.action(skillsPullCmd);

remote(skills.command('push'))
	.description('Upload a local skill folder to the server (needs an owner token)')
	.argument('<folder>', 'Folder with SKILL.md at its root')
	.option('--slug <slug>', 'Skill slug on the server (default: the folder name)')
	.option('--json', 'Print JSON')
	.action(skillsPushCmd);

remote(skills.command('rm'))
	.description('Remove a skill from the server (needs an owner token)')
	.argument('<slug>', 'Skill slug')
	.option('--json', 'Print JSON')
	.action(skillsRmCmd);

// Internal, hidden from help: the cState Mac app installs, removes, checks and updates agent skills through this
// helper. One JSON request on stdin, one JSON result on stdout. See lib/skills-helper.js.
program.command('_skills-helper', { hidden: true })
	.description('Internal: skills helper for the cState apps')
	.action(async () => (await import('../lib/skills-helper.js')).helperMain());

// Security: repositories, scans and findings of MonitorBot's /v1/security routes. Same connection options as above.
registerSecurity(program, remote);
// The runner: a program on your computer that does the work MonitorBot asks for. It has its own token.
registerRunner(program);
// Health: looks at PHP, Node, Rust and Laravel queues on this server and sends alerts. It has its own key.
registerHealth(program);
// Jobs: runs a command and tells its monitor what came out.
registerJob(program);
// The night: an agent works alone, with a spend cap, tests and checkpoints.
registerNight(program);
// What the software needs from its owner, and how each project runs.
registerCare(program);
registerQuiet(program);
registerVendor(program);

// Passthrough commands keep value-taking flags, argument ordering, and a
// downstream -- separator. A leading -- belongs to this wrapper and is consumed.
for (const [name, description, action] of [
	['dev', 'Run Hugo development server with cstate theme', devCmd],
	['serve', 'Alias for hugo server', hugo.serve],
	['build', 'Build the site with Hugo', hugo.build],
]) {
	program.command(name)
		.description(description)
		.argument('[hugoArgs...]')
		.allowUnknownOption()
		.passThroughOptions()
		.action((args) => action(args));
}

// Add help message for the main command
program.on('--help', () => {
	console.log('');
	console.log('Examples:');
	console.log('  $ cstate create       # Create a new incident post');
	console.log('  $ cstate draft        # Create a new post from a template');
	console.log('  $ cstate dev          # Run dev server from /exampleSite');
	console.log('  $ cstate serve        # Run hugo serve');
	console.log('  $ cstate build        # Build with Hugo');
	console.log('  $ cstate build -w     # Build with Hugo with watch flag');
	console.log('  $ cstate oncall       # Who is on call now, open pages and cover requests');
	console.log('  $ cstate monitor --monitorbot list   # The monitors of your cState Monitor server');
	console.log('  $ cstate security status   # Open findings, last scan and spend from MonitorBot');
});

try {
	await program.parseAsync(process.argv);
} catch (error) {
	console.error(`Error: ${error.shortMessage || error.message}`);
	process.exitCode = Number.isInteger(error.exitCode) && error.exitCode > 0 ? error.exitCode : 1;
}

// Display help if no command is specified
if (!process.argv.slice(2).length) {
	program.outputHelp();
}
