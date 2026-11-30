import { expect, test } from "bun:test";
import { appendFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.ts";
import { Usage } from "../src/usage/index.ts";
import { agentRecord } from "./subagent-fixtures.ts";
import { rootsIn } from "./usage-fixtures.ts";

test("Qwen ledger counts each response once across sessions, appends and rewrites", async () => {
	const root = await mkdtemp(join(tmpdir(), "pulsar-qwen-usage-"));
	const store = new Store(":memory:");
	const path = join(root, "token-usage-2026-11.jsonl");
	const first = crypto.randomUUID();
	const second = crypto.randomUUID();
	const oldExecution = crypto.randomUUID();
	const timestamp = new Date().toISOString();
	const row = (overrides: Record<string, unknown>) =>
		JSON.stringify({
			schemaVersion: 1,
			id: crypto.randomUUID(),
			executionId: crypto.randomUUID(),
			sessionId: first,
			model: "gpt-4o",
			authType: "openai",
			timestamp,
			inputTokens: 23,
			cachedTokens: 5,
			outputTokens: 4,
			thoughtsTokens: 2,
			totalTokens: 27,
			...overrides,
		});
	const one = row({ executionId: oldExecution });
	const other = row({ sessionId: second });
	const missingSplit = row({
		model: "claude-sonnet",
		authType: "anthropic",
		totalTokens: 29,
	});
	try {
		const usage = new Usage(store, {
			roots: () => ({ ...rootsIn(root), qwenUsage: root }),
		});
		const agent = (sessionId: string) =>
			agentRecord({ id: `qwen:${sessionId}`, sessionId, harness: "qwen" });
		await writeFile(path, `${one}\n${other}\n${missingSplit}`);
		await usage.scanner.scan();
		expect((await usage.localAgent(agent(first))).tokens).toMatchObject({
			input: 18,
			output: 4,
			cacheRead: 5,
			records: 1,
		});
		await appendFile(path, "\n");
		await usage.scanner.scan();
		const indexed = await usage.localAgent(agent(first));
		expect(indexed.tokens).toMatchObject({
			input: 18,
			inputUnspecified: 18,
			output: 10,
			cacheRead: 10,
			records: 2,
		});
		expect(indexed.models.map((r) => [r.model, r.records])).toEqual([
			["claude-sonnet", 1],
			["gpt-4o", 1],
		]);
		await writeFile(
			`${path}.new`,
			[
				row({ executionId: oldExecution }),
				row({ totalTokens: 900 }),
				row({ sessionId: second, model: "gpt-4o-mini" }),
				one,
				other,
				missingSplit,
				"",
			].join("\n"),
		);
		await rename(`${path}.new`, path);
		await usage.scanner.scan();
		expect((await usage.localAgent(agent(first))).tokens).toEqual(
			indexed.tokens,
		);
		expect(
			(await usage.localAgent(agent(second))).models.map((r) => r.model),
		).toEqual(["gpt-4o", "gpt-4o-mini"]);
	} finally {
		store.close();
		await rm(root, { recursive: true, force: true });
	}
});
