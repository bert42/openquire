/** A master key for hosted test configs: the base64 of 32 bytes (never a real one). */
export const TEST_MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
