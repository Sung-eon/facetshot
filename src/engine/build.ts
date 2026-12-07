/**
 * Builds that run only when something they read has changed. The hash of the inputs is kept next to the output, so
 * the next run (or another agent in the same checkout) skips straight to the screenshots.
 */
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BuildStep, Timing } from '../types.ts';
import { homeFolder } from '../config.ts';
import { inputsHash } from './cache.ts';
import { withLock } from './lock.ts';
import { exec, runToEnd } from './procs.ts';
import { fill } from '../plan.ts';

export interface BuildContext {
	root: string;
	stateDir: string;
	values: Record<string, string>;
	/** A machine-wide lock for heavy builds, or undefined to build without one. */
	heavyLock?: string;
	log(message: string): void;
	signal?: AbortSignal;
	/** Where the time each build took is written down, for the run's summary. */
	timings?: Timing[];
}

export interface Built {
	hash: string;
	/** True when nothing had changed and the build was skipped. */
	cached: boolean;
	output?: string;
	ms: number;
	/** Of `ms`, the time spent waiting for another checkout's heavy build to finish. */
	waitedMs?: number;
	/** The build's incremental state was cloned from another checkout's build first (`seed`). */
	seeded?: boolean;
}

/** The command and environment a build step runs with, filled in: what differs between two settings of a checkout. */
function stepSettings(step: BuildStep, ctx: Pick<BuildContext, 'values'>): string[] {
	const env = Object.entries(step.env ?? {})
		.map(([key, value]) => `${key}=${fill(value, ctx.values)}`)
		.sort();
	return [fill(step.cmd, ctx.values), ...env];
}

/** What decides whether a build step must run again: its inputs' contents, its command and its environment. */
export function stepHash(step: BuildStep, ctx: Pick<BuildContext, 'root' | 'values'>): string {
	return inputsHash(ctx.root, step.inputs, stepSettings(step, ctx));
}

export async function ensureBuilt(
	name: string,
	step: BuildStep,
	ctx: BuildContext
): Promise<Built> {
	const started = Date.now();
	const hash = stepHash(step, ctx);
	const stamp = join(ctx.stateDir, 'builds', `${name}.hash`);
	const output = step.output ? resolve(ctx.root, fill(step.output, ctx.values)) : undefined;
	const fresh =
		existsSync(stamp) && readFileSync(stamp, 'utf8') === hash && (!output || existsSync(output));
	if (fresh) {
		const built = { hash, cached: true, output, ms: Date.now() - started };
		ctx.timings?.push({ what: `build ${name}`, ms: built.ms, cached: true });
		return built;
	}

	const settingsFile = join(ctx.stateDir, 'builds', `${name}.settings`);
	const settings = createHash('sha1').update(stepSettings(step, ctx).join('\n')).digest('hex');
	const seed = step.seed ? resolve(ctx.root, fill(step.seed, ctx.values)) : undefined;
	let workStarted = started;
	let seeded = false;
	const work = async () => {
		workStarted = Date.now();
		if (seed) seeded = await plantSeed(seed, settings, ctx.log);
		const before = existsSync(settingsFile) ? readFileSync(settingsFile, 'utf8') : undefined;
		if (output && existsSync(output) && before && before !== settings) {
			// Two settings of one checkout (another API address, another database) building into one folder take turns
			// overwriting it, and a server still serving the other's build starts serving this one.
			ctx.log(
				`Building ${name} over ${output}, which was built with another command or environment. If two settings of this checkout run at once, give each its own output folder (put what differs in build.output).`
			);
		}
		ctx.log(`Building ${name} (its inputs changed)…`);
		await runToEnd(step, {
			root: ctx.root,
			values: ctx.values,
			logFile: join(ctx.stateDir, 'logs', `build-${name}.log`),
			what: `The ${name} build`,
			signal: ctx.signal
		});
		mkdirSync(join(ctx.stateDir, 'builds'), { recursive: true });
		writeFileSync(stamp, hash);
		writeFileSync(settingsFile, settings);
		if (seed) await keepSeed(seed, settings, ctx.log);
	};
	if (step.heavy && ctx.heavyLock) {
		await withLock(ctx.heavyLock, `facetshot build ${name} in ${ctx.root}`, work, {
			onWait: ctx.log,
			signal: ctx.signal,
			poll: 5000
		});
	} else {
		await work();
	}
	const built: Built = {
		hash,
		cached: false,
		output,
		ms: Date.now() - started,
		waitedMs: workStarted - started,
		seeded
	};
	ctx.timings?.push({
		what: `build ${name}`,
		ms: built.ms,
		waitedMs: built.waitedMs || undefined,
		seeded: seeded || undefined
	});
	return built;
}

