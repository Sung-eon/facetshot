/**
 * Contact sheets: every device and variant of one screen on one image, labelled, so a person or a model reads one
 * screenshot instead of twelve. Drawn as an HTML page in the browser facetshot already has, so there is no image library
 * to install.
 *
 * A sheet is made no larger than a model reads without shrinking it (`budget.ts`). Every screenshot on it is drawn at
 * the same scale in points (CSS pixels on the web), as large as that allows, so text is the same size on every device,
 * and each row says how large its text is drawn, so a reader knows when to look at one screenshot on its own.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import type { CellResult } from '../types.ts';
import { DEFAULT_IMAGE_SIZE, fitsSize, IMAGE_SIZES, type ImageSize } from './budget.ts';

export interface SheetOptions {
	/** The model image size the sheet is made for. Default `large`. */
	size?: ImageSize;
	/** Each device's size in points (CSS pixels on the web), so every screenshot is drawn at the same text size. */
	devices?: Record<string, { width: number; height: number } | undefined>;
	title?: string;
}

const GAP = 12;
const LABEL = 112;
/** The title and the variants' heading above the grid. */
const HEAD = 15 * 1.3 + GAP + 13 * 1.3 + 6;
/** A row's badges under its screenshots. */
const BADGES = 22;
/** A row whose cells all failed: the height of the reason. */
const FAILED_ROW = 90;
const SMALLEST = 60;

