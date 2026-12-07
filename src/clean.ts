/**
 * `facetshot clean`: puts this checkout back as it was. What the background helper holds for it (servers, sessions,
 * test data, simulators) is let go, leftover test data removed, and its runs, logs and saved sign-ins deleted;
 * baselines stay unless `--all`. Other checkouts and agents sharing the helper are left alone.
 *
 * `--machine` also stops the helper and deletes the shared caches and facetshot's own simulators, which every checkout
 * uses; it refuses while another checkout has a run or a session going, unless `--force`.
 */
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homeFolder, loadConfig } from './config.ts';
import { EnvironmentError, EXIT, explain } from './errors.ts';
import { newContext, startServices, stateDir } from './run.ts';
import { Runtime } from './engine/runtime.ts';
import { Pool } from './engine/scheduler.ts';
import { removeAllFixtures } from './fixtures.ts';

export async function clean(options: {
	configFile?: string;
	all?: boolean;
	machine?: boolean;
	force?: boolean;
}): Promise<number> {
	const say = (line: string) => process.stdout.write(`${line}\n`);
	const { othersText, releaseCheckout, releasedText, stopDaemon } =
		await import('./daemon/client.ts');
	const { config, root } = await loadConfig({ file: options.configFile });
	if (options.machine) {
		const { stopped, others } = await stopDaemon(root, options.force);
		if (!stopped)
			throw new EnvironmentError(
				`${othersText(others)} Nothing was cleaned.`,
				'facetshot clean (without --machine) cleans this checkout alone; --machine --force stops their work too.'
			);
	} else {
		const released = await releaseCheckout(root);
		if (released?.busy)
			throw new EnvironmentError(
				`A run from this checkout is still going, so nothing was cleaned.`,
				'Wait for it to end (facetshot daemon status shows it), then clean.'
			);
		if (released) say(releasedText(released));
	}
	const state = stateDir(config);

	// Test data a crashed run left: removing it may need the project's services (an API), so start them for this.
	if (config.fixtures?.remove && existsSync(join(state, 'fixtures.ledger.json'))) {
		const runtime = new Runtime();
		const ctx = newContext(config, {
			runId: 'clean',
			runDir: state,
			checks: [],
			images: false,
			runtime,
			pools: { web: new Pool(1), simulators: new Pool(1) },
			log: say,
			signal: new AbortController().signal,
			atEnd: () => {}
		});
		try {
			await startServices(ctx);
			const removed = await removeAllFixtures(ctx);
			say(`Removed ${removed} item(s) of test data.`);
		} catch (error) {
			say(`Couldn't remove test data: ${explain(error)}`);
		} finally {
			await runtime.close();
		}
	}

	for (const folder of [
		'runs',
		'logs',
		'builds',
		'latest',
		'swift-derived',
		'last-request.json',
		// Saved sign-ins: personas sign in again on the next run.
		'auth',
		'sessions',
		// Steps given inline (--do, MCP steps) are kept as flow files here; they may hold typed text.
		'flows',
		...(options.all ? ['baselines'] : [])
	]) {
		rmSync(join(state, folder), { recursive: true, force: true });
	}
	say(
		`Removed runs, logs and saved sign-ins in ${state}${options.all ? ' (baselines too)' : ' (baselines kept; --all removes them)'}.`
	);
	if (!options.machine) return EXIT.ok;
	rmSync(join(homeFolder(), 'cache'), { recursive: true, force: true });
	say(`Removed the shared build cache in ${join(homeFolder(), 'cache')}.`);
	await deleteSimulators(await ownSimulatorList(), say);
	return EXIT.ok;
}

/** facetshot's own iOS simulators (named facetshot-…); none without a Mac or Xcode. */
export async function ownSimulatorList(): Promise<{ name: string; udid: string; state: string }[]> {
	if (process.platform !== 'darwin') return [];
	try {
		const { ownSimulators } = await import('./drivers/simctl.ts');
		return await ownSimulators();
	} catch {
		return [];
	}
}

export async function deleteSimulators(
	devices: { name: string; udid: string; state: string }[],
	say: (line: string) => void
): Promise<void> {
	if (!devices.length) return;
	const { simctl } = await import('./drivers/simctl.ts');
	for (const device of devices) {
		if (device.state === 'Booted') await simctl('shutdown', device.udid).catch(() => {});
		await simctl('delete', device.udid).then(
			() => say(`Deleted simulator ${device.name}.`),
			(error) => say(`Couldn't delete simulator ${device.name}: ${explain(error)}`)
		);
	}
}
