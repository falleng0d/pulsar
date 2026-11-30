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
