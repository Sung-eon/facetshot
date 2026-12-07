/**
 * Talking to the daemon: start it if it isn't there (or runs older code), send a run, stream its progress back.
 * If it can't be reached, the run happens in this process instead, so a daemon problem never blocks a screenshot.
 */
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { closeSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeFolder, loadConfig } from '../config.ts';
import { EXIT, FacetshotError } from '../errors.ts';
import type { CellResult, Manifest } from '../types.ts';
import type { RunRequest } from '../run.ts';
import {
	SOCKET,
	type Event,
	type Released,
	type ReleaseMessage,
	type SessionMessage
} from './server.ts';
import type { SessionInfo } from '../session.ts';
import type { LogEntry } from '../logs.ts';
import { codeStamp } from './stamp.ts';
import { openLog, waitUntil } from '../engine/procs.ts';

interface Status {
	pid: number;
	stamp: string;
	active: number;
	/** Sessions open: like runs, they would be lost if the daemon were replaced. */
	sessions?: number;
	/** Closing what it holds; it goes once that is done, and a new daemon starts after it. */
	stopping?: boolean;
	idleMinutes: number;
	/** The shared browsers that are running. */
	browsers?: string[];
	projects: { root: string; running: number; sessions?: number; open: string[] }[];
}

function call(
	method: string,
	path: string,
	body?: unknown,
	timeout = 3000
): Promise<{ status: number; text: string }> {
	return new Promise((done, fail) => {
		const req = httpRequest(
			{
				socketPath: SOCKET(),
				method,
				path,
				timeout,
				headers: { 'Content-Type': 'application/json' }
			},
			(response) => {
				let text = '';
				response.setEncoding('utf8');
				response.on('data', (chunk) => (text += chunk));
				response.on('end', () => done({ status: response.statusCode ?? 0, text }));
			}
		);
		req.on('error', fail);
		req.on('timeout', () => req.destroy(new Error('timed out')));
		if (body !== undefined) req.write(JSON.stringify(body));
		req.end();
	});
}

export async function status(): Promise<Status | undefined> {
	if (!existsSync(SOCKET())) return undefined;
	try {
		const { text } = await call('GET', '/status');
		return JSON.parse(text) as Status;
	} catch {
		return undefined;
	}
}

async function startDaemon(): Promise<void> {
	const log = openLog(join(homeFolder(), 'daemon.log'));
	const cli = fileURLToPath(new URL('../cli.ts', import.meta.url));
	const child = spawn(
		process.execPath,
		[...(process.versions.bun ? ['--bun'] : []), cli, 'daemon', 'serve'],
		{
			detached: true,
			stdio: ['ignore', log, log],
			env: process.env
		}
	);
	closeSync(log);
	child.unref();
	if (await waitUntil(async () => !!(await status()), 10_000)) return;
	throw new Error(`The daemon didn't start; see ${join(homeFolder(), 'daemon.log')}.`);
}

/**
 * How long a client waits for a helper running other code to finish what it is doing, so it can be replaced. Running
 * in the client's own process instead would start a second set of browsers and simulators outside the machine's caps.
 */
const REPLACE_WAIT_MS = 5 * 60_000;

const busy = (current: Status) => current.active > 0 || (current.sessions ?? 0) > 0;

/** A daemon running this code, started if need be. Undefined if that can't be had right now. */
async function ensureDaemon(log: (message: string) => void): Promise<boolean> {
	const stamp = codeStamp();
	let current = await status();
	if (current && current.stamp !== stamp && !current.stopping) {
		if (busy(current)) {
			log(
				'The background helper is busy with other facetshot code; waiting for it to finish, so this run shares its browsers and limits…'
			);
			const freed = await waitUntil(
				async () => {
					current = await status();
					return !current || !!current.stopping || !busy(current);
				},
				REPLACE_WAIT_MS,
				{ every: 2000 }
			);
			if (!freed) {
				log(
					`The background helper is still busy after ${REPLACE_WAIT_MS / 60_000} minutes; running this one here instead.`
				);
				return false;
			}
		}
		if (current && !current.stopping) {
			await call('POST', '/stop').catch(() => {});
			current = { ...current, stopping: true };
		}
	}
	if (current?.stopping) {
		// It is closing what it holds; a new one started now would borrow servers it is about to stop.
		log('The background helper is stopping; waiting for it to finish…');
		if (!(await waitUntil(async () => !(await status()), 70_000, { every: 250 }))) return false;
		current = undefined;
	}
	if (!current) await startDaemon();
	return true;
}

export interface ClientOptions {
	configFile?: string;
	cwd: string;
	log: (message: string) => void;
	onCell: (result: CellResult, done: number, total: number) => void;
}

