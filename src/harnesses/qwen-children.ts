import { lstat, realpath } from "node:fs/promises";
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
import { hash, managedAcpSubagentDriver } from "./acp-child-index.ts";
import { qwenProject } from "./acp-qwen-steering.ts";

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

export const qwenManagedChildren: typeof managedAcpSubagentDriver = {
	...managedAcpSubagentDriver,
	subagents: {
		...managedAcpSubagentDriver.subagents!,
		async transcript(agent, child) {
			const fallback = () =>
				managedAcpSubagentDriver.subagents!.transcript!(agent, child);
			const root = agent.sessionId,
				actor = child.sessionId;
			if (
				!agent.cwd ||
				!root ||
				!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(root) ||
				!actor ||
				!/^[\w.-]{1,180}$/.test(actor) ||
				hash(actor) !== child.key
			)
				return fallback();
			const project = await qwenProject(agent.cwd, process.env).catch(
				() => null,
			);
			if (!project) return fallback();
			const dir = await realpath(project.directory).catch(() => null);
			if (!dir) return fallback();
			const path = join(dir, "subagents", root, `agent-${actor}.jsonl`);
			if (
				(await realpath(path).catch(() => null)) !== path ||
				!(await lstat(path).catch(() => null))?.isFile()
			)
				return fallback();
			return {
				source: { kind: "file", path },
				parse: (chunk, state) =>
					qwenChildEvents(chunk, state, root, actor, project.canonical),
			};
		},
	},
};
