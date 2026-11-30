import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { jsonLines } from "../transcripts/summary.ts";
import { headAsync, tailAsync } from "../util.ts";
import { piAgentDir } from "./pi-paths.ts";
import { hostSessionId, piSessionFileById } from "./pi-sessions.ts";
import type { FoundSubagent, SessionRef } from "./types.ts";

const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function header(
	file: string,
): Promise<Record<string, unknown> | undefined> {
	try {
		const line = (await headAsync(file, 8192)).split("\n", 1)[0]!;
		const row = JSON.parse(line);
		return row?.type === "session" ? row : undefined;
	} catch {
		return;
	}
}

/** Resolve a reported first-level child file only with its exact native parent header. */
export async function verifyPiChildTranscript(
	parent: SessionRef,
	id: unknown,
	file: unknown,
	expectedParentFile?: string,
): Promise<string | undefined> {
	const parentId = hostSessionId(parent);
	if (
		!parentId ||
		!SESSION_ID.test(parentId) ||
		typeof id !== "string" ||
		!SESSION_ID.test(id) ||
		id === parentId ||
		typeof file !== "string" ||
		file.length > 4096 ||
		!isAbsolute(file) ||
		!basename(file).endsWith(`_${id}.jsonl`)
	)
		return;
	const [root, path] = await Promise.all([
		realpath(join(piAgentDir("pi"), "sessions")).catch(() => null),
		realpath(file).catch(() => null),
	]);
	const inRoot = (candidate: string, session: string) =>
		dirname(dirname(candidate)) === root &&
		basename(candidate).endsWith(`_${session}.jsonl`);
	if (
		!root ||
		!path ||
		!inRoot(path, id) ||
		!(await stat(path).catch(() => null))?.isFile()
	)
		return;
	const child = await header(path);
	if (
		child?.id !== id ||
		typeof child.parentSession !== "string" ||
		child.parentSession.length > 4096 ||
		!isAbsolute(child.parentSession)
	)
		return;
	const owner = await realpath(child.parentSession).catch(() => null);
	if (expectedParentFile && owner !== expectedParentFile) return;
	if (owner) {
		if (
			!inRoot(owner, parentId) ||
			!(await stat(owner).catch(() => null))?.isFile()
		)
			return;
		const parentHeader = await header(owner);
		return parentHeader?.id === parentId ? path : undefined;
	}
	// Pi allocates the root path before the first root message is written.
	// The active host's SDK UUID and the child's exact header still agree.
	const parentFolder = await realpath(dirname(child.parentSession)).catch(
		() => null,
	);
	const missing = await lstat(child.parentSession).then(
		() => false,
		(error) => error.code === "ENOENT",
	);
	return missing &&
		parentFolder &&
		inRoot(join(parentFolder, basename(child.parentSession)), parentId)
		? path
		: undefined;
}

const recent = new WeakMap<
	SessionRef,
	{ stamp: string; rows: Promise<FoundSubagent[]> }
>();

/** Restore finished tasks from the provider's own records in the exact parent. */
export async function readPiChildArchives(
	parent: SessionRef,
): Promise<FoundSubagent[]> {
	const rootId = hostSessionId(parent);
	if (!rootId || !SESSION_ID.test(rootId)) return [];
	const source = await piSessionFileById(".pi", parent.cwd, rootId);
	if (!source) return [];
	const [root, path] = await Promise.all([
		realpath(join(piAgentDir("pi"), "sessions")).catch(() => null),
		realpath(source).catch(() => null),
	]);
	if (!root || !path || dirname(dirname(path)) !== root) return [];
	const st = await stat(path).catch(() => null);
	if (!st?.isFile()) return [];
	const stamp = JSON.stringify([rootId, path, st.ino, st.size, st.mtimeMs]);
	const cached = recent.get(parent);
	if (cached?.stamp === stamp) return cached.rows;
	const rows = savedChildren({ ...parent, sessionId: rootId }, rootId, path);
	recent.set(parent, { stamp, rows });
	return rows;
}

async function savedChildren(
	parent: SessionRef,
	rootId: string,
	path: string,
): Promise<FoundSubagent[]> {
	if ((await header(path))?.id !== rootId) return [];
	const found = new Map<string, FoundSubagent>();
	const seen = new Set<string>();
	for (const event of jsonLines(
		await tailAsync(path, 2 * 1024 * 1024),
	).reverse()) {
		if (event.type !== "custom" || event.customType !== "subagents:record")
			continue;
		const record = event.data as Record<string, unknown> | undefined;
		if (
			!record ||
			typeof record.id !== "string" ||
			!/^[a-zA-Z0-9_-]{1,100}$/.test(record.id) ||
			seen.has(record.id)
		)
			continue;
		seen.add(record.id);
		if (seen.size > 200) break;
		if (
			(record.status !== "completed" &&
				record.status !== "failed" &&
				record.status !== "stopped") ||
			typeof record.sessionFile !== "string" ||
			record.sessionFile.length > 4096 ||
			typeof record.startedAt !== "number" ||
			!Number.isFinite(record.startedAt) ||
			typeof record.completedAt !== "number" ||
			!Number.isFinite(record.completedAt)
		)
			continue;
		const sid = /_([0-9a-f-]{36})\.jsonl$/i.exec(
			basename(record.sessionFile),
		)?.[1];
		const file = await verifyPiChildTranscript(
			parent,
			sid,
			record.sessionFile,
			path,
		);
		if (!file || !sid) continue;
		const name =
			typeof record.type === "string" ? record.type.trim().slice(0, 120) : "";
		found.set(record.id, {
			key: record.id,
			name: name || record.id,
			agentType: name || null,
			description:
				typeof record.description === "string"
					? record.description.slice(0, 500)
					: null,
			kind: "task",
			state: "done",
			waitStatus: "gone",
			startedAt: record.startedAt,
			updatedAt: record.completedAt,
			finishedAt: record.completedAt,
			callId: null,
			parentKey: null,
			sessionId: sid,
			file,
		});
	}
	return [...found.values()];
}
