import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanSubagentList } from "../src/federation/subagents.ts";
import { forParentBody } from "../src/service/subagents.ts";
import {
	agentClient,
	registration,
	restoreEnv,
	startDaemon,
	until,
} from "./helpers.ts";

test("Kimi parent relay uses the exact finished root-owned child and records only the parent receipt", async () => {
	const { daemon, home, cleanup } = await startDaemon();
	const old = process.env.KIMI_CODE_HOME;
	process.env.KIMI_CODE_HOME = home;
	const sessionId = "session_a0000000-0000-4000-8000-000000000001";
	const parentId = `kimi:${sessionId}`;
	const first = `${parentId}/sub:agent-0`;
	const running = `${parentId}/sub:agent-1`;
	const nested = `${parentId}/sub:agent-2`;
	const dir = join(home, "sessions", "wd_workspace", sessionId);
	const cwd = "/work";
	const user = {
		kind: "human",
		login: "relay@example.invalid",
		node: "fixture",
		verified: true,
	} as const;
	const toLine = (row: object) => `${JSON.stringify(row)}\n`;
	try {
		const agents: Record<string, object> = {};
		for (const [key, owner] of [
			["main", null],
			["agent-0", "main"],
			["agent-1", "main"],
			["agent-2", "agent-0"],
		] as const) {
			const homedir = join(dir, "agents", key);
			await mkdir(homedir, { recursive: true });
			agents[key] = {
				type: owner ? "sub" : "main",
				homedir,
				parentAgentId: owner,
			};
			if (owner)
				await writeFile(
					join(homedir, "wire.jsonl"),
					toLine({
						type: key === "agent-1" ? "turn.prompt" : "turn.ended",
						agentId: key,
						time: Date.now(),
					}),
				);
		}
		await writeFile(
			join(dir, "state.json"),
			JSON.stringify({ id: sessionId, agents }),
		);
		const root = await agentClient(
			registration({ harness: "kimi", sessionId, cwd, meta: { acp: "1" } }),
		);
		try {
			const list = await daemon.service.subagents.list(parentId);
			const row = list.items.find((child) => child.id === first)!;
			expect(row).toMatchObject({
				parentMessageRecipient: "agent-0",
				messaging: { mode: "parent" },
			});
			const machine = "fixture";
			const peer = (recipient: string) =>
				cleanSubagentList(
					{
						items: [{ ...row, parentMessageRecipient: recipient }],
					},
					machine,
					parentId,
				).items[0]!;
			expect(peer("agent-0").parentMessageRecipient).toBe("agent-0");
			expect(peer("agent-1").parentMessageRecipient).toBeUndefined();
			for (const id of [running, nested])
				await expect(
					daemon.service.app.send(user, {
						ids: [id],
						body: "wrong scope",
						viaParent: true,
					}),
				).rejects.toMatchObject({ code: "subagent_unreachable" });
			await expect(
				daemon.service.app.send(user, {
					ids: [first],
					body: "no direct route",
				}),
			).rejects.toMatchObject({ code: "subagent_unreachable" });
			const body = 'Keep the previous result\n"exact text"';
			const sent = await daemon.service.app.send(user, {
				ids: [first],
				body,
				viaParent: true,
			});
			if (!("receipts" in sent)) throw new Error("Expected a send result");
			expect(sent.receipts.map((entry) => entry.agentId)).toEqual([parentId]);
			expect(sent.message.body).toBe(forParentBody(peer("agent-0"), body));
			expect(JSON.parse(sent.message.body.split("\n\n").at(-1)!)).toEqual({
				resume: "agent-0",
				description: "Continue the existing task",
				prompt: body,
			});
			await until(() => root.pushes.length === 1);
			expect(daemon.store.receipt(sent.message.id, first)).toBeNull();
		} finally {
			root.client.close();
		}
	} finally {
		await daemon.stop();
		restoreEnv("KIMI_CODE_HOME", old);
		cleanup();
	}
});
