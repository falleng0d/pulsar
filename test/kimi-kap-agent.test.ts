import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import { ClientApp, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { KimiKapAgent } from "../src/harnesses/kimi-kap-agent.ts";
import type { KapTurn } from "../src/harnesses/kimi-kap-session.ts";

test("a Kimi continuation confirms the urgent prompt once and preserves its reply in the original managed conversation", async () => {
	const cwd = await realpath(process.cwd()),
		id = "session_d436c3e2-a95a-4d9f-97c8-b3524d5b709b";
	const turns: KapTurn[] = [];
	const started = Promise.withResolvers<void>();
	let posts = 0;
	const server = {
		closed: new Promise<void>(() => {}),
		async request<T>(method: string, path: string, data?: unknown): Promise<T> {
			if (path === "/api/v1/sessions")
				return { id, cwd, environment_id: "local" } as T;
			if (path.endsWith("/profile"))
				return {
					session: { id },
					agent: { status: "idle", permission_mode: "manual" },
				} as T;
			if (path.endsWith("/models") || path.endsWith("/interactions"))
				return { items: [] } as T;
			if (path.endsWith("/skills")) return { skills: [] } as T;
			if (path.includes("/agents/main/turns"))
				return { turns: structuredClone(turns), has_more: false } as T;
			if (
				method === "POST" &&
				(path.endsWith("/prompts") || path.endsWith("/steer"))
			) {
				const req = data as { prompt_id: string; agent_id: string };
				assert.equal(req.agent_id, "main");
				const steering = path.endsWith("/steer");
				if (steering)
					Object.assign(turns[0]!, {
						status: "ended",
						outcome: "completed",
						continuation: "turn",
					});
				turns.push({
					turn_id: `turn-${posts}`,
					ordinal: posts++,
					status: steering ? "ended" : "running",
					...(steering && { outcome: "completed" }),
					items: [
						{
							item_id: req.prompt_id,
							type: "user_message",
							prompt_ids: [req.prompt_id],
							text: steering ? "urgent" : "start",
						},
						...(steering
							? [
									{
										item_id: "reply",
										type: "assistant_message",
										text: "received urgent input",
									},
								]
							: []),
					],
				});
				started.resolve();
				return { prompt_id: req.prompt_id, status: "running" } as T;
			}
			throw new Error(`Unexpected request ${path}`);
		},
	};
	const kap = new KimiKapAgent(server, cwd),
		texts: string[] = [];
	const c = new ClientApp()
		.onNotification("session/update", ({ params: { update } }) => {
			if (
				update.sessionUpdate === "agent_message_chunk" &&
				update.content.type === "text"
			)
				texts.push(update.content.text);
		})
		.connect(kap.app);
	try {
		await c.agent.request("initialize", {
			protocolVersion: PROTOCOL_VERSION,
			clientCapabilities: {},
		});
		const root = await c.agent.request("session/new", { cwd, mcpServers: [] });
		const prompt = c.agent.request("session/prompt", {
			sessionId: root.sessionId,
			prompt: [{ type: "text", text: "start" }],
		});
		await started.promise;
		const steer = await c.agent.request<{ outcome: string }>(
			"_session/steering",
			{ sessionId: root.sessionId, prompt: [{ type: "text", text: "urgent" }] },
		);
		assert.equal(steer.outcome, "injected");
		assert.equal((await prompt).stopReason, "end_turn");
		assert.deepEqual(texts, ["received urgent input"]);
		assert.equal(posts, 2);
		assert.deepEqual(
			await c.agent.request("_session/steering", {
				sessionId: id,
				prompt: [{ type: "text", text: "later" }],
			}),
			{ outcome: "promptRequired", reason: "noRunningTurn" },
		);
		assert.equal(posts, 2);
	} finally {
		kap.close();
		c.close();
	}
});

test("Kimi history restores inline images only to the user message and agent that own them", async () => {
	const id = "session_4aef7063-c422-4e94-a033-88cf84be4815";
	const cwd = await realpath(process.cwd());
	const closed = Promise.withResolvers<void>();
	const seen: Array<[string, string | undefined | null, string]> = [];
	const server = {
		closed: closed.promise,
		async request<T>(_method: string, path: string): Promise<T> {
			if (path.endsWith(id)) return { id, cwd, environment_id: "local" } as T;
			if (path.endsWith("/profile"))
				return {
					session: { id },
					agent: { status: "idle", permission_mode: "manual" },
				} as T;
			if (path.endsWith("/models") || path.endsWith("/interactions"))
				return { items: [] } as T;
			if (path.endsWith("/skills")) return { skills: [] } as T;
			const agent = path.includes("/agents/main/turns")
				? "main"
				: path.includes("/agents/agent-0/turns")
					? "agent-0"
					: undefined;
			if (!agent) throw Error("Unexpected request");
			const data = Buffer.from(agent).toString("base64");
			return {
				has_more: false,
				turns: [
					{
						ordinal: 0,
						turn_id: "turn",
						status: "ended",
						items: [
							{
								type: "user_message",
								item_id: "question",
								text: "Read the image",
								attachments: [
									{
										kind: "image",
										url: `data:image/png;base64,${data}`,
										media_type: "image/png",
									},
									{
										kind: "image",
										url: "https://example.invalid/a",
										media_type: "image/png",
									},
									{
										kind: "file",
										url: "file:///private/file",
										media_type: "image/png",
									},
									{
										kind: "image",
										url: `data:image/png;base64,${data}`,
										media_type: "image/jpeg",
									},
								],
							},
							...(agent === "main"
								? [
										{
											type: "tool_call",
											name: "Agent",
											item_id: "spawn",
											agent_refs: [{ role: "child", agent_id: "agent-0" }],
										},
									]
								: []),
						],
					},
				],
			} as T;
		},
	};
	const kap = new KimiKapAgent(server, cwd);
	const c = new ClientApp()
		.onNotification("session/update", ({ params: { sessionId, update } }) => {
			if (
				update.sessionUpdate === "user_message_chunk" &&
				update.content.type === "image"
			)
				seen.push([
					sessionId,
					update.messageId,
					Buffer.from(update.content.data, "base64").toString(),
				]);
		})
		.connect(kap.app);
	try {
		await c.agent.request("initialize", {
			protocolVersion: PROTOCOL_VERSION,
			clientCapabilities: {},
		});
		await c.agent.request("session/load", {
			sessionId: id,
			cwd,
			mcpServers: [],
		});
		assert.deepEqual(seen, [
			[id, "question", "main"],
			[`${id}/agents/agent-0`, "question", "agent-0"],
		]);
	} finally {
		closed.resolve();
		await kap.close();
	}
});
