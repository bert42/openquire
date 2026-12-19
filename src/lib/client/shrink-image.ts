/**
 * Shrinks a picture to at most `maxSide` px on its long side and re-encodes it (WebP at 0.9 quality, JPEG when WebP is
 * not available), never enlarging it. Used before uploading a character picture or a card's portrait (768 px) and
 * before keeping a story picture (1600 px).
 * @param file the chosen image
 * @param maxSide the longest side allowed, in pixels (default 768)
 * @throws Error "The picture could not be read." when the browser cannot decode it
 */
export async function shrinkImage(file: Blob, maxSide = 768): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('The picture could not be read.');
  });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const type = canvas.toDataURL('image/webp').startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
  if (!blob) throw new Error('The picture could not be re-encoded.');
  return blob;
}
