import { constants } from "node:fs";
import { open, opendir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Agent } from "../types.ts";
import { hash, MAX_CHILDREN } from "./acp-child-index.ts";
import { qwenProject } from "./acp-qwen-steering.ts";
import type { FoundSubagent } from "./types.ts";

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const ACTOR = /^[\w.-]{1,180}$/;
export async function qwenChildDirectory(agent: Agent) {
	if (!agent.cwd || !agent.sessionId || !UUID.test(agent.sessionId)) return;
	const project = await qwenProject(agent.cwd, process.env);
	const dir = join(
		await realpath(project.directory),
		"subagents",
		agent.sessionId,
	);
	if ((await realpath(dir)) !== dir) return;
	return { dir, cwd: project.canonical, root: agent.sessionId };
}

type Directory = NonNullable<Awaited<ReturnType<typeof qwenChildDirectory>>>;

// Read only the metadata or first complete native journal record, from regular files.
async function header(path: string, firstLine: boolean) {
	const file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const info = await file.stat();
		const limit = firstLine ? 256 * 1024 : 64 * 1024;
		if (!info.isFile() || !info.size || (!firstLine && info.size > limit))
			return;
		// Most journals identify their actor in a short first record. Avoid reading
		// the remaining transcript on every roster refresh.
		const size = Math.min(info.size, limit);
		let chunk = Buffer.alloc(firstLine ? Math.min(size, 4096) : size);
		let read = await file.read(chunk, 0, chunk.length, 0);
		let end = firstLine
			? chunk.subarray(0, read.bytesRead).indexOf(10)
			: read.bytesRead;
		if (firstLine && end < 0 && read.bytesRead < size) {
			const prefix = chunk.subarray(0, read.bytesRead);
			chunk = Buffer.alloc(size);
			prefix.copy(chunk);
			read = await file.read(
				chunk,
				prefix.length,
				size - prefix.length,
				prefix.length,
			);
			end = chunk.subarray(0, prefix.length + read.bytesRead).indexOf(10);
		}
		if (end <= 0) return;
		return JSON.parse(chunk.toString("utf8", 0, end)) as Record<
			string,
			unknown
		>;
	} finally {
		await file.close();
	}
}

async function row(source: Directory, id: string) {
	const prefix = join(source.dir, `agent-${id}`),
		file = `${prefix}.jsonl`;
	const m = await header(`${prefix}.meta.json`, false);
	if (
		!m ||
		m.agentId !== id ||
		m.parentSessionId !== source.root ||
		typeof m.agentType !== "string" ||
		typeof m.toolUseId !== "string" ||
		!m.agentType ||
		!m.toolUseId ||
		id !== `${m.agentType}-${m.toolUseId}` ||
		!(
			m.parentAgentId === null ||
			(typeof m.parentAgentId === "string" && ACTOR.test(m.parentAgentId))
		)
	)
		return;
	const j = await header(file, true);
	if (
		!j ||
		j.sessionId !== source.root ||
		j.cwd !== source.cwd ||
		j.agentId !== id ||
		j.isSidechain !== true ||
		typeof j.uuid !== "string" ||
		!j.uuid
	)
		return;
	const started = Date.parse(String(m.createdAt)),
		updated = Date.parse(String(m.lastUpdatedAt));
	if (!Number.isFinite(started) || !Number.isFinite(updated)) return;
	const done = ["completed", "cancelled", "failed"].includes(String(m.status));
	const description =
		typeof m.description === "string"
			? m.description.trim().slice(0, 800)
			: null;
	return {
		key: hash(id),
		sessionId: id,
		parentKey: m.parentAgentId && hash(m.parentAgentId),
		callId: m.toolUseId,
		name: description?.slice(0, 160) || m.agentType,
		kind: "session",
		agentType: m.agentType,
		description,
		startedAt: started,
		updatedAt: updated,
		finishedAt: done ? updated : null,
		state: done ? "done" : "unknown",
		file,
		cwd: source.cwd,
		historyOnly: true,
		qwenBackgroundTask:
			m.parentAgentId === null &&
			m.isBackgrounded === true &&
			["running", "paused", "completed"].includes(String(m.status)),
		parentActor: m.parentAgentId,
	} satisfies FoundSubagent & { parentActor: string | null };
}

export async function qwenSavedChildren(
	agent: Agent,
	key?: string,
): Promise<FoundSubagent[]> {
	const source = await qwenChildDirectory(agent);
	if (!source) return [];
	const names = new Set<string>();
	const dir = await opendir(source.dir);
	for await (const f of dir) {
		if (
			!f.isFile() ||
			!f.name.startsWith("agent-") ||
			!f.name.endsWith(".meta.json")
		)
			continue;
		const id = f.name.slice(6, -10);
		if (ACTOR.test(id)) names.add(id);
		if (names.size > 4096) return [];
	}
	const pending = new Map<string, ReturnType<typeof row>>();
	const result: FoundSubagent[] = [];
	for (const id of names) {
		if (key && hash(id) !== key) continue;
		const chain = new Set<string>();
		let next: string | null = id;
		let selected: FoundSubagent | undefined;
		while (
			next !== null &&
			names.has(next) &&
			!chain.has(next) &&
			chain.size < 32
		) {
			chain.add(next);
			const read: ReturnType<typeof row> =
				pending.get(next) ?? row(source, next).catch(() => undefined);
			pending.set(next, read);
			const item = await read;
			if (!item) break;
			const { parentActor, ...found } = item;
			selected ??= found;
			next = parentActor;
		}
		if (next === null && selected) result.push(selected);
		if (result.length >= MAX_CHILDREN) break;
	}
	return result;
}
