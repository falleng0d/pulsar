import { expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { hash, logFile } from "../src/harnesses/acp-child-index.ts";
import { AcpChildren } from "../src/harnesses/acp-children.ts";
import { AcpToolResults } from "../src/harnesses/acp-tool-results.ts";
import { acpTranscriptPath } from "../src/harnesses/acp-transcript.ts";
import { parseCodex } from "../src/harnesses/codex-transcript.ts";
import { newParseState } from "../src/transcripts/types.ts";
import { startDaemon } from "./helpers.ts";

const thread = "00000000-0000-4000-8000-000000000123";
test("native Codex spawn results preserve their original text and only accept provider addresses", () => {
	for (const [output, key] of [
		[{ agent_id: thread, nickname: "worker" }, thread],
		[{ task_name: "/root/other/worker" }, "/root/other/worker"],
		[{ task_name: "worker" }, undefined],
		[{ task_name: "/root/../worker" }, undefined],
	] as const) {
		const state = newParseState(),
			text = JSON.stringify(output);
		const line = (p: unknown) =>
			JSON.stringify({ type: "response_item", timestamp: 1, payload: p });
		parseCodex(
			line({
				type: "function_call",
				name: "spawn_agent",
				call_id: "call",
				arguments: { task_name: "worker" },
			}),
			state,
		);
		const result = parseCodex(
			line({ type: "function_call_output", call_id: "call", output: text }),
			state,
		).at(-1);
		expect(result?.text).toBe(text);
		expect(result?.tool?.detail?.spawnedChildKey).toBe(key);
	}
});
test("Codex ACP's tool reporter selects one confirmed receiver only", () => {
	for (const [name, status, ids, key] of [
		["spawnAgent", "completed", [thread], thread],
		["spawnAgent", "failed", [thread], undefined],
		["sendInput", "completed", [thread], undefined],
		["spawnAgent", "completed", [thread, thread], undefined],
	] as const) {
		const tools = new AcpToolResults(4096);
		tools.apply(
			{
				sessionUpdate: "tool_call",
				toolCallId: "x",
				title: name,
				rawInput: { receiverThreadIds: ids },
			},
			"codex",
		);
		const result = tools
			.apply(
				{ sessionUpdate: "tool_call_update", toolCallId: "x", status },
				"codex",
			)
			.at(-1);
		expect(result?.tool?.detail?.spawnedChildKey).toBe(key);
	}
});

test("managed Codex announcements link each child only from its owning transcript", async () => {
	const { daemon, cleanup } = await startDaemon();
	try {
		const harness = "codex",
			root = "root",
			parent = "parent",
			sibling = "other",
			nested = "nested";
		await mkdir(dirname(acpTranscriptPath(harness, root)), { recursive: true });
		const bridge = new AcpChildren(harness, root, () => {});
		const top: string[] = [];
		const announce = (from: string, to: string) =>
			bridge.update(
				from,
				{ sessionUpdate: "subagent_update", sessionId: to, title: "worker" },
				(e) => {
					if (e.relatedChildKey) top.push(e.relatedChildKey);
				},
			);
		announce(root, parent);
		announce(root, sibling);
		announce(parent, nested);
		announce(sibling, nested);
		announce(root, parent);
		await bridge.flush();
		expect(top).toEqual([hash(parent), hash(sibling)]);
		const read = (id: string) =>
			readFile(logFile(harness, root, hash(id)), "utf8");
		expect(await read(parent)).toContain(hash(nested));
		expect(await read(sibling)).not.toContain(hash(nested));
	} finally {
		await daemon.stop();
		cleanup();
	}
});
