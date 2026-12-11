import { describe, expect, test } from 'bun:test';
import { PNG } from 'pngjs';
import { fitsSize, imageSize, IMAGE_SIZES, patches, sizeFor } from '../src/output/budget';
import { fit } from '../src/output/image';
import { sheetGrid, sheetScale, sheetSize } from '../src/output/sheet';
import type { CellResult } from '../src/types';

describe('image size a model reads', () => {
	test('patches are 28-pixel squares, rounded up', () => {
		expect(patches(28, 28)).toBe(1);
		expect(patches(29, 28)).toBe(2);
		expect(patches(2576, 1456)).toBe(92 * 52);
	});

	test('sizeFor keeps the shape and fits both the side and the patches', () => {
		for (const size of ['large', 'standard'] as const) {
			for (const [w, h] of [
				[2880, 1800],
				[1320, 2868],
				[1600, 4700],
				[400, 300]
			]) {
				const out = sizeFor(w, h, size);
				expect(fitsSize(out.width, out.height, size)).toBe(true);
				expect(Math.abs(out.width / out.height - w / h)).toBeLessThan(0.02);
				expect(out.width).toBeLessThanOrEqual(w);
				// As large as allowed: a few percent more would not fit, unless it is the image's own size.
				if (out.width < w)
					expect(fitsSize(Math.ceil(out.width * 1.03), Math.ceil(out.height * 1.03), size)).toBe(
						false
					);
			}
		}
		expect(sizeFor(400, 300)).toEqual({ width: 400, height: 300 });
	});

	test('fit shrinks a PNG to that size', () => {
		const image = new PNG({ width: 1320, height: 2868 });
		const out = fit(image, 'standard');
		expect(fitsSize(out.width, out.height, 'standard')).toBe(true);
		expect(out.height).toBeGreaterThan(1000);
	});

	test('a size is named large or standard', () => {
		expect(imageSize(undefined)).toBe('large');
		expect(imageSize('standard')).toBe('standard');
		expect(() => imageSize('huge', '--image-size')).toThrow('--image-size is "huge"');
	});
});

const cell = (device: string, variant: string, width: number, height: number): CellResult => ({
	screen: 'pricing',
	target: '/pricing',
	device,
	variant,
	status: 'ok',
	image: `pricing/${device}.${variant}.png`,
	width,
	height,
	ms: 1
});

describe('contact sheet layout', () => {
	const devices = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
	const variants = ['light', 'dark', 'large'];
	const cells = variants.flatMap((variant) => [
		cell('desktop', variant, 2880, 1800),
		// A full-page screenshot, five screens long.
		cell('phone', variant, 1170, 844 * 3 * 5)
	]);

	for (const size of ['large', 'standard'] as const) {
		test(`fits what a model reads (${size}) and draws every device at one scale`, () => {
			const grid = sheetGrid(cells, ['desktop', 'phone'], variants, devices);
			const scale = sheetScale(grid, size);
			const { width, height } = sheetSize(grid, scale);
			expect(fitsSize(width, height, size)).toBe(true);
			expect(Math.max(width, height)).toBeGreaterThan(IMAGE_SIZES[size].maxSide * 0.5);
			// Points, not pixels: the phone's 3× screenshots and the desktop's 2× ones are drawn at the same text size.
			expect(grid.rows.map((row) => row.density)).toEqual([2, 3]);
			// A long page is shown at most two screens tall, smaller, rather than making every row smaller.
			expect(grid.rows[1].height).toBe(844 * 2);
		});
	}

	test('a row of failures has room for the reason', () => {
		const failed: CellResult = {
			...cell('phone', 'light', 0, 0),
			status: 'failed',
			image: undefined,
			error: 'no'
		};
		const grid = sheetGrid([failed], ['phone'], ['light'], devices);
		expect(grid.rows[0].height).toBeUndefined();
		expect(sheetSize(grid, 0.5).height).toBeGreaterThan(90);
	});
});
