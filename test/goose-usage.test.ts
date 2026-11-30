import { expect, test } from "bun:test";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/store.ts";
import { scanGooseUsage } from "../src/usage/goose.ts";
import { cleanAgentUsage, cleanLocalUsage, Usage } from "../src/usage/index.ts";
import { agentRecord } from "./subagent-fixtures.ts";

test("Goose per-response ledger preserves multi-step totals, model, and unknown cache split", async () => {
	const root = await mkdtemp(join(tmpdir(), "pulsar-goose-usage-"));
	const path = join(root, "goose.db");
	const mirror = join(root, "copied.db");
	const source = new DatabaseSync(path);
	const store = new Store(":memory:");
	const now = Math.floor(Date.now() / 1000);
	try {
		source.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_dir TEXT);
			INSERT INTO sessions VALUES ('20261130_1','/work'),('20261130_2','/work');
			CREATE TABLE usage_ledger (
			id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,created_timestamp INTEGER,model TEXT,input_tokens INTEGER,
			output_tokens INTEGER,total_tokens INTEGER,cache_read_tokens INTEGER,cache_write_tokens INTEGER,cost_source TEXT);`);
		const add = source.prepare(`INSERT INTO usage_ledger
			(session_id,created_timestamp,model,input_tokens,output_tokens,total_tokens,cache_read_tokens,cache_write_tokens,cost_source)
			VALUES (?,?,?,?,?,?,?,?,?)`);
		add.run("20261130_1", now, "gpt-4o", 23, 4, 27, 5, null, "estimated");
		add.run("20261130_1", now, "gpt-4o", 46, 10, 56, 11, null, "estimated");
		// The native store includes a synthetic aggregate for old history.
		add.run(
			"20261130_1",
			now,
			null,
			900,
			0,
			900,
			null,
			null,
			"carried_forward",
		);
		expect(await scanGooseUsage(store, path, (now - 1) * 1000)).toBe(2);
		expect(await scanGooseUsage(store, path, (now - 1) * 1000)).toBe(0);
		add.run("20261130_1", now, "gpt-4o-mini", 35, 8, 43, null, 0, "estimated");
		add.run("20261130_2", now, "gpt-4o-mini", 10, 5, 15, 3, 2, null);
		add.run("20261130_2", now, "gpt-4o-mini", 10, 5, 14, 3, 2, null);
		expect(await scanGooseUsage(store, path, (now - 1) * 1000)).toBe(2);
		await copyFile(path, mirror);
		await scanGooseUsage(store, mirror, (now - 1) * 1000);
		expect(await scanGooseUsage(store, mirror, (now - 1) * 1000)).toBe(0);
		const usage = new Usage(store);
		const id = "goose:20261130_1";
		const agent = agentRecord({
			id,
			sessionId: "20261130_1",
			harness: "goose",
			meta: { acp: "1" },
		});
		const own = cleanAgentUsage(await usage.localAgent(agent));
		expect(own.tokens).toMatchObject({
			input: 0,
			inputUnspecified: 88,
			output: 22,
			cacheRead: 16,
			records: 3,
		});
		expect(own.models.map((m) => [m.model, m.records])).toEqual([
			["gpt-4o", 2],
			["gpt-4o-mini", 1],
		]);
		expect(usage.priceAgent(id, own).cost).toBeNull();
		const estimated = cleanAgentUsage({
			...own,
			reportedCost: { amount: 0.002, source: "estimated" },
		});
		expect(usage.priceAgent(id, estimated)).toMatchObject({
			cost: 0.002,
			costSources: ["estimated"],
			providerEstimate: true,
			byModel: [
				{ model: "gpt-4o", cost: null, records: 2 },
				{ model: "gpt-4o-mini", cost: null, records: 1 },
			],
		});
		const pool = cleanLocalUsage(usage.local("24h", 0))!;
		expect(pool.rows).toMatchObject([
			{
				model: "gpt-4o",
				input: 0,
				inputUnspecified: 53,
				cacheRead: 16,
				records: 2,
			},
			{
				model: "gpt-4o-mini",
				input: 5,
				inputUnspecified: 35,
				cacheRead: 3,
				cacheWriteUnspecified: 2,
				records: 2,
			},
		]);
		expect(
			(
				await usage.report("24h", 0, { id: "local", name: "Local" }, null)
			).rows.every((row) => row.cost === null),
		).toBe(true);
	} finally {
		source.close();
		store.close();
		await rm(root, { recursive: true, force: true });
	}
});
