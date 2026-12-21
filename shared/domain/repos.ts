/**
 * Which repository a bot may dispatch a worker into (design 003 N4, relaxed 2026-12-18): the room's
 * working directory or anything below it, or one of the bot's own directories or anything below it.
 * The room directory is the workspace root, so a repository inside it is the bot's to dispatch into;
 * a path outside every allowed root is refused by the caller (`NotYourRepo`).
 */

/**
 * `child` is `root` itself or lies below it. Both are absolute paths; a `..` segment that survives
 * normalization never matches (so `/room/../etc` is not "inside" `/room`), and `/repos/alpha` is not
 * inside `/repos/alpha`'s sibling `/repos/alpha2`.
 */
export function withinDirectory(root: string | undefined, child: string): boolean {
  if (root === undefined || !root.startsWith('/') || !child.startsWith('/')) return false
  if (child.split('/').includes('..') || root.split('/').includes('..')) return false
  // A trailing slash on the root (as stored) does not make `/room` stop being inside `/room/`.
  const normalized = root.replace(/\/+$/u, '') || '/'
  return child === normalized || child.startsWith(normalized === '/' ? '/' : `${normalized}/`)
}

export function repoAllowed(repo: string, roomDirectory: string | undefined, ownDirectories: readonly string[]): boolean {
  if (withinDirectory(roomDirectory, repo)) return true
  return ownDirectories.some((dir) => withinDirectory(dir, repo))
}