/** Seeds kept per build command, newest first; older ones are removed past this many. */
const KEEP_SEEDS = 2;
/** A seed newer than this isn't replaced after a build: cloning a large folder isn't free. */
const SEED_REFRESH_MS = 60 * 60_000;

function seedsFolder(settings: string): string {
	return join(homeFolder(), 'cache', 'seeds', settings.slice(0, 16));
}

/** The complete seeds of a build command, newest first. */
function seeds(settings: string): { path: string; at: number }[] {
	const folder = seedsFolder(settings);
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((name) => /^\d+-\d+$/.test(name))
		.map((name) => ({ path: join(folder, name), at: Number(name.split('-')[0]) }))
		.sort((a, b) => b.at - a.at);
}

/** A copy of a folder that shares its blocks with the original where the file system can (APFS on macOS). */
async function cloneFolder(from: string, to: string): Promise<void> {
	mkdirSync(dirname(to), { recursive: true });
	await exec('cp', ['-c', '-R', from, to], { maxBuffer: 16 * 2 ** 20 });
}

/**
 * Before a build whose incremental state (`seed`, e.g. Xcode's derived data) this checkout doesn't have yet: a clone
 * of the newest kept by another checkout's build of the same command, so the build here starts warm, not cold.
 * macOS only (a clone shares the original's blocks); elsewhere, and on any failure, the build just starts cold.
 */
export async function plantSeed(
	seed: string,
	settings: string,
	log: (message: string) => void
): Promise<boolean> {
	if (process.platform !== 'darwin') return false;
	if (existsSync(seed) && readdirSync(seed).length) return false;
	const newest = seeds(settings)[0];
	if (!newest) return false;
	rmSync(seed, { recursive: true, force: true });
	try {
		const started = Date.now();
		await cloneFolder(newest.path, seed);
		log(
			`Started ${seed} from another checkout's build (${Math.round((Date.now() - newest.at) / 60_000)} min old) in ${((Date.now() - started) / 1000).toFixed(1)} s, so this build is incremental.`
		);
		return true;
	} catch (error) {
		rmSync(seed, { recursive: true, force: true });
		log(
			`Couldn't start ${seed} from another checkout's build (${(error as Error).message.split('\n')[0]}); building from scratch.`
		);
		return false;
	}
}

/** After a build: keeps a clone of its incremental state for other checkouts, unless a recent one is kept already. */
export async function keepSeed(
	seed: string,
	settings: string,
	log: (message: string) => void
): Promise<void> {
	if (process.platform !== 'darwin' || !existsSync(seed) || !statSync(seed).isDirectory()) return;
	const kept = seeds(settings);
	if (kept[0] && Date.now() - kept[0].at < SEED_REFRESH_MS) return;
	const name = `${Date.now()}-${process.pid}`;
	const partial = join(seedsFolder(settings), `.partial-${name}`);
	try {
		await cloneFolder(seed, partial);
		// Moved in whole: another checkout never clones half a seed.
		renameSync(partial, join(seedsFolder(settings), name));
	} catch (error) {
		rmSync(partial, { recursive: true, force: true });
		log(`Couldn't keep ${seed} for other checkouts: ${(error as Error).message.split('\n')[0]}`);
		return;
	}
	for (const old of seeds(settings).slice(KEEP_SEEDS))
		rmSync(old.path, { recursive: true, force: true });
}
