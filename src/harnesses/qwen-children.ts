import { lstat, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { parsePush } from "../push-frame.ts";
import {
	callEvent,
	jsonLines,
	obj,
	pushEvent,
	resultEvents,
	str,
	toMs,
} from "../transcripts/summary.ts";
import type { ParseState, TranscriptEvent } from "../transcripts/types.ts";
import type { Agent } from "../types.ts";
import { hash, logFile, managedAcpSubagentDriver } from "./acp-child-index.ts";
import { qwenChildDirectory, qwenSavedChildren } from "./qwen-child-roster.ts";

export function qwenChildEvents(
	chunk: string,
	state: ParseState,
	root: string,
	actor: string,
	cwd: string,
) {
	const events: TranscriptEvent[] = [];
	for (const row of jsonLines(chunk)) {
		if (
			row.sessionId !== root ||
			row.agentId !== actor ||
			row.cwd !== cwd ||
			row.isSidechain !== true ||
			!str(row.uuid)
		)
			continue;
		const parts = obj(row.message)?.parts;
		if (!Array.isArray(parts)) continue;
		for (const [i, part] of parts.entries()) {
			const p = obj(part);
			if (!p) continue;
			const base = { id: `qwen:${row.uuid}:${i}`, ts: toMs(row.timestamp) };
			const call = obj(p.functionCall),
				result = obj(p.functionResponse);
			if (
				row.type === "assistant" &&
				call &&
				typeof call.name === "string" &&
				typeof call.id === "string"
			) {
				events.push(callEvent(state, base, call.name, call.id, call.args));
			} else if (
				row.type === "tool_result" &&
				result &&
				typeof result.id === "string"
			) {
				const response = obj(result.response);
				const output = response?.error ?? response?.output ?? response;
				events.push(
					...resultEvents(
						state,
						base,
						result.id,
						typeof output === "string"
							? output
							: (JSON.stringify(output) ?? ""),
						response?.error != null,
						str(result.name),
					),
				);
			} else if (
				(row.type === "assistant" || row.type === "user") &&
				typeof p.text === "string" &&
				p.text
			) {
				const pushed = row.type === "user" && parsePush(p.text);
				events.push(
					pushed
						? pushEvent(base, pushed)
						: {
								...base,
								role: row.type,
								kind: p.thought === true ? "thinking" : "text",
								text: p.text,
							},
				);
			}
		}
	}
	return events;
}

async function list(agent: Agent, key?: string) {
	const [announced, native] = await Promise.all([
		managedAcpSubagentDriver.subagents!.list(agent),
		qwenSavedChildren(agent, key).catch(() => []),
	]);
	const keys = new Set(announced.map((c) => c.key));
	const tasks = new Set(
		native.filter((c) => c.qwenBackgroundTask).map((c) => c.key),
	);
	return [
		...announced
			.filter((c) => !key || c.key === key)
			.map((c) =>
				tasks.has(c.key) && !c.parentKey
					? { ...c, qwenBackgroundTask: true }
					: c,
			),
		...native.filter((c) => !keys.has(c.key)),
	];
}
export const qwenManagedChildren: typeof managedAcpSubagentDriver = {
	...managedAcpSubagentDriver,
	subagents: {
		...managedAcpSubagentDriver.subagents!,
		list,
		archive: list,
		async stamp(agent) {
			const [index, native] = await Promise.all([
				managedAcpSubagentDriver.subagents!.stamp!(agent),
				qwenChildDirectory(agent)
					.then(async (s) => s && (await stat(s.dir)).mtimeMs)
					.catch(() => null),
			]);
			return index || native ? `${index ?? ""}/${native ?? ""}` : null;
		},
		async transcript(agent, child) {
			const fallback = () =>
				agent.sessionId &&
				child.file === logFile(agent.harness, agent.sessionId, child.key)
					? managedAcpSubagentDriver.subagents!.transcript!(agent, child)
					: null;
			const source = await qwenChildDirectory(agent).catch(() => null),
				actor = child.sessionId;
			if (
				!source ||
				!actor ||
				!/^[\w.-]{1,180}$/.test(actor) ||
				hash(actor) !== child.key
			)
				return fallback();
			const path = join(source.dir, `agent-${actor}.jsonl`);
			if (
				(await realpath(path).catch(() => null)) !== path ||
				!(await lstat(path).catch(() => null))?.isFile()
			)
				return fallback();
			return {
				source: { kind: "file", path },
				parse: (chunk, state) =>
					qwenChildEvents(chunk, state, source.root, actor, source.cwd),
			};
		},
	},
};
