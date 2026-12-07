/**
 * Scrolling a list inside the page on a phone-sized page, where the page itself doesn't scroll and a wheel at the
 * pointer's resting place moves nothing. Needs Playwright's Chromium (facetshot setup).
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chromium, type Browser, type Page } from 'playwright';
import { doStep, parseStep, scrollEdge } from '../src/flows.ts';

test('scroll steps written inline: pixels, an edge, an element by pixels or to an edge', () => {
	expect(parseStep('scroll:600')).toEqual({ scroll: 600 });
	expect(parseStep('scroll:end')).toEqual({ scroll: 'end' });
	expect(parseStep('scroll:.list=end')).toEqual({ scroll: '.list', by: 'end' });
	expect(parseStep('scroll:.list=-200')).toEqual({ scroll: '.list', by: -200 });
	expect(scrollEdge({ scroll: 'end' })).toBe('end');
	expect(scrollEdge({ scroll: '.list', by: 'start' })).toBe('start');
	expect(scrollEdge({ scroll: '.list' })).toBeUndefined();
	expect(scrollEdge({ scroll: 300 })).toBeUndefined();
});

let browser: Browser;
beforeAll(async () => {
	browser = await chromium.launch();
});
afterAll(async () => {
	await browser?.close();
});

const LIST = `<style>
	body { margin: 0; height: 100vh; display: flex; flex-direction: column; overflow: hidden }
	header { height: 56px; flex: none }
	main { flex: 1; overflow-y: auto }
	li { height: 48px }
</style>
<header>Memos</header>
<main><ul aria-label="Memos">${Array.from({ length: 160 }, (_, i) => `<li>Memo ${i + 1}</li>`).join('')}</ul></main>`;

async function phone(): Promise<Page> {
	const page = await browser.newPage({
		viewport: { width: 390, height: 844 },
		isMobile: true,
		hasTouch: true,
		deviceScaleFactor: 1
	});
	await page.setContent(LIST);
	return page;
}

const listTop = (page: Page) => page.evaluate(() => document.querySelector('main')!.scrollTop);
const host = { open: async () => {} };

test('a phone page: pixels and edges scroll the list in the middle of the screen', async () => {
	const page = await phone();
	await doStep(page, { scroll: 600 }, host);
	expect(await listTop(page)).toBe(600);
	await doStep(page, { scroll: 'end' }, host);
	expect(await page.getByText('Memo 160', { exact: true }).isVisible()).toBe(true);
	await doStep(page, { scroll: 'start' }, host);
	expect(await listTop(page)).toBe(0);
	await page.close();
});

test('a phone page: an element scrolls the box around it, by pixels or to an edge', async () => {
	const page = await phone();
	await doStep(page, { scroll: 'ul[aria-label="Memos"]', by: 'end' }, host);
	expect(await page.getByText('Memo 160', { exact: true }).isVisible()).toBe(true);
	await doStep(page, { scroll: 'ul[aria-label="Memos"]', by: -48 * 10 }, host);
	const top = await listTop(page);
	await doStep(page, { scroll: 'role=list[name="Memos"]', by: 'start' }, host);
	expect(await listTop(page)).toBe(0);
	expect(top).toBeGreaterThan(0);
	await doStep(page, { scroll: 'text=Memo 120' }, host);
	expect(await page.getByText('Memo 120', { exact: true }).isVisible()).toBe(true);
	await page.close();
});
