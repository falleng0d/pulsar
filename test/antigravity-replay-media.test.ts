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
		const good = "m_aaaaaaaa",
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
