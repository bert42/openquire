import { cardFileName, cardJson, embedCard, type CardSheet } from '#lib/text/st-card';

/**
 * The portrait as PNG bytes: fetched, drawn at its own size and re-encoded, since a card must be a PNG and portraits
 * are stored as WebP.
 * @param characterId the character
 * @param version the picture version, as the URL's cache key
 * @throws Error when the picture cannot be fetched or drawn
 */
async function portraitPng(characterId: number, version: number): Promise<Uint8Array> {
	const res = await fetch(`/characters/${characterId}/picture?v=${version}`);
	if (!res.ok) throw new Error('The portrait could not be read.');
	const bitmap = await createImageBitmap(await res.blob());
	const canvas = document.createElement('canvas');
	canvas.width = bitmap.width;
	canvas.height = bitmap.height;
	const context = canvas.getContext('2d');
	if (!context) throw new Error('The portrait could not be read.');
	context.drawImage(bitmap, 0, 0);
	bitmap.close();
	const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
	if (!blob) throw new Error('The portrait could not be read.');
	return new Uint8Array(await blob.arrayBuffer());
}

/** Hands a file to the browser's download. */
function download(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Downloads the character as a SillyTavern card: her portrait as a PNG with the sheet inside, or a .json card when
 * she has no portrait. The sheet is read from the server at that moment, so the latest autosave is in it.
 * @param characterId the character
 * @returns which kind of file was downloaded
 * @throws Error with a sentence for the writer when the sheet or the portrait cannot be read
 */
export async function exportCard(characterId: number): Promise<'png' | 'json'> {
	const res = await fetch(`/characters/${characterId}/card`, { cache: 'no-store' });
	if (!res.ok) throw new Error('The character could not be read. Reload the page and try again.');
	const { sheet, pictureVersion } = (await res.json()) as { sheet: CardSheet; pictureVersion: number };
	if (pictureVersion > 0) {
		const png = embedCard(await portraitPng(characterId, pictureVersion), sheet);
		download(new Blob([Uint8Array.from(png)], { type: 'image/png' }), cardFileName(sheet.name, 'png'));
		return 'png';
	}
	download(new Blob([JSON.stringify(cardJson(sheet, 2), null, 2)], { type: 'application/json' }), cardFileName(sheet.name, 'json'));
	return 'json';
}
