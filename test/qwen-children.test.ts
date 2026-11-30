import { expect, test } from "bun:test";
import { qwenChildEvents } from "../src/harnesses/qwen-children.ts";
import { newParseState } from "../src/transcripts/types.ts";

test("Qwen child archive shows only that child's tools, replies and visible reasoning", () => {
	const actor = "general-purpose-call-1",
		root = "one",
		cwd = "/work";
	function row(type: string, part: object, fields: object = {}) {
		return JSON.stringify({
			sessionId: root,
			agentId: actor,
			cwd,
			isSidechain: true,
			uuid: crypto.randomUUID(),
			timestamp: "2026-11-30T12:00:00Z",
			type,
			message: { parts: [part] },
			...fields,
		});
	}
	const chunk = [
		row("user", { text: "request" }),
		row("assistant", {
			functionCall: {
				id: "c",
				name: "mcp__pulsar__inbox",
				args: { _pulsarQwen: "credential" },
			},
		}),
		row("tool_result", {
			functionResponse: {
				id: "c",
				name: "mcp__pulsar__inbox",
				response: { output: "one message" },
			},
		}),
		row("assistant", {
			text: "visible thought",
			thought: true,
			thoughtSignature: "private-signature",
		}),
		row("assistant", { text: "reply" }),
		...[
			{ agentId: "other" },
			{ sessionId: "other" },
			{ cwd: "/other" },
			{ isSidechain: false },
		].map((fields) => row("assistant", { text: "wrong" }, fields)),
	].join("\n");
	const events = qwenChildEvents(chunk, newParseState(), root, actor, cwd);
	expect(events.filter((e) => e.kind === "text").map((e) => e.text)).toEqual([
		"request",
		"reply",
	]);
	expect(
		events.some((e) => e.kind === "tool_result" && e.text === "one message"),
	).toBe(true);
	expect(
		events.some((e) => e.kind === "thinking" && e.text === "visible thought"),
	).toBe(true);
	expect(JSON.stringify(events)).not.toMatch(
		/credential|private-signature|wrong/,
	);
});
