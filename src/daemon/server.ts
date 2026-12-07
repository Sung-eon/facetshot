/**
 * The daemon: one process per machine that keeps browsers, servers, simulators and test data warm between runs, and
 * puts every run — from any terminal, agent or MCP client — through the same caps, so ten agents taking screenshots at
 * once still open one browser and at most two simulators.
 *
 * It listens on a Unix socket in ~/.facetshot, speaks HTTP over it (one JSON request in, a stream of JSON lines
 * out), and exits by itself after a quiet spell.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { homeFolder, loadConfig } from '../config.ts';
import { Browsers } from '../engine/browsers.ts';
import { Runtime } from '../engine/runtime.ts';
import { Pool } from '../engine/scheduler.ts';
import { explain, FacetshotError } from '../errors.ts';
import { run, type RunRequest } from '../run.ts';
import { codeStamp } from './stamp.ts';
import {
	MAX_SESSIONS,
	Session,
	SESSION_IDLE_MS,
	type LookOptions,
	type OpenRequest
} from '../session.ts';
import type { Step } from '../flows.ts';

export const SOCKET = () => join(homeFolder(), 'daemon.sock');
const PID_FILE = () => join(homeFolder(), 'daemon.pid');
export const IDLE_MS = Number(process.env.FACETSHOT_IDLE_MINUTES ?? 15) * 60_000;
/** The daemon's own memory ceiling; browsers are separate processes and are recycled on their own (below). */
const MAX_RSS = 1.5 * 2 ** 30;
/** Runs after which the browsers are closed and started fresh, so a long-lived browser can't keep growing. */
const RUNS_PER_BROWSER = 25;
/** However closing goes, the daemon is gone this long after it starts to stop; what it started dies with it. */
const SHUTDOWN_DEADLINE_MS = 60_000;
/** A request body is a small JSON run request; anything bigger is a mistake, not something to hold in memory. */
const MAX_BODY = 1 * 2 ** 20;

/** A session request: open one (with the client's config, like a run), or work one by its id. */
export interface SessionMessage {
	open?: OpenRequest;
	configFile?: string;
	cwd?: string;
	env?: Record<string, string | undefined>;
	id?: string;
	steps?: Step[];
	options?: LookOptions;
	/** On close: save the steps that worked as a flow file here. */
	save?: string;
}

export interface RunMessage {
	request: RunRequest;
	configFile?: string;
	cwd: string;
	/** The client's environment: the config is read in it (which database, which ports). */
	env?: Record<string, string | undefined>;
}

/** Which checkout asks to stop the helper or let go of what it holds; `force` stops it even while others work. */
export interface ReleaseMessage {
	root?: string;
	force?: boolean;
}

/** What a release let go of, and what other checkouts still hold. */
export interface Released {
	sessions: number;
	projects: number;
	/** Runs from this checkout still going: what they hold is let go when they end. */
	busy: number;
	/** Other checkouts with a run or a session going. */
	others: string[];
	/** True when nothing was left and the helper is stopping. */
	stopping: boolean;
}

/**
 * The checkouts, other than `root`, that have a run or a session going: what stopping the helper would cut off.
 * Projects only kept warm (servers, browsers, test data with nothing running) don't count; they start again.
 */
export function heldByOthers(
	projects: { root: string; running: number }[],
	sessions: { root: string }[],
	root: string | undefined
): string[] {
	const roots = [
		...projects.filter((each) => each.running > 0).map((each) => each.root),
		...sessions.map((each) => each.root)
	];
	return [...new Set(roots.filter((each) => each !== root))].sort();
}

/** A line of the stream a run answers with. */
export type Event =
	| { type: 'log'; message: string }
	| { type: 'cell'; result: unknown; done: number; total: number }
	| { type: 'done'; manifest: unknown }
	| { type: 'error'; message: string; exitCode: number };

/**
 * A checkout with one set of settings. Two agents in one checkout with different settings (another database, other
 * ports) get a project each, so neither stops, restarts or borrows the other's servers.
 */
interface Project {
	/** `root` and `stamp` together: the key in the helper's map of projects. */
	key: string;
	root: string;
	runtime: Runtime;
	/** The config's modification time: a changed config gets a fresh runtime. */
	/** The config's file and environment (`LoadedConfig.stamp`): either changing means a fresh runtime. */
	stamp: string;
	running: number;
	runs: number;
	lastUsed: number;
}

