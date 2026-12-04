import { exec, type Lane } from "./exec.ts";

/**
 * The processes holding a file open: `lsof -t` on macOS and Linux, the
 * kernel's own list on Windows. Null when that could not be read (no lsof, a
 * timeout, no FFI).
 */
export async function fileHolders(
	path: string,
	opts: { lane?: Lane; timeoutMs?: number } = {},
): Promise<number[] | null> {
	if (process.platform === "win32") {
		const { windowsFileHolders } = await import("./win-files.ts");
		return (await windowsFileHolders([path]))?.get(path) ?? null;
	}
	const r = await exec("lsof", ["-nP", "-t", "--", path], {
		lane: opts.lane ?? "user",
		timeoutMs: opts.timeoutMs ?? 4000,
	});
	// lsof exits 1 when no process has the file open.
	if (r.timedOut || (!r.ok && r.code !== 1)) return null;
	return r.stdout
		.trim()
		.split(/\s+/)
		.filter((pid) => /^\d+$/.test(pid))
		.map(Number);
}
