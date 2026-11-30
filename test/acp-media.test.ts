import { expect, test } from "bun:test";
import {
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpMediaWriter } from "../src/harnesses/acp-media.ts";
import {
	acpImageDirectory,
	readAcpImage,
} from "../src/transcripts/acp-images.ts";
import { JPEG_BASE64, PNG_BASE64 } from "./fixtures/acp-image-samples.ts";

test("ACP image storage checks type, scope, byte limits and integrity after reopen", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-acp-image-"));
	try {
		const transcript = join(dir, "root.jsonl");
		const png = {
			type: "image",
			mimeType: "image/png",
			data: PNG_BASE64,
		} as const;
		const jpg = {
			type: "image",
			mimeType: "image/jpeg",
			data: JPEG_BASE64,
		} as const;
		const length = Buffer.from(PNG_BASE64, "base64").length;
		const writer = new AcpMediaWriter(transcript, undefined, length);
		expect(
			writer.save({ ...png, data: "file:///private/image.png" }),
		).toBeNull();
		expect(writer.save({ ...png, mimeType: "image/jpeg" })).toBeNull();
		expect(
			writer.save({ ...png, data: `${PNG_BASE64}bad-padding` }),
		).toBeNull();
		expect(
			writer.save({
				type: "resource_link",
				uri: "file:///private/image.png",
				name: "preview",
			}),
		).toBeNull();
		const ref = writer.save(png)!;
		expect(ref).toMatchObject({ mediaType: "image/png", bytes: length });
		const reopened = new AcpMediaWriter(transcript, undefined, length);
		expect(reopened.save(png)).toEqual(ref);
		expect(reopened.save(jpg)).toBeNull();
		const files = acpImageDirectory(transcript);
		expect(readdirSync(files)).toEqual([ref.digest]);
		expect(await readAcpImage(transcript, ref)).toEqual(
			Buffer.from(PNG_BASE64, "base64"),
		);
		for (const invalid of [
			{ ...ref, scope: "../elsewhere" },
			{ ...ref, digest: "../../other" },
			{ ...ref, bytes: length + 1 },
		])
			expect(await readAcpImage(transcript, invalid)).toBeNull();
		expect(await readAcpImage(join(dir, "other.jsonl"), ref)).toBeNull();
		const path = join(files, ref.digest);
		const other = join(dir, "other-file");
		writeFileSync(other, Buffer.from(PNG_BASE64, "base64"));
		rmSync(path);
		symlinkSync(other, path);
		expect(await readAcpImage(transcript, ref)).toBeNull();
		rmSync(path);
		writeFileSync(path, Buffer.alloc(length));
		expect(await readAcpImage(transcript, ref)).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
