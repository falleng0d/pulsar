import { strict as assert } from "node:assert";
import { realpath } from "node:fs/promises";
import { test } from "node:test";
import {
	type KapTurn,
	KimiKapSession,
} from "../src/harnesses/kimi-kap-session.ts";

test("Kimi child controls require exact roster and session evidence", async () => {
	const cwd = await realpath(process.cwd());
	const id = "session_d436c3e2-a95a-4d9f-97c8-b3524d5b709b";
	const root = { id, cwd, environment_id: "local" };
	const seen: Array<{ path: string; data?: unknown }> = [];
	const requested = {
		session_id: id,
		agent_id: "agent-0",
		interaction_id: "approval_1",
		kind: "approval",
		request: { action: "touch marker" },
	};
	const turns: Record<string, KapTurn[]> = {
		main: [
			{
				ordinal: 0,
				turn_id: "spawn",
				status: "running",
				items: [
					{
						type: "tool_call",
						item_id: "spawn",
						agent_refs: [
							{ agent_id: "agent-0", role: "child" },
							{ agent_id: "agent-1", role: "child" },
						],
					},
				],
			},
		],
		"agent-0": [{ ordinal: 0, turn_id: "busy", status: "running", items: [] }],
	};
	let echo = "fixture";
	const client = {
		async request<T>(
			_method: string,
			path: string,
			data?: unknown,
		): Promise<T> {
			seen.push({ path, data });
			const page = /\/agents\/(\w+(?:-\d+)?)\/turns\?/.exec(path);
			return (
				page
					? { turns: turns[page[1]!] ?? [], has_more: false }
					: path.endsWith("/interactions")
						? {
								items: [
									requested,
									{ ...requested, session_id: "wrong" },
									{ ...requested, agent_id: "agent-999" },
									{ ...requested, interaction_id: "../bad" },
								],
							}
						: path.endsWith("/prompts")
							? { prompt_id: echo, status: "running" }
							: path.endsWith(":cancel")
								? { cancelled: true }
								: root
			) as T;
		},
	};
	const s = await KimiKapSession.open(client, cwd, id);
	assert.equal(s.owns("agent-0"), false);
	await assert.rejects(s.submit("agent-0", []));
	await s.turns("main");
	assert.equal(s.parent("agent-0"), "main");
	assert.equal(
		await s.submit("agent-0", [{ type: "text", text: "hello" }], {
			promptId: echo,
		}),
		echo,
	);
	assert.deepEqual(seen.at(-1)?.data, {
		agent_id: "agent-0",
		content: [{ type: "text", text: "hello" }],
		prompt_id: echo,
	});
	echo = "wrong";
	await assert.rejects(
		s.submit("agent-0", [], { promptId: "fixture" }),
		/Unconfirmed/,
	);
	assert.deepEqual(await s.interactions(), [requested]);
	await assert.rejects(
		s.answer({ ...requested, agent_id: "agent-1" }, { decision: "approved" }),
		/Unknown/,
	);
	await s.answer(requested, { decision: "rejected" });
	assert.ok(seen.at(-1)?.path.endsWith("/interactions/approval_1"));
	assert.equal(await s.cancel("agent-0"), "busy");
	assert.deepEqual(seen.at(-1)?.data, {
		agent_id: "agent-0",
		include_background: false,
	});
	turns["agent-0"]![0]!.items.push({
		type: "tool_call",
		item_id: "nested",
		agent_refs: [{ role: "child", agent_id: "agent-2" }],
	});
	await s.turns("agent-0");
	assert.equal(s.owns("agent-2"), true);
	turns["agent-1"] = [
		{
			ordinal: 0,
			turn_id: "duplicate",
			status: "running",
			items: [
				{
					type: "tool_call",
					item_id: "spawn2",
					agent_refs: [{ agent_id: "agent-0", role: "child" }],
				},
			],
		},
	];
	await s.turns("agent-1");
	assert.equal(s.owns("agent-0"), false);
	assert.equal(s.owns("agent-2"), false);
	await assert.rejects(s.cancel("agent-0"));
	await assert.rejects(
		KimiKapSession.open(client, cwd, id.replace("d436", "e436")),
		/requested/,
	);
	await assert.rejects(
		KimiKapSession.open(client, cwd, "../agent-0"),
		/Invalid/,
	);
});
