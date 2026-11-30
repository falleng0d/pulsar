import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	listArchivedOpencodeChildren,
	opencodeActivity,
	opencodeDbPath,
	opencodeTranscript,
} from "../src/harnesses/opencode-transcript.ts";

test("OpenCode history reads only the selected session, pages before a sequence, and follows in-place tool updates", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-opencode-"));
	const previous = process.env.XDG_DATA_HOME;
	process.env.XDG_DATA_HOME = dir;
	mkdirSync(join(dir, "opencode"));
	const db = new DatabaseSync(opencodeDbPath());
	try {
		db.exec(
			"CREATE TABLE session_v2(id TEXT PRIMARY KEY); CREATE TABLE session_message(id TEXT,session_id TEXT,seq INTEGER,time_created INTEGER,time_updated INTEGER,type TEXT,data TEXT); INSERT INTO session_v2 VALUES ('ses_child'),('ses_parent')",
		);
		const add = db.prepare(
			"INSERT INTO session_message VALUES (?,?,?,?,?,?,?)",
		);
		for (let i = 0; i < 42; i++)
			add.run(
				`u${i}`,
				"ses_child",
				i,
				i,
				i,
				"user",
				JSON.stringify({ text: `Message ${i}` }),
			);
		add.run(
			"ses_parent",
			"ses_parent",
			0,
			0,
			0,
			"user",
			'{"text":"Parent private"}',
		);
		const tool = (done: boolean) =>
			JSON.stringify({
				model: { id: "local" },
				content: [
					{
						type: "tool",
						name: "bash",
						id: "call",
						state: done
							? {
									status: "completed",
									input: { command: "pwd" },
									content: [{ type: "text", text: "/work" }],
								}
							: { status: "running", input: { command: "pwd" } },
					},
				],
			});
		add.run("a", "ses_child", 42, 50, 50, "assistant", tool(false));
		expect(opencodeActivity("ses_child")).toBe("Requested a command");
		expect(opencodeActivity("ses_parent")).toBe("Received a prompt");
		expect(opencodeActivity("ses_missing")).toBeNull();
		const locate = (sessionId: string) =>
			opencodeTranscript.locate({
				harness: "opencode",
				sessionId,
				cwd: "/work",
			});
		expect(await locate("missing")).toBeNull();
		const source = await locate("ses_child");
		if (source?.kind !== "poll" || !source.poll)
			throw new Error("Expected live transcript");
		const page = await source.fetch(null);
		expect(page.events).toHaveLength(40);
		expect(page.events.at(-1)).toMatchObject({
			kind: "tool_call",
			model: "local",
			tool: { callId: "call" },
		});
		expect((await source.fetch(page.cursor)).events.map((e) => e.text)).toEqual(
			["Message 0", "Message 1", "Message 2"],
		);
		await source.poll();
		expect(await source.poll()).toBeNull();
		db.prepare(
			"UPDATE session_message SET data=?,time_updated=51 WHERE id='a'",
		).run(tool(true));
		expect(opencodeActivity("ses_child")).toBe("Ran a command");
		const updated = await source.poll();
		expect(updated?.events.at(-2)).toMatchObject({
			id: page.events.at(-1)!.id,
			tool: { done: true },
		});
		expect(updated?.events.at(-1)).toMatchObject({
			kind: "tool_result",
			text: "/work",
		});
		const latest = db.prepare(
			"UPDATE session_message SET data = ? WHERE id = 'a'",
		);
		latest.run(tool(true).replace('"completed"', '"error"'));
		expect(opencodeActivity("ses_child")).toBe("Tool returned an error");
		latest.run(
			JSON.stringify({ content: [{ type: "text", text: "private reply" }] }),
		);
		expect(opencodeActivity("ses_child")).toBe("Sent a reply");
		latest.run(
			JSON.stringify({ content: [{ type: "text", text: "x".repeat(70_000) }] }),
		);
		expect(opencodeActivity("ses_child")).toBeNull();
		for (let seq = 43; seq <= 50; seq++) {
			add.run(`meta${seq}`, "ses_parent", seq, seq, seq, "metadata", "{}");
		}
		expect(opencodeActivity("ses_parent")).toBeNull();
	} finally {
		db.close();
		if (previous === undefined) delete process.env.XDG_DATA_HOME;
		else process.env.XDG_DATA_HOME = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("OpenCode archived child links use exact stored ancestry and an exact child workspace", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-opencode-child-"));
	const previous = process.env.XDG_DATA_HOME;
	process.env.XDG_DATA_HOME = dir;
	mkdirSync(join(dir, "opencode"));
	const db = new DatabaseSync(opencodeDbPath());
	try {
		db.exec(`CREATE TABLE session_v2(id TEXT PRIMARY KEY,parent_id TEXT,title TEXT,directory TEXT,time_created INTEGER,time_updated INTEGER);
			INSERT INTO session_v2 VALUES
			('ses_root',NULL,'Same title','/work/root',1,2),
			('ses_decoy',NULL,'Same title','/work/root',1,2),
			('ses_child','ses_root','Same title','/work/selected',1,2),
			('ses_nested','ses_child','Same title','/work/nested',1,2),
			('ses_foreign','ses_decoy','Same title','/work/unrelated',1,2);`);
		const rows = await listArchivedOpencodeChildren("ses_root");
		expect(
			rows.map(({ key, parentKey, cwd }) => [key, parentKey, cwd]),
		).toEqual([
			["ses_child", null, "/work/selected"],
			["ses_nested", "ses_child", "/work/nested"],
		]);
		expect(
			(await listArchivedOpencodeChildren("ses_root", "ses_nested"))[0]?.key,
		).toBe("ses_nested");
		expect(
			await listArchivedOpencodeChildren("ses_root", "ses_foreign"),
		).toEqual([]);
		expect(await listArchivedOpencodeChildren("ses_child")).toEqual([]);
	} finally {
		db.close();
		if (previous === undefined) delete process.env.XDG_DATA_HOME;
		else process.env.XDG_DATA_HOME = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});
