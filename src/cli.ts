#!/usr/bin/env bun
/**
 * The command line. Most of the time it is just `facetshot <targets>`; everything else is a word in front.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from './config.ts';
import { EXIT, explain, FacetshotError, UsageError } from './errors.ts';
import { listRuns, stateDir, type RunRequest } from './run.ts';
import { markdown, summarize } from './output/manifest.ts';
import { spawn } from 'node:child_process';

/** Opens a file the way double-clicking it would. */
function openFile(file: string): void {
	const [command, ...args] =
		process.platform === 'darwin'
			? ['open', file]
			: process.platform === 'win32'
				? ['cmd', '/c', 'start', '', file]
				: ['xdg-open', file];
	spawn(command, args, { detached: true, stdio: 'ignore' }).unref();
}
import { listing } from './listing.ts';
import type { CellResult, Manifest } from './types.ts';
import { VERSION } from './version.ts';
import { parseStep } from './flows.ts';
import { imageSize } from './output/budget.ts';

interface Parsed {
	command: string;
	positional: string[];
	flags: Record<string, string | true>;
}

const COMMANDS = [
	'run',
	'check',
	'diff',
	'list',
	'init',
	'doctor',
	'setup',
	'uninstall',
	'mcp',
	'daemon',
	'baseline',
	'clean',
	'open',
	'act',
	'look',
	'close',
	'logs',
	'help',
	'version'
];
/** Flags that take a value. Everything else is a switch. */
const VALUED = new Set([
	'url',
	'browser',
	'on',
	'as',
	'p',
	'profile',
	'checks',
	'out',
	'diff',
	'config',
	'image-size',
	'agent',
	'c',
	'do',
	'format',
	'save',
	'keep',
	'level'
]);
/** Flags that may be given more than once; their values are kept in order, joined by a newline. */
const REPEATED = new Set(['do']);
const SHORT: Record<string, string> = { p: 'profile', c: 'config', h: 'help', v: 'version' };

export function parseArgs(argv: string[]): Parsed {
	const flags: Record<string, string | true> = {};
	const positional: string[] = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === '--') {
			positional.push(...argv.slice(i + 1));
			break;
		}
		const long = /^--([\w-]+)(?:=(.*))?$/.exec(arg);
		const short = /^-(\w)$/.exec(arg);
		if (long || short) {
			const raw = long ? long[1] : short![1];
			const name = SHORT[raw] ?? raw;
			if (long?.[2] !== undefined)
				flags[name] =
					REPEATED.has(name) && typeof flags[name] === 'string'
						? `${flags[name]}\n${long[2]}`
						: long[2];
			else if (VALUED.has(raw) || VALUED.has(name)) {
				const next = argv[i + 1];
				// `--diff` alone compares with the previous run; another baseline is named as --diff=<name>.
				if (name === 'diff') flags[name] = 'previous';
				else if (next === undefined) throw new UsageError(`--${raw} needs a value.`);
				else {
					flags[name] =
						REPEATED.has(name) && typeof flags[name] === 'string'
							? `${flags[name]}\n${next}`
							: next;
					i += 1;
				}
			} else flags[name] = true;
		} else positional.push(arg);
	}
	const first = positional[0];
	const command = first && COMMANDS.includes(first) ? (positional.shift() as string) : 'run';
	return { command, positional, flags };
}

const list = (value: string | true | undefined) =>
	typeof value === 'string'
		? value
				.split(',')
				.map((item) => item.trim())
				.filter(Boolean)
		: undefined;