export async function runViaDaemon(request: RunRequest, options: ClientOptions): Promise<Manifest> {
	let ok = false;
	try {
		ok = !process.env.FACETSHOT_NO_DAEMON && (await ensureDaemon(options.log));
	} catch (error) {
		options.log(`${error instanceof Error ? error.message : error} Running here instead.`);
	}
	if (!ok) {
		const { run } = await import('../run.ts');
		const { config } = await loadConfig({ file: options.configFile, cwd: options.cwd });
		return run(request, { config, log: options.log, onCell: options.onCell });
	}
	return new Promise((done, fail) => {
		const req = httpRequest(
			{
				socketPath: SOCKET(),
				method: 'POST',
				path: '/run',
				headers: { 'Content-Type': 'application/json' }
			},
			(response) => {
				let buffer = '';
				let finished = false;
				response.setEncoding('utf8');
				response.on('data', (chunk: string) => {
					buffer += chunk;
					let newline: number;
					while ((newline = buffer.indexOf('\n')) >= 0) {
						const line = buffer.slice(0, newline);
						buffer = buffer.slice(newline + 1);
						if (!line.trim()) continue;
						const event = JSON.parse(line) as Event;
						if (event.type === 'log') options.log(event.message);
						else if (event.type === 'cell')
							options.onCell(event.result as CellResult, event.done, event.total);
						else if (event.type === 'done') {
							finished = true;
							done(event.manifest as Manifest);
						} else if (event.type === 'error') {
							finished = true;
							fail(new FacetshotError(event.message, undefined, event.exitCode));
						}
					}
				});
				response.on('end', () => {
					if (!finished)
						fail(
							new Error(
								'The background helper stopped before the run finished; see ~/.facetshot/daemon.log.'
							)
						);
				});
			}
		);
		req.on('error', fail);
		// Ctrl-C here stops the run there.
		const stop = () => req.destroy();
		process.once('SIGINT', stop);
		// The MCP server sends many runs from one process: don't let listeners pile up.
		req.on('close', () => process.off('SIGINT', stop));
		req.write(
			JSON.stringify({
				request,
				configFile: options.configFile,
				cwd: options.cwd,
				env: process.env
			})
		);
		req.end();
	});
}

/**
 * The checkout a command speaks for: the folder its config is in (or the folder itself without one). What the helper
 * holds is kept per checkout, so this decides what `release` lets go of and whose work `stop` would cut off.
 */
export async function callerRoot(configFile?: string, cwd = process.cwd()): Promise<string> {
	try {
		return (await loadConfig({ file: configFile, cwd })).root;
	} catch {
		return cwd;
	}
}

/** Lets go of what this checkout holds in the helper; undefined when no helper is running. */
export async function releaseCheckout(root: string): Promise<Released | undefined> {
	if (!(await status())) return undefined;
	const { text } = await call('POST', '/release', { root } satisfies ReleaseMessage, 120_000);
	return JSON.parse(text) as Released;
}

/** Stops the helper. Refused (the other checkouts are returned) while another checkout has a run or session going. */
export async function stopDaemon(
	root: string | undefined,
	force = false
): Promise<{ stopped: boolean; others: string[] }> {
	if (!(await status())) return { stopped: true, others: [] };
	const answer = await call('POST', '/stop', { root, force } satisfies ReleaseMessage);
	if (answer.status === 409)
		return { stopped: false, others: (JSON.parse(answer.text) as { others: string[] }).others };
	await waitUntil(async () => !(await status()), 70_000, { every: 250 });
	return { stopped: true, others: [] };
}

/** The words for other checkouts' work that a stop would cut off. */
export function othersText(others: string[]): string {
	return `Other checkouts are working through the background helper: ${others.join(', ')}.`;
}

export async function daemonCommand(
	action: string,
	options: { root?: string; force?: boolean } = {}
): Promise<number> {
	switch (action) {
		case 'serve': {
			const { serve } = await import('./server.ts');
			await serve();
			return new Promise<number>(() => {});
		}
		case 'status': {
			process.stdout.write(statusText(await status(), options.root));
			return EXIT.ok;
		}
		case 'release': {
			const root = options.root ?? process.cwd();
			const released = await releaseCheckout(root);
			if (!released) {
				process.stdout.write('Not running; nothing to let go of.\n');
				return EXIT.ok;
			}
			process.stdout.write(`${releasedText(released)}\n`);
			return EXIT.ok;
		}
		case 'stop': {
			const { stopped, others } = await stopDaemon(options.root, options.force);
			if (!stopped) {
				process.stdout.write(
					`${othersText(others)} Not stopped.\n→ facetshot daemon release lets go of this checkout's servers, sessions and simulators; daemon stop --force stops it for everyone.\n`
				);
				return EXIT.environment;
			}
			process.stdout.write(
				'Stopped. Servers, browsers, simulators and test data it held are closed.\n'
			);
			return EXIT.ok;
		}
		default:
			throw new FacetshotError(
				`Unknown daemon action "${action}".`,
				'Use status, release or stop.',
				EXIT.usage
			);
	}
}

