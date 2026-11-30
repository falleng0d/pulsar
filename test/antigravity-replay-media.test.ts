import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpMediaWriter } from "../src/harnesses/acp-media.ts";
import { restoreAntigravityReplayMedia } from "../src/harnesses/antigravity-replay-media.ts";
import { readAcpMedia } from "../src/transcripts/acp-images.ts";
import { PNG_BASE64 } from "./fixtures/acp-image-samples.ts";

const session = "22b28a6e-12da-4763-8fe2-9c2e289ef21e";
const frame = (id: string, body = "Attached") =>
	`[human operator - Ada] ${body}\n— via Pulsar from phone · reply: respond ${id}`;
const user = (text: string) => ({ role: "user", kind: "text", text });
const assistant = (text: string) => ({ role: "assistant", kind: "text", text });

test("managed Antigravity import restores only a unique, matching, image-free user envelope", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-agy-load-"));
	try {
		const file = join(dir, "transcript.tmp");
		const saved = new AcpMediaWriter(join(dir, "root.jsonl"), "replay");
		const good = `m_ks${"a".repeat(32)}`,
			dup = "m_bbbbbbbb",
			mismatch = "m_cccccccc",
			present = "m_dddddddd",
			split = "m_eeeeeeee";
		const prior = { digest: "provider-preview" };
		const lines = [
			user(frame(good)),
			assistant(frame("m_ffffffff")),
			user(frame(dup)),
			assistant("Next"),
			user(frame(dup, "different body")),
			assistant("Next"),
			user(frame(mismatch)),
			assistant("Next"),
			{ ...user(`${frame(present)}\n\n[image]\n\n`), acpImages: [prior] },
			assistant("Next"),
			user(frame(split)),
			{ ...user("[image]"), acpImages: [prior] },
			assistant("Next"),
			user("plain repeated body"),
		].map((event, id) => ({ ...event, id: String(id) }));
		const raw = `${lines.map((e) => JSON.stringify(e)).join("\n")}\n`;
		await writeFile(file, raw);
		const data = Buffer.from(PNG_BASE64, "base64");
		let calls = 0;
		const lookup = async (
			sid: string,
			ids: ReadonlySet<string>,
			directory?: string,
		) => {
			calls++;
			expect(sid).toBe(session);
			expect(directory).toBe(
				join(dir, ".gemini", "antigravity-cli", "conversations"),
			);
			expect([...ids]).toEqual([good, mismatch]);
			return new Map(
				[good, dup, mismatch, present, split].map((id) => [
					id,
					{
						text: frame(
							id,
							id === mismatch ? "other user's message" : "Attached",
						),
						images: [{ mediaType: "image/png" as const, data }],
					},
				]),
			);
		};
		await restoreAntigravityReplayMedia(
			session,
			file,
			Buffer.byteLength(raw),
			1024 * 1024,
			saved,
			dir,
			lookup,
		);
		expect(calls).toBe(1);
		const rows = (await readFile(file, "utf8"))
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(rows.slice(1)).toEqual(lines.slice(1));
		expect(rows[0].text).toBe(frame(good));
		expect(rows[0].acpImages).toHaveLength(1);
		expect(
			await readAcpMedia(join(dir, "root.jsonl"), rows[0].acpImages[0]),
		).toEqual(data);
		const overLimit = Array.from({ length: 257 }, (_, i) =>
			JSON.stringify(user(frame(`m_${String(i).padStart(8, "0")}`))),
		).join("\n");
		await writeFile(file, overLimit);
		await restoreAntigravityReplayMedia(
			session,
			file,
			Buffer.byteLength(overLimit),
			1024 * 1024,
			saved,
			dir,
			lookup,
		);
		expect(calls).toBe(1);
		expect(await readFile(file, "utf8")).toBe(overLimit);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("managed Antigravity restores only exact completed binary tool results in one native lookup", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-agy-tool-replay-"));
	try {
		const data = Buffer.from(PNG_BASE64, "base64");
		const text = "Showing binary file of type image/png";
		const ids = Array.from(
			{ length: 9 },
			(_, n) => `abcdef01-0000-4000-8000-${String(n).padStart(12, "0")}`,
		);
		const result = (i: number) => ({
			id: `acp:tool:${ids[i]}:result`,
			ts: 1,
			role: "tool",
			kind: "tool_result",
			text,
			tool: {
				name: "read_file",
				callId: ids[i]!,
				isError: false,
				truncated: false,
			},
		});
		const rows = [
			result(0),
			result(1),
			{ ...result(2), text: "previous" },
			result(2),
			result(3),
			result(3),
			{ ...result(4), text: `${text}extra` },
			{ ...result(5), tool: { ...result(5).tool, isError: true } },
			{ ...result(6), acpImages: [{ digest: "provider" }] },
			result(7),
			{ ...result(8), text: "" },
		];
		const path = join(dir, "root.jsonl");
		const stage = join(dir, "stage");
		const raw = `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
		await writeFile(stage, raw);
		const media = new AcpMediaWriter(path, "replay");
		let calls = 0;
		await restoreAntigravityReplayMedia(
			session,
			stage,
			Buffer.byteLength(raw),
			1 << 20,
			media,
			dir,
			undefined,
			async (sid, requested, db) => {
				calls++;
				expect(sid).toBe(session);
				expect(db).toBe(
					join(dir, ".gemini", "antigravity-cli", "conversations"),
				);
				expect([...requested]).toEqual([ids[0]!, ids[1]!, ids[7]!, ids[8]!]);
				return new Map(
					[...requested].map((id) => [
						id,
						{
							name: id === ids[1] ? "another_tool" : "read_file",
							output:
								"Created At: 2026-11-29T20:37:03-07:00\nCompleted At: 2026-11-29T20:37:03-07:00\n" +
								(id === ids[7] ? "other" : text),
							media: [{ data, mediaType: "image/png" as const }],
						},
					]),
				);
			},
		);
		expect(calls).toBe(1);
		const recovered = (await readFile(stage, "utf8"))
			.trimEnd()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(recovered.slice(1, -1)).toEqual(rows.slice(1, -1));
		expect(recovered.at(-1).text).toBe("");
		expect(recovered.at(-1).acpImages).toEqual(recovered[0].acpImages);
		const { acpImages, ...event } = recovered[0];
		expect(event).toEqual(rows[0]);
		expect(await readAcpMedia(path, acpImages[0])).toEqual(data);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
