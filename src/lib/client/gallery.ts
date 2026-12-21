import { shrinkImage } from './shrink-image';

/** The long side a gallery picture is shrunk to before upload, in pixels. */
export const GALLERY_SIDE = 1536;
/** The long side a gallery thumb is shrunk to before upload, in pixels. */
export const THUMB_SIDE = 320;

/** A gallery request the server refused: its sentence, and its HTTP status when there was a response. */
export class GalleryRequestError extends Error {
	/** The refusal's HTTP status, or 0 when there was no response. */
	status: number;

	/**
	 * @param message the sentence shown to the writer
	 * @param status the refusal's HTTP status, or 0
	 */
	constructor(message: string, status = 0) {
		super(message);
		this.name = 'GalleryRequestError';
		this.status = status;
	}
}

/**
 * Reads the sentence a refused response carries: a JSON `message` or plain text.
 * @param res the refused response
 * @param fallback the sentence when the answer has none
 */
async function refusalText(res: Response, fallback: string): Promise<string> {
	const type = res.headers.get('content-type') ?? '';
	let raw = '';
	if (type.includes('application/json')) {
		const body = (await res.json().catch(() => ({}))) as { message?: string };
		raw = typeof body.message === 'string' ? body.message : '';
	} else {
		raw = await res.text().catch(() => '');
	}
	return raw.trim() || fallback;
}

/**
 * Shrinks a picture to the gallery size and the thumb size in the browser and posts both to the character's gallery.
 * @param characterId the character
 * @param file the chosen image
 * @returns the new gallery picture id
 * @throws GalleryRequestError with the server's sentence (and its status), or "The picture could not be read."
 */
export async function addToGallery(characterId: number, file: Blob): Promise<number> {
	let picture: Blob;
	let thumb: Blob;
	try {
		picture = await shrinkImage(file, GALLERY_SIDE);
		thumb = await shrinkImage(file, THUMB_SIDE);
	} catch {
		throw new GalleryRequestError('The picture could not be read.');
	}
	const body = new FormData();
	body.append('picture', picture, 'picture.webp');
	body.append('thumb', thumb, 'thumb.webp');
	const res = await fetch(`/characters/${characterId}/gallery`, { method: 'POST', body });
	if (!res.ok) throw new GalleryRequestError(await refusalText(res, 'Could not add the picture.'), res.status);
	return ((await res.json()) as { id: number }).id;
}

/**
 * Fetches a gallery picture, shrinks it to 768 px in the browser and posts it as the character's portrait, marking the
 * gallery picture as the portrait.
 * @param characterId the character
 * @param pictureId the gallery picture
 * @returns the new picture version
 * @throws GalleryRequestError with the server's sentence (and its status), or "The picture could not be read."
 */
export async function useAsPortrait(characterId: number, pictureId: number): Promise<number> {
	const got = await fetch(`/characters/${characterId}/gallery/${pictureId}`);
	if (!got.ok) throw new GalleryRequestError(await refusalText(got, 'The picture could not be read.'), got.status);
	let shrunk: Blob;
	try {
		shrunk = await shrinkImage(await got.blob(), 768);
	} catch {
		throw new GalleryRequestError('The picture could not be read.');
	}
	const body = new FormData();
	body.append('picture', shrunk, 'picture.webp');
	body.append('gallery_id', String(pictureId));
	const res = await fetch(`/characters/${characterId}/picture`, { method: 'POST', body });
	if (!res.ok) throw new GalleryRequestError(await refusalText(res, 'Could not change the portrait.'), res.status);
	return ((await res.json()) as { version: number }).version;
}