/** What the background helper holds, per checkout, `root` marked as this one. */
export function statusText(current: Status | undefined, root?: string): string {
	if (!current) return 'Not running. It starts by itself with the next screenshot.\n';
	const lines = [
		`Running (pid ${current.pid}), ${current.active} run${current.active === 1 ? '' : 's'} now, idle ${current.idleMinutes} min.`
	];
	for (const line of current.browsers ?? []) lines.push(`  ${line}`);
	for (const project of current.projects) {
		const sessions = project.sessions ?? 0;
		const runs = project.running - sessions;
		const holds = [
			runs > 0 && `${runs} run${runs === 1 ? '' : 's'}`,
			sessions > 0 && `${sessions} session${sessions === 1 ? '' : 's'}`
		].filter(Boolean);
		lines.push(
			`  ${project.root}${project.root === root ? ' (this checkout)' : ''}${holds.length ? `: ${holds.join(', ')}` : ''}`,
			...project.open.map((line) => `    ${line}`)
		);
	}
	return `${lines.join('\n')}\n`;
}

/** One line on what a release did. */
export function releasedText(released: Released): string {
	const parts = [
		`Let go of this checkout's ${released.projects ? 'servers, test data and simulators' : 'nothing (it held nothing)'}${released.sessions ? ` and ${released.sessions} session${released.sessions === 1 ? '' : 's'}` : ''}.`
	];
	if (released.busy)
		parts.push(
			`${released.busy} run${released.busy === 1 ? '' : 's'} from this checkout still going keep${released.busy === 1 ? 's' : ''} what ${released.busy === 1 ? 'it uses' : 'they use'} until ${released.busy === 1 ? 'it ends' : 'they end'}.`
		);
	if (released.stopping)
		parts.push('Nothing else was using the background helper, so it is stopping.');
	else if (released.others.length) parts.push(`Still in use by ${released.others.join(', ')}.`);
	return parts.join(' ');
}

/** Sessions live in the daemon; this asks it, starting one with this code if none is running. */
export async function sessionCall<T>(
	action: 'open' | 'act' | 'look' | 'close',
	body: SessionMessage
): Promise<T> {
	if (process.env.FACETSHOT_NO_DAEMON) {
		throw new FacetshotError(
			'Sessions are kept by the background helper, which FACETSHOT_NO_DAEMON turns off.',
			undefined,
			EXIT.usage
		);
	}
	if (action === 'open') {
		// A helper running other code (another checkout's facetshot, say) may not know sessions: it is replaced when
		// it is free, as for runs; while it is busy, there's nowhere to keep a session.
		if (!(await ensureDaemon(() => {}))) {
			throw new FacetshotError(
				'The background helper is still busy running other facetshot code, which can’t keep this session.',
				'Try again once it’s done (facetshot daemon status shows what it’s doing).',
				EXIT.environment
			);
		}
	} else if (!(await status())) throw noSession(body.id);
	// Opening may build the app and start its servers first.
	const { status: code, text } = await call('POST', `/session/${action}`, body, 20 * 60_000);
	if (code === 404) throw noSession(body.id);
	const answer = JSON.parse(text) as T & { message?: string; exitCode?: number };
	if (code !== 200)
		throw new FacetshotError(answer.message ?? text, undefined, answer.exitCode ?? EXIT.internal);
	return answer;
}

function noSession(id: string | undefined): FacetshotError {
	return new FacetshotError(
		`There's no open session "${id}": the background helper isn't running.`,
		'Open one with facetshot open <target>.',
		EXIT.usage
	);
}

export async function listSessions(): Promise<SessionInfo[]> {
	if (!(await status())) return [];
	return JSON.parse((await call('GET', '/sessions')).text) as SessionInfo[];
}

/** A session's log lines, and with `follow` each new one as it happens, until the session closes or Ctrl-C. */
export function sessionLogs(
	id: string,
	options: { follow?: boolean; onEntry: (entry: LogEntry) => void }
): Promise<void> {
	return new Promise((done, fail) => {
		const req = httpRequest(
			{
				socketPath: SOCKET(),
				method: 'GET',
				path: `/session/logs?id=${encodeURIComponent(id)}&follow=${options.follow ? 1 : 0}`
			},
			(response) => {
				let buffer = '';
				response.setEncoding('utf8');
				response.on('data', (chunk: string) => {
					buffer += chunk;
					let newline: number;
					while ((newline = buffer.indexOf('\n')) >= 0) {
						const line = buffer.slice(0, newline);
						buffer = buffer.slice(newline + 1);
						if (line.trim()) options.onEntry(JSON.parse(line) as LogEntry);
					}
				});
				response.on('end', () => {
					if (response.statusCode !== 200) {
						const answer = JSON.parse(buffer || '{}') as { message?: string };
						fail(new FacetshotError(answer.message ?? 'No such session.', undefined, EXIT.usage));
					} else done();
				});
			}
		);
		req.on('error', (error) =>
			fail((error as NodeJS.ErrnoException).code === 'ENOENT' ? noSession(id) : error)
		);
		const stop = () => {
			req.destroy();
			done();
		};
		process.once('SIGINT', stop);
		req.on('close', () => process.off('SIGINT', stop));
		req.end();
	});
}