const HELP = `facetshot ${VERSION}: screenshots of your app's screens on several devices and display settings at once.

Usage
  facetshot <targets…> [--on devices] [--as variants]   take screenshots
  facetshot check <targets…>                            read the screens for problems, no screenshots
  facetshot diff                                        run the last command again and show what changed
  facetshot list [devices|variants|profiles|flows|checks|runs|sessions]
  facetshot init [--url <address>] [--agent claude|codex|cursor|all]  write a starter config and connect your agent
  facetshot setup [--browser webkit,firefox]            install the browsers facetshot uses, then run doctor
  facetshot doctor                                      check this machine and say how to fix what's missing
  facetshot uninstall [--browsers] [--yes]              remove facetshot from this machine and project (asks first)
  facetshot mcp                                         run as an MCP server over stdio (for AI agents)
  facetshot baseline save|list|rm <name>                keep a run to compare against later
  facetshot daemon status|release|stop [--force]       the background helper that keeps browsers and servers running;
                                                        release lets go of this checkout's servers, sessions, simulators
  facetshot clean [--all] [--machine [--force]]         remove this checkout's runs, test data and saved sign-ins;
                                                        --machine also the shared caches and facetshot's simulators

Sessions (a page kept open to work step by step)
  facetshot open <target> [--on device] [--as variant]  open a page; prints its id, a screenshot, logs and what's clickable
  facetshot act <id> <step…> [--full] [--tree]          do steps, then show the page again
  facetshot look <id> [--full] [--tree]                  show the page again
                         (--no-elements, --no-screenshot: leave out the list of what's on screen, or the screenshot)
  facetshot close <id> [--save flows/name.yaml]          close it (and keep the steps that worked as a flow)
                         (--keep <folder>: copy its screenshots and log there first, so they aren't deleted)
  facetshot logs <id|run|latest> [--follow] [--level debug|info|warn|error] [--json]

Steps (--do, act, flows)
  click: dblclick: rightclick: tap: longpress: hover: focus:  <element>
  fill:<element>=<text>  select:<element>=<option>  drag:<element>><element>  type:<text>  press:Shift+A
  scroll:600  scroll:<element>  scroll:<element>=600  wait:<element>  wait:500 (ms)  gone:<element>  goto:/path  back  forward  reload
  An element is a selector (text=Save, role=button[name='Save'], CSS), a ref from a session's list (e12), or @x,y.

Targets
  /path or https://…     a web page            app:/path        an app screen (simulator or desktop app)
  story:id or Button/*   Storybook stories      preview:Name     SwiftUI previews
  flows/name.yaml        a flow (clicks, typing, then screenshots)

Options
  --on phone,desktop     devices or groups (default: the profile's)
  --as dark,large        variants; combine with + (dark+large)
  --browser webkit       web pages in these browsers instead of Chromium (add chromium to keep it): webkit,
                         firefox, or the installed chrome, msedge, moz-firefox; or per device: --on phone@webkit
  -p, --profile name     a named set of devices and variants from your config; with no targets,
                         the profile's own targets (a batch you run again and again)
  --diff, --diff=name    compare with the previous run, or with a baseline or run id
  --checks a,b|all       which checks to run (facetshot list checks)
  --out folder           write this run to a folder of your choice
  --clean                empty --out first
  --format text|md|json  what to print: a short summary (default), Markdown with the sheets, or the manifest
  --open                 open report.html, every screenshot on one page, when done
  --do <step>            a step before the screenshot, repeatable: --do "click:text=Save" --do shot:saved
  --no-daemon            do everything in this process (slower next time)
  -c, --config file      use this config instead of searching for facetshot.config.ts

Works in any folder; the project needs no package.json. Without a global install (bun add -g facetshot),
type bunx facetshot instead of facetshot.
Docs: README.md and docs/ in the facetshot repository.`;

function lastRequestFile(state: string) {
	return join(state, 'last-request.json');
}

/**
 * Progress on stderr: one line rewritten in a terminal; elsewhere (a pipe, an agent) only the failures, each reason
 * written out once and its repeats pointing back at it, so 24 cells failing alike read as one reason.
 */
export function progress(
	write: (text: string) => void = (text) => void process.stderr.write(text),
	tty = process.stderr.isTTY
): {
	cell: (result: CellResult, done: number, total: number) => void;
	log: (message: string) => void;
	end: () => void;
} {
	let line = '';
	const seen = new Map<string, string>();
	const clear = () => {
		if (tty && line) write('\r\x1b[2K');
	};
	return {
		cell(result, done, total) {
			const mark = result.status === 'ok' ? '✓' : '✗';
			const text = `${mark} ${done}/${total} ${result.screen} ${result.device}/${result.variant}`;
			if (tty) {
				clear();
				line = text;
				write(text);
			} else if (result.status !== 'ok') {
				const reason = result.error ?? 'unknown';
				const first = seen.get(reason);
				if (first) write(`${text}: same as ${first}\n`);
				else {
					seen.set(reason, `${result.screen} ${result.device}/${result.variant}`);
					write(`${text}: ${reason}\n`);
				}
			}
		},
		log(message) {
			clear();
			line = '';
			write(`${message}\n`);
		},
		end() {
			clear();
			line = '';
		}
	};
}

