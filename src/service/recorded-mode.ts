import type { Stats } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";

const CHUNK = 256 * 1024;
const MAX_ROW = 4 * 1024 * 1024;
const CACHE_SIZE = 64;

const fields = {
	claude: Buffer.from('"permissionMode"'),
	codex: Buffer.from('"collaboration_mode"'),
};
const claudeModes = new Set([
	"default",
	"acceptEdits",
	"bypassPermissions",
	"auto",
	"dontAsk",
	"plan",
]);

type Harness = keyof typeof fields;
type ModeRow = {
	type?: unknown;
	sessionId?: unknown;
	permissionMode?: unknown;
	isSidechain?: unknown;
	payload?: { collaboration_mode?: { mode?: unknown } };
};

function recordedRow(harness: Harness, line: Buffer, sessionId: string) {
	if (!line.includes(fields[harness])) return null;
	try {
		const row: ModeRow | null = JSON.parse(line.toString("utf8"));
		if (harness === "codex") {
			if (row?.type !== "turn_context") return null;
			const mode = row.payload?.collaboration_mode?.mode;
			return mode === "default" || mode === "plan" ? mode : null;
		}
		if (
			!row ||
			row.sessionId !== sessionId ||
			(row.type === "permission-mode"
				? row.isSidechain !== undefined && row.isSidechain !== false
				: row.type !== "user" || row.isSidechain !== false)
		)
			return null;
		const mode = row.permissionMode;
		return typeof mode === "string" && claudeModes.has(mode) ? mode : null;
	} catch {
		return null;
	}
}

async function latestMode(
	file: FileHandle,
	harness: Harness,
	size: number,
	sessionId: string,
): Promise<string | null> {
	let pieces: Buffer[] = [];
	let length = 0;
	// A partial final record is still being written. Start at the last newline.
	let complete = false;
	for (let end = size; end > 0; ) {
		const start = Math.max(0, end - CHUNK);
		const block = Buffer.allocUnsafe(end - start);
		const { bytesRead } = await file.read(block, 0, block.length, start);
		if (bytesRead !== block.length)
			throw new Error("Mode log changed during read");
		for (let right = block.length; right > 0; ) {
			const newline = block.lastIndexOf(10, right - 1);
			const segment = block.subarray(newline + 1, right);
			if (complete) {
				length += segment.length;
				if (length <= MAX_ROW) pieces.push(segment);
				else pieces = [];
			}
			if (newline >= 0 || start === 0) {
				if (complete && length > 0 && length <= MAX_ROW) {
					const line =
						pieces.length === 1
							? pieces[0]!
							: Buffer.concat(pieces.reverse(), length);
					const mode = recordedRow(harness, line, sessionId);
					if (mode) return mode;
				}
				complete = true;
				length = 0;
				pieces = [];
			}
			right = newline;
		}
		end = start;
	}
	return null;
}

const cache = new Map<string, { version: string; mode: string | null }>();

function revision(s: Stats): string {
	return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
}

/** Read the most recent host-authored mode without retaining large tool records. */
export async function readRecordedMode(
	harness: string,
	path: string,
	sessionId: string,
): Promise<string | null> {
	if (harness !== "claude" && harness !== "codex") return null;
	const key = JSON.stringify([harness, path, sessionId]);
	const file = await open(path, "r");
	try {
		const before = await file.stat();
		if (!before.isFile()) return null;
		const version = revision(before);
		const hit = cache.get(key);
		if (hit?.version === version) return hit.mode;
		const mode = await latestMode(file, harness, before.size, sessionId);
		// An append after this snapshot is safe. Drop the cache if the file
		// changed while it was read so the next request sees the new rows.
		const after = await file.stat();
		if (revision(after) === version) {
			cache.delete(key);
			if (cache.size === CACHE_SIZE) cache.delete(cache.keys().next().value!);
			cache.set(key, { version, mode });
		} else if (after.size <= before.size) {
			return null;
		}
		return mode;
	} finally {
		await file.close();
	}
}
