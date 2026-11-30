import { expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Usage } from "../src/usage/index.ts";
import { agentRecord } from "./subagent-fixtures.ts";
import { rootsIn } from "./usage-fixtures.ts";

test("Kimi counts exact committed main-agent steps with model, cache and idempotent resume", async () => {
	const root = await mkdtemp(join(tmpdir(), "pulsar-kimi-usage-"));
	const store = new Store(":memory:");
	const sessionId = `session_${crypto.randomUUID()}`;
	const agents = join(root, "wd_workspace", sessionId, "agents");
	const path = join(agents, "main", "wire.jsonl");
	const now = Date.now();
	const usage = {
		inputOther: 18,
		inputCacheRead: 5,
		inputCacheCreation: 7,
		output: 4,
	};
	const step = (model: string, uuid = crypto.randomUUID()) =>
		[
			{
				type: "context.append_loop_event",
				event: { type: "step.begin", uuid },
			},
			{ type: "usage.record", model, usage, usageScope: "turn" },
			{
				type: "context.append_loop_event",
				event: { type: "step.end", uuid, usage },
			},
		].map(
			(row) => `${JSON.stringify({ agentId: "main", time: now, ...row })}\n`,
		);
	const first = step("fixture-a");
	const second = step("fixture-b");
	try {
		await mkdir(join(agents, "main"), { recursive: true });
		await mkdir(join(agents, "child"), { recursive: true });
		await writeFile(
			join(agents, "child", "wire.jsonl"),
			step("child-only").join(""),
		);
		await writeFile(path, first.slice(0, 2).join(""));
		const index = new Usage(store, {
			roots: () => ({ ...rootsIn(root), kimiSessions: root }),
		});
		const report = () =>
			index.localAgent(agentRecord({ harness: "kimi", sessionId }));
		await index.scanner.scan();
		expect((await report()).tokens.records).toBe(0);
		await appendFile(
			path,
			first.slice(2).join("") + second.join("") + first.join(""),
		);
		await index.scanner.scan();
		const saved = await report();
		expect(saved.tokens).toMatchObject({
			input: 36,
			cacheRead: 10,
			cacheWriteUnspecified: 14,
			output: 8,
			records: 2,
		});
		expect(saved.models.map((row) => row.model)).toEqual([
			"fixture-a",
			"fixture-b",
		]);
		await index.scanner.scan();
		expect(await report()).toEqual(saved);
	} finally {
		store.close();
		await rm(root, { recursive: true, force: true });
	}
});

test("Kimi attributes child steps to their own session and includes each once in parent and machine totals", async () => {
	const root = await mkdtemp(join(tmpdir(), "pulsar-kimi-family-"));
	const store = new Store(":memory:");
	const now = Date.now();
	const agent = (id: string) => agentRecord({ harness: "kimi", sessionId: id });
	const wire = (
		agentId: string,
		model: string,
		output: number,
		uuid = crypto.randomUUID(),
	) => {
		const usage = {
			inputOther: 3,
			inputCacheRead: 2,
			inputCacheCreation: 1,
			output,
		};
		return [
			{
				type: "context.append_loop_event",
				event: { type: "step.begin", uuid },
			},
			{ type: "usage.record", model, usage, usageScope: "turn" },
			{
				type: "context.append_loop_event",
				event: { type: "step.end", uuid, usage },
			},
		]
			.map((row) => `${JSON.stringify({ agentId, time: now, ...row })}\n`)
			.join("");
	};
	async function session(steps: number, childModel: string) {
		const id = `session_${crypto.randomUUID()}`;
		const dir = join(root, "wd_fixture", id),
			agents = join(dir, "agents");
		const state: Record<string, unknown> = {
			main: { type: "main", homedir: join(agents, "main") },
		};
		for (const [key, parent] of [
			["agent-0", "main"],
			["agent-1", "agent-0"],
			["agent-2", "agent-2"],
			["agent-3", "missing"],
			["agent-4", "main"],
		]) {
			state[key!] = {
				type: "sub",
				parentAgentId: parent,
				homedir: join(agents, key === "agent-4" ? "agent-0" : key!),
			};
		}
		for (const key of Object.keys(state))
			await mkdir(join(agents, key), { recursive: true });
		await writeFile(
			join(dir, "state.json"),
			JSON.stringify({ id, agents: state }),
		);
		const main = wire("main", "parent", 4);
		const first = wire("agent-0", childModel, steps);
		const mirror = `${JSON.stringify({ type: "subagent.completed", subagentId: "agent-0", usage: { inputOther: 3, output: steps }, time: now })}\n`;
		await writeFile(join(agents, "main", "wire.jsonl"), main + mirror);
		await writeFile(
			join(agents, "agent-0", "wire.jsonl"),
			first + first + wire("main", "wrong", 100),
		);
		await writeFile(
			join(agents, "agent-1", "wire.jsonl"),
			wire("agent-1", "nested", 2),
		);
		for (const key of ["agent-2", "agent-3", "agent-4"])
			await writeFile(
				join(agents, key, "wire.jsonl"),
				wire(key, "unowned", 123),
			);
		return id;
	}
	try {
		const [rootId, other] = await Promise.all([
			session(13, "first"),
			session(7, "other"),
		]);
		const scanner = () =>
			new Usage(store, {
				roots: () => ({ ...rootsIn(root), kimiSessions: root }),
			});
		const usage = scanner();
		await usage.scanner.scan();
		await scanner().scanner.scan();
		const total = await usage.localAgent(agent(rootId));
		expect(total.tokens).toMatchObject({
			input: 9,
			output: 19,
			cacheRead: 6,
			cacheWriteUnspecified: 3,
			records: 3,
		});
		expect(total.models.map((m) => m.model).sort()).toEqual([
			"first",
			"nested",
			"parent",
		]);
		expect((await usage.localAgent(agent(other))).tokens.output).toBe(13);
		expect(
			(await usage.localAgent(agent(`${rootId}/sub:agent-0`))).tokens,
		).toMatchObject({ records: 1, output: 13 });
		expect(
			(await usage.localAgent(agent(`${other}/sub:agent-0`))).tokens.output,
		).toBe(7);
		const global = usage.local("24h", 0);
		expect(global.rows.reduce((n, row) => n + row.records, 0)).toBe(6);
		expect(global.rows.reduce((n, row) => n + row.output, 0)).toBe(32);
		expect(global.sessions).toEqual([{ harness: "kimi", count: 2 }]);
	} finally {
		store.close();
		await rm(root, { recursive: true, force: true });
	}
});