async function shoot(request: RunRequest, flags: Parsed['flags']): Promise<number> {
	const loaded = await loadConfig({
		file: typeof flags.config === 'string' ? flags.config : undefined
	});
	const state = stateDir(loaded.config);
	mkdirSync(state, { recursive: true });
	writeFileSync(lastRequestFile(state), JSON.stringify(request));
	const view = progress();
	let manifest: Manifest;
	if (flags['no-daemon'] || process.env.FACETSHOT_NO_DAEMON) {
		const { run } = await import('./run.ts');
		// Interrupted, a run still stops its servers and removes its test data before exiting. Asked twice, it exits
		// at once; what it started is killed as the process goes (see `track` in engine/procs.ts).
		const controller = new AbortController();
		for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
			process.on(signal, () => {
				if (controller.signal.aborted) process.exit(EXIT.internal);
				view.log(`Stopping (${signal}); cleaning up… (again to stop at once)`);
				controller.abort(new Error(`Stopped by ${signal}.`));
			});
		}
		manifest = await run(request, {
			config: loaded.config,
			log: view.log,
			onCell: view.cell,
			signal: controller.signal
		});
	} else {
		const { runViaDaemon } = await import('./daemon/client.ts');
		manifest = await runViaDaemon(request, {
			configFile: loaded.file,
			cwd: process.cwd(),
			log: view.log,
			onCell: view.cell
		});
	}
	view.end();
	const format = flags.json ? 'json' : typeof flags.format === 'string' ? flags.format : 'text';
	if (format === 'json') process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
	else if (format === 'md') process.stdout.write(markdown(manifest, `${manifest.out}/`));
	else if (format === 'text') process.stdout.write(summarize(manifest, { absolute: true }));
	else throw new UsageError(`Unknown format "${format}".`, 'Use text (default), md or json.');
	if (flags.open) openFile(join(manifest.out, 'report.html'));
	return manifest.counts.failed || manifest.errors.length ? EXIT.someFailed : EXIT.ok;
}

async function listCommand(what: string | undefined, flags: Parsed['flags']): Promise<number> {
	const { config } = await loadConfig({
		file: typeof flags.config === 'string' ? flags.config : undefined
	});
	if (what === 'sessions' && flags.json) {
		const { listSessions } = await import('./daemon/client.ts');
		process.stdout.write(`${JSON.stringify(await listSessions(), null, 2)}\n`);
		return EXIT.ok;
	}
	process.stdout.write(`${await listing(what ?? 'devices', config)}\n`);
	return EXIT.ok;
}

