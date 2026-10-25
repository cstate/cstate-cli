#!/usr/bin/env node

import { program } from 'commander';
import createCmd from '../lib/commands/create.js';
import createInputCmd from '../lib/commands/create-input.js';
import draftCmd from '../lib/commands/draft.js';
import devCmd from '../lib/commands/dev.js';
import * as hugo from '../lib/hugo.js';

program
	.name('cstate')
	.description('CLI to manage your cState status pages')
	.version('1.0.0')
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

program.command('draft')
	.description('Create a new post from a pre-defined template')
	.action(draftCmd);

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