/** Whether something answers on the socket: a daemon that is alive, as opposed to a file a dead one left. */
export function answers(socket: string): Promise<boolean> {
	return new Promise((done) => {
		const probe = connect(socket);
		const end = (alive: boolean) => {
			probe.destroy();
			done(alive);
		};
		probe.setTimeout(2000, () => end(false));
		probe.once('connect', () => end(true));
		probe.once('error', () => end(false));
	});
}

export async function serve(): Promise<void> {
	const folder = homeFolder();
	// Whoever can reach the socket can run commands as this user and gets every client's environment: the user only.
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	chmodSync(folder, 0o700);
	const socket = SOCKET();
	// Never take the socket from a daemon that is alive: it would go on running, unreachable, holding servers and
	// test data. Only a socket nothing answers on (left by a daemon that died) is removed.
	if (existsSync(socket)) {
		if (await answers(socket)) {
			process.stderr.write(
				`facetshot daemon: another one already answers on ${socket}; leaving it be.\n`
			);
			process.exit(0);
		}
		rmSync(socket, { force: true });
	}

	const stamp = codeStamp();
	const projects = new Map<string, Project>();
	/** Every runtime that may hold something open, including one replaced while a run still used it. */
	const runtimes = new Set<Runtime>();
	// Machine-wide: every run, of every project, shares these.
	const pools = { web: new Pool(4), simulators: new Pool(2) };
	// One browser per engine for every project: each screenshot and session gets its own context in it.
	const browsers = new Browsers();
	let runsSinceBrowsers = 0;
	let browsersFailed = false;
	let active = 0;
	let lastUsed = Date.now();
	const sessions = new Map<string, { session: Session; project: Project }>();
	let stopping = false;
	/** The socket file this process made, so it only ever removes its own and never a newer daemon's. */
	let mine: number | undefined;

	const retire = async (each: Project) => {
		runtimes.delete(each.runtime);
		await each.runtime.close();
	};

	const project = async (root: string, stamp: string): Promise<Project> => {
		const key = `${root}\n${stamp}`;
		const known = projects.get(key);
		if (known) return known;
		// Other settings for this checkout that nothing uses now (an edited config, an agent that's done) close first,
		// so their servers give their ports back. One in use is kept: two settings can work side by side if their
		// ports differ (a server started with other settings is never borrowed; see ensureService).
		for (const [other, each] of projects)
			if (each.root === root && each.running === 0) {
				projects.delete(other);
				await retire(each);
			}
		const fresh: Project = {
			key,
			root,
			runtime: new Runtime(browsers),
			stamp,
			running: 0,
			runs: 0,
			lastUsed: Date.now()
		};
		runtimes.add(fresh.runtime);
		projects.set(key, fresh);
		return fresh;
	};

	const releaseSocket = () => {
		try {
			if (mine !== undefined && statSync(socket).ino === mine) rmSync(socket, { force: true });
		} catch {
			// Gone already.
		}
		try {
			if (readFileSync(PID_FILE(), 'utf8').trim() === String(process.pid)) rmSync(PID_FILE());
		} catch {
			// Not ours, or gone.
		}
	};

	const shutdown = async (reason: string) => {
		if (stopping) return;
		stopping = true;
		process.stderr.write(`facetshot daemon stopping: ${reason}\n`);
		// Whatever hangs below, the process ends; the servers and apps it started are killed as it exits.
		setTimeout(() => {
			process.stderr.write('facetshot daemon: closing took too long; killing what is left.\n');
			releaseSocket();
			process.exit(1);
		}, SHUTDOWN_DEADLINE_MS);
		// The socket stays until everything is closed: a client that finds this daemon stopping waits for it to go
		// before it starts the next, so the next never borrows a server this one is about to stop.
		await Promise.all([...sessions.values()].map(({ session }) => session.close().catch(() => {})));
		sessions.clear();
		await Promise.all([...runtimes].map((runtime) => runtime.close()));
		await browsers.close();
		// No `server.close()`: closing a Unix-socket server unlinks the socket by its path, which may be a newer
		// daemon's by now. The socket file goes only through releaseSocket, which checks it is this one's.
		releaseSocket();
		process.exit(0);
	};

	/** Stops once no run is in flight: running work finishes first. */
	let pendingStop: string | undefined;
	const stopWhenIdle = (reason: string) => {
		if (active === 0) void shutdown(reason);
		else pendingStop = reason;
	};

	/**
	 * Closes the shared browsers while nothing uses them: after RUNS_PER_BROWSER runs, or once no project is left. A
	 * session's page lives in them, so they wait for sessions too.
	 */
	const recycleBrowsers = async () => {
		if (active > 0 || sessions.size > 0) return;
		if (runsSinceBrowsers < RUNS_PER_BROWSER && projects.size > 0) return;
		if (!browsers.describe().length) return;
		runsSinceBrowsers = 0;
		if (!(await browsers.close())) browsersFailed = true;
	};

	const handleRun = async (body: RunMessage, response: ServerResponse) => {
		response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
		const send = (event: Event) => response.write(`${JSON.stringify(event)}\n`);
		const controller = new AbortController();
		response.once('close', () => {
			if (!response.writableFinished) controller.abort(new Error('The client went away.'));
		});
		active += 1;
		let entry: Project | undefined;
		try {
			const loaded = await loadConfig({ file: body.configFile, cwd: body.cwd, env: body.env });
			entry = await project(loaded.root, loaded.stamp);
			entry.running += 1;
			const limits = loaded.config.limits ?? {};
			const manifest = await run(body.request, {
				config: loaded.config,
				runtime: entry.runtime,
				// A project's own limits narrow the machine's caps; they never add to them.
				pools: {
					web: limits.webPages ? pools.web.narrow(limits.webPages) : pools.web,
					simulators: limits.simulators
						? pools.simulators.narrow(limits.simulators)
						: pools.simulators
				},
				log: (message) => {
					// Also into the daemon's own log: messages from closing (test data, servers) outlive the client.
					process.stderr.write(`${new Date().toISOString()} ${message}\n`);
					send({ type: 'log', message });
				},
				onCell: (result, done, total) => send({ type: 'cell', result, done, total }),
				signal: controller.signal
			});
			send({ type: 'done', manifest });
		} catch (error) {
			send({
				type: 'error',
				message: explain(error),
				exitCode: error instanceof FacetshotError ? error.exitCode : 4
			});
		} finally {
			response.end();
			if (entry) {
				entry.running -= 1;
				entry.runs += 1;
				entry.lastUsed = Date.now();
				if (entry.running === 0 && projects.get(entry.key) !== entry) await retire(entry);
			}
			runsSinceBrowsers += 1;
			active -= 1;
			lastUsed = Date.now();
			await recycleBrowsers();
			if (browsersFailed) pendingStop ??= "a browser wouldn't close";
			if (pendingStop) stopWhenIdle(pendingStop);
		}
	};

	const endSession = async (id: string) => {
		const held = sessions.get(id);
		if (!held) return;
		sessions.delete(id);
		await held.session.close().catch(() => {});
		held.project.running -= 1;
		held.project.lastUsed = Date.now();
		if (held.project.running === 0 && projects.get(held.project.key) !== held.project)
			await retire(held.project);
	};

	/**
	 * Lets go of what one checkout holds: its sessions close, and its projects' servers, test data and simulators with
	 * them. A run from it still going keeps its project until it ends. With nothing left anywhere, the helper stops.
	 */
	const release = async (root: string | undefined): Promise<Released> => {
		let closed = 0;
		for (const [id, { project: owner }] of sessions)
			if (owner.root === root) {
				await endSession(id);
				closed += 1;
			}
		let retired = 0;
		let busy = 0;
		for (const [key, each] of projects) {
			if (each.root !== root) continue;
			if (each.running > 0) busy += each.running;
			else {
				projects.delete(key);
				await retire(each);
				retired += 1;
			}
		}
		const others = heldByOthers(
			[...projects.values()],
			[...sessions.values()].map((each) => each.project),
			root
		);
		const stopping = projects.size === 0 && sessions.size === 0 && active === 0;
		return { sessions: closed, projects: retired, busy, others, stopping };
	};

	const held = (id: string | undefined) => {
		const found = id ? sessions.get(id) : undefined;
		if (!found) {
			throw new FacetshotError(
				`There's no open session "${id}".`,
				`Sessions close after ${SESSION_IDLE_MS / 60_000} idle minutes. Open another with facetshot open <target>; facetshot list sessions shows the open ones.`,
				2
			);
		}
		return found.session;
	};

	/** Opens, works and closes sessions; answers with JSON. */
	const handleSession = async (action: string, body: SessionMessage) => {
		switch (action) {
			case 'open': {
				if (!body.open) throw new FacetshotError('Nothing to open.', undefined, 2);
				if (sessions.size >= MAX_SESSIONS) {
					throw new FacetshotError(
						`${sessions.size} sessions are open, the most this machine keeps at once.`,
						`Close one first (facetshot close <id>): ${[...sessions.keys()].join(', ')}.`,
						3
					);
				}
				const loaded = await loadConfig({
					file: body.configFile,
					cwd: body.cwd ?? process.cwd(),
					env: body.env
				});
				const entry = await project(loaded.root, loaded.stamp);
				entry.running += 1;
				const limits = loaded.config.limits ?? {};
				try {
					const { session, view } = await Session.open(
						body.open,
						loaded.config,
						entry.runtime,
						{
							web: limits.webPages ? pools.web.narrow(limits.webPages) : pools.web,
							simulators: pools.simulators
						},
						(message) => process.stderr.write(`${new Date().toISOString()} ${message}\n`)
					);
					sessions.set(session.id, { session, project: entry });
					return view;
				} catch (error) {
					entry.running -= 1;
					throw error;
				}
			}
			case 'act':
				return held(body.id).act(body.steps ?? [], body.options);
			case 'look':
				return held(body.id).look(body.options);
			case 'close': {
				const session = held(body.id);
				const saved = body.save ? session.saveFlow(body.save) : undefined;
				await endSession(session.id);
				return { closed: session.id, saved };
			}
			default:
				throw new FacetshotError(`Unknown session action "${action}".`, undefined, 2);
		}
	};

	/** A session's log as it happens: what's there after `cursor`, then each new line, until the client goes. */
	const followLogs = (url: URL, response: ServerResponse) => {
		const session = held(url.searchParams.get('id') ?? undefined);
		response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
		const send = (entry: unknown) => response.write(`${JSON.stringify(entry)}\n`);
		session.pollServers();
		const earlier = [
			...session.logsSince(Number(url.searchParams.get('cursor') ?? 0)),
			...session.servers.since(0)
		].sort((a, b) => a.at - b.at);
		for (const entry of earlier) send(entry);
		if (url.searchParams.get('follow') !== '1') return void response.end();
		const stops = [session.log.subscribe(send), session.servers.subscribe(send)];
		const poll = setInterval(() => {
			if (!sessions.has(session.id)) return void response.end();
			session.pollServers();
		}, 1000);
		response.once('close', () => {
			clearInterval(poll);
			for (const stop of stops) stop();
		});
	};

	const read = (request: IncomingMessage) =>
		new Promise<string>((done, fail) => {
			let text = '';
			request.setEncoding('utf8');
			request.on('data', (chunk: string) => {
				text += chunk;
				if (text.length > MAX_BODY) request.destroy(new Error('The request is too large.'));
			});
			request.once('end', () => done(text));
			request.once('error', fail);
		});

	const server = createServer(async (request, response) => {
		lastUsed = Date.now();
		try {
			if (request.method === 'GET' && request.url === '/status') {
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end(
					JSON.stringify({
						pid: process.pid,
						stamp,
						active,
						sessions: sessions.size,
						stopping,
						browsers: browsers.describe(),
						idleMinutes: Math.round((Date.now() - lastUsed) / 60_000),
						projects: [...projects.values()].map((each) => ({
							root: each.root,
							settings: each.stamp,
							running: each.running,
							sessions: [...sessions.values()].filter((held) => held.project === each).length,
							open: each.runtime.describe()
						}))
					})
				);
			} else if (request.method === 'POST' && request.url === '/run' && !stopping) {
				await handleRun(JSON.parse(await read(request)) as RunMessage, response);
			} else if (request.method === 'POST' && request.url?.startsWith('/session/') && !stopping) {
				active += 1;
				try {
					const answer = await handleSession(
						request.url.slice('/session/'.length),
						JSON.parse(await read(request)) as SessionMessage
					);
					response.writeHead(200, { 'Content-Type': 'application/json' });
					response.end(JSON.stringify(answer));
				} catch (error) {
					response.writeHead(400, { 'Content-Type': 'application/json' });
					response.end(
						JSON.stringify({
							message: explain(error),
							exitCode: error instanceof FacetshotError ? error.exitCode : 4
						})
					);
				} finally {
					active -= 1;
					lastUsed = Date.now();
				}
			} else if (request.method === 'GET' && request.url === '/sessions') {
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end(JSON.stringify([...sessions.values()].map(({ session }) => session.info())));
			} else if (request.method === 'GET' && request.url?.startsWith('/session/logs')) {
				try {
					followLogs(new URL(request.url, 'http://daemon'), response);
				} catch (error) {
					response.writeHead(400, { 'Content-Type': 'application/json' });
					response.end(JSON.stringify({ message: explain(error), exitCode: 2 }));
				}
			} else if (request.method === 'POST' && request.url === '/stop') {
				const body = JSON.parse((await read(request)) || '{}') as ReleaseMessage;
				const others = heldByOthers(
					[...projects.values()],
					[...sessions.values()].map((held) => held.project),
					body.root
				);
				if (others.length && !body.force) {
					response.writeHead(409, { 'Content-Type': 'application/json' });
					response.end(JSON.stringify({ others }));
					return;
				}
				response.writeHead(200);
				response.end('stopping');
				stopWhenIdle('asked to stop');
			} else if (request.method === 'POST' && request.url === '/release') {
				const body = JSON.parse((await read(request)) || '{}') as ReleaseMessage;
				const answer = await release(body.root);
				response.writeHead(200, { 'Content-Type': 'application/json' });
				response.end(JSON.stringify(answer));
				if (answer.stopping) stopWhenIdle('the last checkout let go');
			} else {
				response.writeHead(stopping ? 503 : 404);
				response.end();
			}
		} catch (error) {
			if (!response.headersSent) response.writeHead(500);
			response.end(explain(error));
		}
	});

	server.once('error', (error: NodeJS.ErrnoException) => {
		// Another daemon took the socket between the check above and now: it is the one; this one goes quietly.
		process.stderr.write(`facetshot daemon: can't listen on ${socket} (${error.code}); exiting.\n`);
		process.exit(error.code === 'EADDRINUSE' ? 0 : 1);
	});
	server.listen(socket, () => {
		chmodSync(socket, 0o600);
		mine = statSync(socket).ino;
		writeFileSync(PID_FILE(), String(process.pid));
		process.stderr.write(`facetshot daemon ${process.pid} listening on ${socket}\n`);
	});
	setInterval(() => {
		if (stopping) return;
		// A session nobody has touched for its idle time closes, so a forgotten one can't hold a page for ever.
		for (const [id, { session }] of sessions)
			if (Date.now() - session.lastUsed > SESSION_IDLE_MS) void endSession(id);
		if (active === 0 && sessions.size === 0 && Date.now() - lastUsed > IDLE_MS)
			void shutdown(`idle for ${IDLE_MS / 60_000} minutes`);
		// A daemon that has grown too big (a leak somewhere, ours or a dependency's) starts over once it is free; the next
		// run starts a fresh one. Servers and test data go with it, so nothing is left holding memory.
		else if (active === 0 && sessions.size === 0 && process.memoryUsage().rss > MAX_RSS)
			void shutdown(`using ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`);
		// A project nobody has used for the idle time lets go of its servers and browsers, even while another keeps
		// the daemon busy.
		else
			for (const [key, each] of projects)
				if (each.running === 0 && Date.now() - each.lastUsed > IDLE_MS) {
					projects.delete(key);
					void retire(each);
				}
		// With no project left (or after enough runs), the browsers go too.
		void recycleBrowsers();
	}, 30_000).unref();
	// Anything unexpected still closes what this process started before it goes.
	process.on('uncaughtException', (error) => {
		process.stderr.write(`uncaught: ${error.stack ?? error}\n`);
		void shutdown('an unexpected error');
	});
	process.on('unhandledRejection', (error) => {
		process.stderr.write(`unhandled: ${error instanceof Error ? error.stack : error}\n`);
	});
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
		process.on(signal, () => void shutdown(signal));
}
