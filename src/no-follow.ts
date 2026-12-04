import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";

/**
 * Opens a file for reading, refusing a symbolic link in its last component:
 * `O_NOFOLLOW` on macOS and Linux. Windows has no such flag (Node's
 * `constants.O_NOFOLLOW` is undefined there, so passing it silently follows
 * links): the path is checked with `lstat`, then the opened file must be
 * the one that was checked (its 64-bit file id and volume), so a link
 * swapped in between is refused too. Fails with ELOOP on a link.
 *
 * `extra` adds flags such as `O_NONBLOCK` (ignored where undefined).
 */
export async function openNoFollow(
	path: string,
	extra: number | undefined = 0,
): Promise<FileHandle> {
	const flags = constants.O_RDONLY | (extra ?? 0);
	if (process.platform !== "win32")
		return open(path, flags | constants.O_NOFOLLOW);
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink()) throw loop(path);
	const file = await open(path, flags);
	try {
		const after = await file.stat({ bigint: true });
		if (after.ino !== before.ino || after.dev !== before.dev) throw loop(path);
		return file;
	} catch (error) {
		await file.close();
		throw error;
	}
}

function loop(path: string): NodeJS.ErrnoException {
	return Object.assign(
		new Error(`ELOOP: too many symbolic links encountered, open '${path}'`),
		{ code: "ELOOP", errno: -40, syscall: "open", path },
	);
}
