import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	childEditDirectory,
	namespacedChild,
	nativeChildEdits,
} from "../src/harnesses/antigravity-child-edits.ts";
import { acpImageDirectory } from "../src/transcripts/acp-images.ts";
import type { TranscriptEvent } from "../src/transcripts/types.ts";

test("exact child receipt survives reload; missing or cross-session index falls back to immutable native events", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-child-edits-"));
	try {
		const log = join(dir, "root.jsonl"),
			root = randomUUID(),
			a = randomUUID(),
			b = randomUUID(),
			call = randomUUID();
		const native = (child: string): TranscriptEvent => ({
			id: `${child}#42`,
			ts: 0,
			text: "Edited file",
			kind: "tool_result",
			role: "tool",
			tool: { name: "edit_file", callId: call, isError: false },
		});
		const receipts = [a, b].map(
			(child) =>
				`${JSON.stringify({
					...native(child),
					sidechain: child,
					tool: {
						...native(child).tool,
						callId: `${child}:${call}`,
						detail: { edits: [{ path: child, status: "modified" }] },
					},
				})}\n`,
		);
		await writeFile(log, receipts.join(""));
		const index = async (child: string, offset: number, length: number) => {
			const folder = childEditDirectory(log, child);
			await mkdir(folder, { recursive: true });
			await writeFile(join(folder, call), `${offset}:${length}`);
		};
		const size = receipts.map((v) => Buffer.byteLength(v));
		await index(a, 0, size[0]!);
		await index(b, size[0]!, size[1]!);
		const read = async (child: string, record: TranscriptEvent) => {
			const source = nativeChildEdits(
				{
					kind: "poll",
					fetch: async () => ({ events: [record], cursor: null }),
				},
				log,
				root,
				child,
			);
			return (await source.fetch(null)).events[0]?.tool?.detail?.edits?.[0]
				?.path;
		};
		const original = native(a);
		expect(await read(a, original)).toBe(a);
		expect(original.tool?.detail).toBeUndefined();
		expect(await read(b, native(b))).toBe(b);
		expect(await read(a, native(b))).toBeUndefined();
		expect(
			await read(a, {
				...original,
				tool: { ...original.tool!, isError: true },
			}),
		).toBeUndefined();
		await index(a, size[0]!, size[1]!);
		expect(await read(a, original)).toBeUndefined();
		await rm(acpImageDirectory(log), { recursive: true });
		expect(await read(b, native(b))).toBeUndefined();
		await rm(log);
		expect(await read(a, original)).toBeUndefined();
		expect(namespacedChild(root, call)).toBeUndefined();
		expect(
			namespacedChild(root, `${root.toUpperCase()}:${call}`),
		).toBeUndefined();
	} finally {
		await rm(dir, { force: true, recursive: true });
	}
});
