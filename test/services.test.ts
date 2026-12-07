import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	changedAfter,
	checkBuilt,
	ensureService,
	freePort,
	type Running
} from '../src/engine/procs.ts';
import { checkoutName } from '../src/ports.ts';

const root = mkdtempSync(join(tmpdir(), 'facetshot-services-'));
const started: Running[] = [];
afterAll(async () => {
	for (const each of started) await each.stop();
	rmSync(root, { recursive: true, force: true });
});

const server = (port: number, label: string) => ({
	cmd: `bun -e "Bun.serve({ port: ${port}, fetch: () => new Response(process.env.LABEL) })"`,
	port,
	env: { LABEL: label }
});
const ctx = { root, stateDir: join(root, '.facetshot'), values: {}, log: () => {} };

test('a server started with other settings is never borrowed', async () => {
	const port = await freePort();
	const first = await ensureService('api', server(port, 'one'), ctx);
	started.push(first);
	expect(first.owned).toBe(true);
	// The same settings again: the running server is the service.
	const again = await ensureService('api', server(port, 'one'), ctx);
	expect(again.url).toBe(first.url);
	// Another environment on the same port: an error naming the holder, not a borrowed server.
	await expect(ensureService('api', server(port, 'two'), ctx)).rejects.toThrow(/other settings/);
});

test('a service runs its before step first, only when facetshot starts it', async () => {
	const port = await freePort();
	const marker = join(root, 'prepared.txt');
	const service = {
		...server(port, 'before'),
		before: { cmd: `echo {port} >> ${JSON.stringify(marker)}` }
	};
	const first = await ensureService('db-api', service, ctx);
	started.push(first);
	expect(readFileSync(marker, 'utf8').trim()).toBe(String(port));
	// Already running with the same settings: borrowed, so nothing to prepare.
	await ensureService('db-api', service, ctx);
	expect(readFileSync(marker, 'utf8').trim().split('\n')).toHaveLength(1);
	const failing = { ...server(await freePort(), 'x'), before: { cmd: 'echo no database; exit 3' } };
	await expect(ensureService('broken', failing, ctx)).rejects.toThrow(
		/services.broken.before failed \(exit 3\)/
	);
});

test('a service whose build is older than its sources is refused up front, saying how to rebuild', async () => {
	const sources = join(root, 'api-src');
	mkdirSync(join(sources, 'Migrations'), { recursive: true });
	const output = join(root, 'api.dll');
	writeFileSync(output, 'built');
	const old = new Date(Date.now() - 3600_000);
	utimesSync(output, old, old);
	writeFileSync(join(sources, 'Migrations', 'AddWebName.cs'), '// new column');
	const builtFrom = { sources: ['api-src'], output: 'api.dll', rebuild: 'dotnet build' };
	expect(() => checkBuilt('api', builtFrom, root)).toThrow(
		/older than its sources.*AddWebName\.cs/
	);
	await expect(
		ensureService('api', { ...server(await freePort(), 'stale'), builtFrom }, ctx)
	).rejects.toThrow(/older than its sources/);
	// Built again: fine.
	writeFileSync(output, 'built again');
	expect(() => checkBuilt('api', builtFrom, root)).not.toThrow();
	expect(() => checkBuilt('api', { ...builtFrom, output: 'missing.dll' }, root)).toThrow(
		/isn't built/
	);
	expect(changedAfter([sources], Date.now() + 60_000)).toBeUndefined();
});

test('a checkout name for what each checkout keeps of its own', () => {
	expect(checkoutName('/work/App-Feature.2')).toBe('app_feature_2');
	expect(checkoutName('/work/앱')).toBe('checkout');
});
