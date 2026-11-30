import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hash, indexFile } from "../src/harnesses/acp-child-index.ts";
import { antigravityConversations } from "../src/harnesses/antigravity-ident.ts";
import { PulsarService } from "../src/service/index.ts";
import { SessionHistory } from "../src/service/session-history.ts";
import { Store } from "../src/store.ts";
import { restoreEnv } from "./helpers.ts";
import { agentRecord } from "./subagent-fixtures.ts";

const { DatabaseSync } = createRequire(import.meta.url)(
	"node:sqlite",
) as typeof import("node:sqlite");

function varint(n: number): number[] {
	return n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))];
}
function field(key: number, val: string | Buffer) {
	const bytes = Buffer.from(val);
	return Buffer.concat([
		Buffer.from([...varint(8 * key + 2), ...varint(bytes.length)]),
		bytes,
	]);
}

test("managed Antigravity history joins successful native calls only to their exact immediate children", async () => {
	const old = process.env.HOME;
	const oldState = process.env.PULSAR_HOME;
	const home = mkdtempSync(join(tmpdir(), "pulsar-agy-spawn-history-"));
	const store = new Store(":memory:");
	const service = new PulsarService({ store, machine: "test", scan: false });
	const dbs: InstanceType<typeof DatabaseSync>[] = [];
	try {
		process.env.HOME = home;
		process.env.PULSAR_HOME = join(home, "pulsar");
		const dir = antigravityConversations();
		mkdirSync(dir, { recursive: true });
		const summary = new DatabaseSync(
			join(dir, "..", "conversation_summaries.db"),
		);
		dbs.push(summary);
		summary.exec(
			"CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, parent_conversation_id TEXT, title TEXT, last_modified_time TEXT, status TEXT)",
		);
		const addChild = (parent: string) => {
			const id = randomUUID();
			summary
				.prepare(
					"INSERT INTO conversation_summaries VALUES (?,?,'same name',?,'CASCADE_RUN_STATUS_IDLE')",
				)
				.run(id, parent, new Date().toISOString());
			return id;
		};
		const root = randomUUID();
		const first = addChild(root);
		const second = addChild(root);
		const nested = addChild(first);
		const index = indexFile("antigravity", root);
		mkdirSync(dirname(index), { recursive: true });
		writeFileSync(
			index,
			JSON.stringify([
				{
					key: hash(first),
					sessionId: first,
					parentKey: null,
					name: "same name",
					kind: "session",
					state: "done",
					startedAt: 1,
					updatedAt: 2,
					finishedAt: 2,
					callId: null,
					cwd: null,
					agentType: null,
					description: null,
				},
			]),
		);

		const stray = addChild(second);
		const duplicate = addChild(root);
		const failed = addChild(root);
		const duplicateCall = addChild(root);
		const invalid = addChild(root);
		function writer(parent: string, binding: string = parent) {
			const db = new DatabaseSync(join(dir, `${parent}.db`));
			dbs.push(db);
			db.exec(
				"CREATE TABLE trajectory_meta (cascade_id TEXT); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_format INTEGER, metadata BLOB, step_payload BLOB)",
			);
			db.prepare("INSERT INTO trajectory_meta VALUES (?)").run(binding);
			return (
				child: string,
				call: string = randomUUID(),
				name = "invoke_subagent",
				status = 3,
			) => {
				const metadata = field(
					4,
					Buffer.concat([field(1, call), field(2, name)]),
				);
				const output =
					"Created the following subagent:\n" +
					JSON.stringify({ conversationId: child }, null, 2);
				const payload = Buffer.concat([
					Buffer.from([32, status]),
					field(5, metadata),
					field(140, field(2, field(1, output))),
				]);
				db.prepare("INSERT INTO steps VALUES (NULL,132,?,0,?,?)").run(
					status,
					metadata,
					payload,
				);
				return call;
			};
		}
		const rootStep = writer(root);
		const firstCall = rootStep(first);
		const secondCall = rootStep(second);
		rootStep(nested); // Only the call inside first is authoritative for nested.
		const nestedCall = writer(first)(nested);
		writer(second, root)(stray); // Mismatched cascade ID.
		rootStep(duplicate);
		rootStep(duplicate);
		rootStep(failed, randomUUID(), "invoke_subagent", 7);
		const colliding = rootStep(duplicateCall);
		rootStep(duplicateCall, colliding, "read_file");
		rootStep(invalid, "not-an-invocation-uuid");
		const agent = service.registry.upsert(
			agentRecord({
				harness: "antigravity",
				sessionId: root,
				cwd: null,
				meta: { acp: "1", acpToolScope: "1" },
			}),
		);
		const list = async (older: boolean) =>
			(await service.subagents.list(agent.id, undefined, older)).items;
		expect((await list(false)).every((r) => r.callId === null)).toBe(true);
		const history = await list(true);
		expect(history).toHaveLength(8);
		const id = (key: string) =>
			`${agent.id}/sub:${key === first ? hash(first) : key}`;
		expect(
			history
				.filter((r) => r.callId)
				.map((r) => [r.id, r.callId, r.parentSubId])
				.sort(),
		).toEqual(
			[
				[id(first), firstCall, null],
				[id(second), secondCall, null],
				[id(nested), nestedCall, id(first)],
			].sort(),
		);
		expect((await list(false)).every((r) => r.callId === null)).toBe(true);
		// A daemon with no live registry rows recovers the same provider family
		// and exact native fallbacks from the saved ACP binding.
		new SessionHistory(store, "test").remember(agent);
		const fresh = new PulsarService({ store, machine: "test", scan: false });
		try {
			expect(fresh.registry.get(agent.id)).toBeUndefined();
			const rows = (await fresh.subagents.list(agent.id)).items;
			expect(rows).toHaveLength(history.length);
			expect(
				rows.every(
					(row) =>
						row.archived && row.state === "done" && !row.parentMessageRecipient,
				),
			).toBe(true);
			expect(rows.find((row) => row.id === id(first))?.callId).toBe(firstCall);
			expect(rows.find((row) => row.id === id(second))?.callId).toBe(
				secondCall,
			);
			expect(await fresh.subagents.row(id(second))).toBeUndefined();
		} finally {
			await fresh.stop();
		}
	} finally {
		await service.stop();
		for (const db of dbs) db.close();
		restoreEnv("HOME", old);
		restoreEnv("PULSAR_HOME", oldState);
		rmSync(home, { force: true, recursive: true });
	}
});
