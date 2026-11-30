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
