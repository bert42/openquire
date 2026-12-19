/** The newest picture version this process has given out, shared by every kind of kept picture. */
let lastPictureVersion = 0;

/**
 * The version for a picture that is being set: the millisecond clock, never below the previous version plus one and
 * never below a version this process already gave out (to any picture), so it is unique even for two uploads in one
 * tick. Pictures are served as immutable under their version, so one must never repeat for an id.
 * @param previous the version the picture had (0 for none)
 * @returns the new version
 */
export function nextPictureVersion(previous: number): number {
  const version = Math.max(previous + 1, Date.now(), lastPictureVersion + 1);
  lastPictureVersion = version;
  return version;
}