const escape = (text: string) =>
	text.replace(
		/[&<>"]/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] as string
	);

interface Row {
	device: string;
	cells: (CellResult | undefined)[];
	/** The device's size in points (CSS pixels on the web): what text sizes are measured in. */
	points: { width: number; height: number };
	/** Pixels per point in its screenshots. */
	density: number;
	/** The tallest screenshot, in points, up to twice the device's height (a full-page screenshot is shown smaller). */
	height?: number;
	badges: boolean;
}

/** What a sheet's layout depends on, one row per device and one column per variant. */
export interface SheetGrid {
	rows: Row[];
	columns: number;
}

export function sheetGrid(
	cells: CellResult[],
	devices: string[],
	variants: string[],
	sizes: Record<string, { width: number; height: number } | undefined> = {}
): SheetGrid {
	const rows = devices.map((device) => {
		const row = variants.map((variant) =>
			cells.find((each) => each.device === device && each.variant === variant)
		);
		const shown = row.filter(
			(cell): cell is CellResult & { width: number; height: number } =>
				cell?.status === 'ok' && !!cell.image && !!cell.width && !!cell.height
		);
		const widest = Math.max(1, ...shown.map((cell) => cell.width));
		const size = sizes[device];
		const density = size?.width ? Math.max(0.25, widest / size.width) : 1;
		const points = size?.width ? size : { width: widest / density, height: widest / density };
		const tallest = shown.length ? Math.max(...shown.map((cell) => cell.height / density)) : 0;
		return {
			device,
			cells: row,
			points,
			density,
			height: shown.length ? Math.min(tallest, points.height * 2) : undefined,
			badges: row.some((cell) => cell && badges(cell))
		};
	});
	return { rows, columns: variants.length };
}

/** A column's width at `scale` (sheet pixels per point): its widest device's. */
const column = (grid: SheetGrid, scale: number) =>
	Math.max(SMALLEST, ...grid.rows.map((row) => Math.ceil(row.points.width * scale)));

/** The sheet's size in pixels when screenshots are drawn at `scale` sheet pixels per point. */
export function sheetSize(grid: SheetGrid, scale: number): { width: number; height: number } {
	const width = LABEL + GAP * (grid.columns + 1) + grid.columns * column(grid, scale);
	const rows = grid.rows.reduce(
		(sum, row) =>
			sum + (row.height ? row.height * scale : FAILED_ROW) + (row.badges ? BADGES : 0) + GAP,
		0
	);
	return { width: Math.ceil(width), height: Math.ceil(GAP * 2 + HEAD + rows) };
}

/**
 * The largest scale (sheet pixels per point, the same for every device so text is the same size everywhere) whose
 * sheet a model reads without shrinking it, and never larger than the screenshots themselves.
 */
export function sheetScale(grid: SheetGrid, size: ImageSize): number {
	let low = 0.02;
	let high = Math.min(...grid.rows.map((row) => row.density), 4);
	if (fitsSize(...(Object.values(sheetSize(grid, high)) as [number, number]), size)) return high;
	for (let step = 0; step < 30; step += 1) {
		const mid = (low + high) / 2;
		const { width, height } = sheetSize(grid, mid);
		if (fitsSize(width, height, size)) low = mid;
		else high = mid;
	}
	return low;
}

function badges(cell: CellResult): string {
	const changed = cell.diff && cell.diff.ratio > 0;
	const issues = (cell.findings ?? []).filter((finding) => finding.severity !== 'info').length;
	return [
		changed ? `<b class="changed">changed ${(cell.diff!.ratio * 100).toFixed(1)}%</b>` : '',
		issues ? `<b class="issues">${issues} issue${issues === 1 ? '' : 's'}</b>` : '',
		cell.readyTimedOut ? `<b class="slow">not settled</b>` : ''
	].join('');
}

function sheetHtml(title: string, grid: SheetGrid, variants: string[], scale: number): string {
	const { width } = sheetSize(grid, scale);
	const columnWidth = column(grid, scale);
	const rows = grid.rows
		.map((row) => {
			const box = { width: row.points.width * scale, height: (row.height ?? 0) * scale };
			const shown: number[] = [];
			const tds = row.cells
				.map((cell) => {
					if (!cell) return `<td></td>`;
					const changed = cell.diff && cell.diff.ratio > 0;
					const marks = badges(cell);
					let body: string;
					if (cell.status === 'ok' && cell.image) {
						const w = (cell.width ?? row.points.width * row.density) / row.density;
						const h = (cell.height ?? row.points.height * row.density) / row.density;
						// Points on the sheet per point on the device: below 1, text is drawn smaller than on the device.
						const fit = Math.min(scale, box.width / w, box.height ? box.height / h : scale);
						shown.push(fit);
						body = `<img src="${escape(cell.image)}" style="width:${Math.floor(w * fit)}px;height:${Math.floor(h * fit)}px">`;
					} else
						body = `<div class="fail">${escape(cell.status === 'skipped' ? 'skipped' : 'failed')}<small>${escape(cell.error ?? '')}</small></div>`;
					return `<td class="${changed ? 'is-changed' : ''}">${body}${marks ? `<div class="badges">${marks}</div>` : ''}</td>`;
				})
				.join('');
			const at = shown.length
				? `<small>text at ${Math.round(Math.min(...shown) * 100)}%</small>`
				: '';
			return `<tr><th>${escape(row.device)}${at}</th>${tds}</tr>`;
		})
		.join('');
	const head = variants.map((variant) => `<th>${escape(variant)}</th>`).join('');
	return `<!doctype html><meta charset="utf-8"><style>
		* { box-sizing: border-box }
		body { margin: 0; padding: ${GAP}px; background: #f4f4f5; color: #18181b; font: 13px/1.3 -apple-system, system-ui, sans-serif; width: ${width}px }
		h1 { font-size: 15px; margin: 0 0 ${GAP}px }
		table { border-collapse: separate; border-spacing: ${GAP}px 0; margin-left: -${GAP}px }
		thead th { text-align: left; font-weight: 600; padding-bottom: 6px }
		tbody th { width: ${LABEL - GAP}px; text-align: right; vertical-align: top; font-weight: 600; padding-top: 4px }
		tbody th small { display: block; font-weight: 400; color: #52525b; margin-top: 2px }
		td { width: ${columnWidth}px; vertical-align: top; padding-bottom: ${GAP}px; position: relative }
		img { display: block; outline: 1px solid #d4d4d8 }
		td.is-changed img { outline: 3px solid #e11d48 }
		.fail { width: ${columnWidth}px; padding: 10px; background: #fee2e2; color: #991b1b; font-weight: 600; max-height: ${FAILED_ROW - GAP}px; overflow: hidden }
		.fail small { display: block; font-weight: 400; margin-top: 4px; word-break: break-word }
		.badges { display: flex; gap: 4px; margin-top: 4px }
		.badges b { font-size: 11px; padding: 1px 5px; border-radius: 4px; color: white }
		.changed { background: #e11d48 } .issues { background: #d97706 } .slow { background: #52525b }
	</style><h1>${escape(title)}</h1><table><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table>`;
}

/** Writes `<screen>.sheet.jpg` in the run folder and returns its path relative to the run. */
export async function drawSheet(
	browser: Browser,
	runDir: string,
	screen: string,
	cells: CellResult[],
	devices: string[],
	variants: string[],
	options: SheetOptions = {}
): Promise<string> {
	const size = options.size ?? DEFAULT_IMAGE_SIZE;
	const usedDevices = devices.filter((device) => cells.some((cell) => cell.device === device));
	const usedVariants = variants.filter((variant) => cells.some((cell) => cell.variant === variant));
	const grid = sheetGrid(cells, usedDevices, usedVariants, options.devices);
	const slug = screen.replace(/\//g, '__');
	const htmlFile = join(runDir, `.${slug}.sheet.html`);
	const rel = `${slug}.sheet.jpg`;
	const page = await browser.newPage({
		viewport: { width: 400, height: 400 },
		deviceScaleFactor: 1
	});
	try {
		// The layout is worked out ahead; a long error message can make a row taller than planned, so the drawn page is
		// measured and drawn again with smaller cells until it fits.
		let shrink = 1;
		for (let attempt = 0; ; attempt += 1) {
			const scale = sheetScale(grid, size) * shrink;
			const { width } = sheetSize(grid, scale);
			writeFileSync(htmlFile, sheetHtml(options.title ?? screen, grid, usedVariants, scale));
			await page.setViewportSize({ width, height: 400 });
			await page.goto(`file://${htmlFile}`, { waitUntil: 'load' });
			const height = await page.evaluate(() => document.documentElement.scrollHeight);
			if (fitsSize(width, height, size) || attempt >= 6) break;
			shrink *= 0.94;
		}
		await page.screenshot({ path: join(runDir, rel), fullPage: true, type: 'jpeg', quality: 85 });
		return rel;
	} finally {
		await page.close();
	}
}