async function baselineCommand(
	action: string | undefined,
	name: string | undefined,
	flags: Parsed['flags']
): Promise<number> {
	const { config } = await loadConfig({
		file: typeof flags.config === 'string' ? flags.config : undefined
	});
	const state = stateDir(config);
	const folder = join(state, 'baselines');
	switch (action) {
		case 'save': {
			if (!name) throw new UsageError('Name the baseline: facetshot baseline save main');
			const latest = listRuns(config)[0];
			if (!latest)
				throw new UsageError('There is no run to save yet.', 'Take some screenshots first.');
			rmSync(join(folder, name), { recursive: true, force: true });
			cpSync(join(state, 'runs', latest), join(folder, name), { recursive: true });
			process.stdout.write(
				`Saved run ${latest} as baseline "${name}". Compare with: facetshot <targets> --diff=${name}\n`
			);
			return EXIT.ok;
		}
		case 'rm':
			if (!name) throw new UsageError('Which baseline? facetshot baseline rm <name>');
			rmSync(join(folder, name), { recursive: true, force: true });
			return EXIT.ok;
		case 'list':
		case undefined: {
			const names = existsSync(folder) ? (await import('node:fs')).readdirSync(folder) : [];
			process.stdout.write(
				names.length
					? `${names.join('\n')}\n`
					: 'No baselines yet. Save one with: facetshot baseline save <name>\n'
			);
			return EXIT.ok;
		}
		default:
			throw new UsageError(`Unknown baseline action "${action}".`, 'Use save, list or rm.');
	}
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
	const parsed = parseArgs(argv);
	const { command, positional, flags } = parsed;
	if (flags.help || command === 'help') {
		process.stdout.write(`${HELP}\n`);
		return EXIT.ok;
	}
	if (flags.version || command === 'version') {
		process.stdout.write(`${VERSION}\n`);
		return EXIT.ok;
	}
	const request = (checkOnly: boolean): RunRequest => ({
		targets: positional,
		on: list(flags.on),
		as: list(flags.as),
		browsers: list(flags.browser),
		profile: typeof flags.profile === 'string' ? flags.profile : undefined,
		checks: list(flags.checks),
		diff: typeof flags.diff === 'string' ? flags.diff : undefined,
		out: typeof flags.out === 'string' ? flags.out : undefined,
		clean: flags.clean === true,
		imageSize:
			typeof flags['image-size'] === 'string'
				? imageSize(flags['image-size'], '--image-size')
				: undefined,
		steps: typeof flags.do === 'string' ? flags.do.split('\n').map(parseStep) : undefined,
		checkOnly
	});
	switch (command) {
		case 'run':
			if (!positional.length && typeof flags.profile !== 'string') {
				process.stdout.write(`${HELP}\n`);
				return EXIT.usage;
			}
			return shoot(request(false), flags);
		case 'check':
			return shoot(request(true), flags);
		case 'diff': {
			const { config } = await loadConfig({
				file: typeof flags.config === 'string' ? flags.config : undefined
			});
			const file = lastRequestFile(stateDir(config));
			if (!existsSync(file))
				throw new UsageError(
					'There is no earlier command to repeat.',
					'Run facetshot <targets> first.'
				);
			const last = JSON.parse(readFileSync(file, 'utf8')) as RunRequest;
			return shoot(
				{
					...last,
					checkOnly: false,
					diff: positional[0] ?? (typeof flags.diff === 'string' ? flags.diff : 'previous')
				},
				flags
			);
		}
		case 'list':
			return listCommand(positional[0], flags);
		case 'baseline':
			return baselineCommand(positional[0], positional[1], flags);
		case 'init': {
			const { init } = await import('./init.ts');
			return init({
				agent: typeof flags.agent === 'string' ? flags.agent : undefined,
				yes: flags.yes === true,
				url: typeof flags.url === 'string' ? flags.url : undefined
			});
		}
		case 'setup': {
			const { setup } = await import('./setup.ts');
			return setup({
				browsers: list(flags.browser),
				configFile: typeof flags.config === 'string' ? flags.config : undefined
			});
		}
		case 'uninstall': {
			const { uninstall } = await import('./uninstall.ts');
			return uninstall({ yes: flags.yes === true, browsers: flags.browsers === true });
		}
		case 'doctor': {
			const { doctor } = await import('./doctor.ts');
			return doctor({ configFile: typeof flags.config === 'string' ? flags.config : undefined });
		}
		case 'mcp': {
			const { serveMcp } = await import('./integrations/mcp.ts');
			await serveMcp();
			return EXIT.ok;
		}
		case 'daemon': {
			const { callerRoot, daemonCommand } = await import('./daemon/client.ts');
			return daemonCommand(positional[0] ?? 'status', {
				root: await callerRoot(typeof flags.config === 'string' ? flags.config : undefined),
				force: flags.force === true
			});
		}
		case 'open':
		case 'act':
		case 'look':
		case 'close':
		case 'logs': {
			const { sessionCommand } = await import('./session-cli.ts');
			return sessionCommand(command, positional, flags);
		}
		case 'clean': {
			const { clean } = await import('./clean.ts');
			return clean({
				configFile: typeof flags.config === 'string' ? flags.config : undefined,
				all: flags.all === true,
				machine: flags.machine === true,
				force: flags.force === true
			});
		}
		default:
			throw new UsageError(`Unknown command "${command}".`);
	}
}

if (import.meta.main) {
	// A closed pipe (`facetshot … | head`) must not kill the process before it has cleaned up.
	process.on('SIGPIPE', () => {});
	process.stdout.on('error', () => {});
	main().then(
		(code) => process.exit(code),
		(error) => {
			process.stderr.write(`\n${explain(error)}\n`);
			process.exit(error instanceof FacetshotError ? error.exitCode : EXIT.internal);
		}
	);
}
