/**
 * The type of an image from its first bytes: PNG, JPEG or WebP, or null for anything else. The claimed type is never
 * trusted.
 * @param bytes the image's bytes
 */
export function pictureType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const at = (i: number) => bytes[i] ?? -1;
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) return 'image/png';
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(at(0), at(1), at(2), at(3)) === 'RIFF' && String.fromCharCode(at(8), at(9), at(10), at(11)) === 'WEBP') return 'image/webp';
  return null;
}
