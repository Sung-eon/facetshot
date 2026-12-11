/**
 * How large an image facetshot hands to a model. A model shrinks an image that is larger than it reads, and a shrunk
 * contact sheet loses the small text a person would read in it. So every image facetshot makes for reading (contact
 * sheets, inspected screenshots, session screenshots) is made no larger than the model reads at full size, and what the
 * model sees is what facetshot drew.
 *
 * Claude counts an image in patches of 28 × 28 pixels and reads up to 2576 pixels on the long side and 4784 patches on
 * Claude Opus 4.7 and later models, 1568 and 1568 on earlier ones. Other models' limits are close to the smaller size.
 */
import { UsageError } from '../errors.ts';

export type ImageSize = 'large' | 'standard';

export const IMAGE_SIZES: Record<ImageSize, { maxSide: number; maxPatches: number }> = {
	large: { maxSide: 2576, maxPatches: 4784 },
	standard: { maxSide: 1568, maxPatches: 1568 }
};

export const DEFAULT_IMAGE_SIZE: ImageSize = 'large';

/** A size named in the config or on the command line; unset is the default. */
export function imageSize(value: unknown, where = 'imageSize'): ImageSize {
	if (value === undefined) return DEFAULT_IMAGE_SIZE;
	if (value === 'large' || value === 'standard') return value;
	throw new UsageError(
		`${where} is "${String(value)}"; it is large or standard.`,
		'large: Claude Opus 4.7 and later (2576 px, 4784 patches). standard: earlier and other models (1568 px, 1568 patches).'
	);
}

/** How many 28-pixel patches an image is read as: what it costs a model to look at. */
export function patches(width: number, height: number): number {
	return Math.ceil(width / 28) * Math.ceil(height / 28);
}

/** Whether a model reads an image of this size without shrinking it. */
export function fitsSize(
	width: number,
	height: number,
	size: ImageSize = DEFAULT_IMAGE_SIZE
): boolean {
	const limit = IMAGE_SIZES[size];
	return Math.max(width, height) <= limit.maxSide && patches(width, height) <= limit.maxPatches;
}

/** The largest size with the same shape that a model reads without shrinking (never larger than the image). */
export function sizeFor(
	width: number,
	height: number,
	size: ImageSize = DEFAULT_IMAGE_SIZE
): { width: number; height: number } {
	const limit = IMAGE_SIZES[size];
	let scale = Math.min(1, limit.maxSide / Math.max(width, height));
	const at = (s: number) => ({
		width: Math.max(1, Math.floor(width * s)),
		height: Math.max(1, Math.floor(height * s))
	});
	let out = at(scale);
	while (patches(out.width, out.height) > limit.maxPatches) {
		scale *= Math.min(0.995, Math.sqrt(limit.maxPatches / patches(out.width, out.height)));
		out = at(scale);
	}
	return out;
}
