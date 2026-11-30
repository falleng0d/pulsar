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
import { acpContentText } from "../src/harnesses/acp-content.ts";
import { AcpMediaWriter } from "../src/harnesses/acp-media.ts";
import { acpTranscript } from "../src/harnesses/acp-transcript.ts";
import {
	acpImageDirectory,
	readAcpMedia,
} from "../src/transcripts/acp-images.ts";
import { newParseState } from "../src/transcripts/types.ts";
import { JPEG_BASE64, PNG_BASE64 } from "./fixtures/acp-image-samples.ts";
import { SAMPLE_PDF } from "./fixtures/sample-pdf.ts";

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
		expect(await readAcpMedia(transcript, ref)).toEqual(
			Buffer.from(PNG_BASE64, "base64"),
		);
		for (const invalid of [
			{ ...ref, scope: "../elsewhere" },
			{ ...ref, digest: "../../other" },
			{ ...ref, bytes: length + 1 },
		])
			expect(await readAcpMedia(transcript, invalid)).toBeNull();
		expect(await readAcpMedia(join(dir, "other.jsonl"), ref)).toBeNull();
		const path = join(files, ref.digest);
		const other = join(dir, "other-file");
		writeFileSync(other, Buffer.from(PNG_BASE64, "base64"));
		rmSync(path);
		symlinkSync(other, path);
		expect(await readAcpMedia(transcript, ref)).toBeNull();
		rmSync(path);
		writeFileSync(path, Buffer.alloc(length));
		expect(await readAcpMedia(transcript, ref)).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("embedded PDFs are digest-bound, share the archive budget and expose only safe filenames", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-acp-pdf-"));
	try {
		const transcript = join(dir, "root.jsonl");
		const bytes = Buffer.from(SAMPLE_PDF);
		const uri = "file:///private/drafts/Review%20notes.pdf?token=secret#local";
		const block = (uri: string, blob = bytes.toString("base64")) => ({
			type: "resource" as const,
			resource: { mimeType: "application/pdf", uri, blob },
		});
		const writer = new AcpMediaWriter(transcript, undefined, bytes.length);
		const ref = writer.save(block(uri))!;
		expect(ref).toMatchObject({
			mediaType: "application/pdf",
			name: "Review notes.pdf",
			bytes: bytes.length,
		});
		expect(await readAcpMedia(transcript, ref)).toEqual(bytes);
		expect(await readAcpMedia(join(dir, "child.jsonl"), ref)).toBeNull();
		expect(
			await readAcpMedia(transcript, { ...ref, name: "../review.pdf" }),
		).toBeNull();
		expect(
			writer.save({ type: "image", data: PNG_BASE64, mimeType: "image/png" }),
		).toBeNull();
		expect(writer.save(block(uri, PNG_BASE64))).toBeNull();
		expect(
			writer.save(block(uri, bytes.subarray(0, -12).toString("base64"))),
		).toBeNull();
		expect(
			writer.save({
				type: "resource_link",
				uri,
				name: "Review notes.pdf",
				mimeType: "application/pdf",
			}),
		).toBeNull();
		for (const name of [
			"..%2Fprivate.pdf",
			"abc%0Adef.pdf",
			"abc%E2%80%AEdef.pdf",
			"random.png",
		]) {
			const safe = writer.save(block(`https://example.invalid/${name}`));
			expect(safe?.digest).toBe(ref.digest);
			expect(safe?.name).toBeUndefined();
		}
		const state = newParseState();
		const [event] = acpTranscript.parse(
			JSON.stringify({ id: "report", text: "Review", acpImages: [ref] }),
			state,
		);
		expect(event?.documents?.[0]).toMatchObject({
			id: `report#doc0-${ref.digest}`,
			name: ref.name,
			bytes: ref.bytes,
		});
		expect(event?.images).toBeUndefined();
		expect(state.images.get(event!.documents![0]!.id)?.at).toEqual([
			"acpImages",
			0,
		]);
		for (const privateText of [
			uri,
			"secret",
			bytes.toString("base64"),
			"acpImages",
		])
			expect(JSON.stringify(event)).not.toContain(privateText);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("typed inline PDF links use archive ownership and never expose their encoded URI", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-acp-pdf-link-"));
	try {
		const transcript = join(dir, "root.jsonl");
		const bytes = Buffer.from(SAMPLE_PDF);
		const blob = bytes.toString("base64");
		const link = {
			type: "resource_link",
			uri: `data:application/pdf;base64,${blob}`,
			name: "Field guide.pdf",
		} as const;
		const writer = new AcpMediaWriter(transcript, "replay", bytes.length);
		const ref = writer.save(link)!;
		expect(ref).toMatchObject({
			mediaType: "application/pdf",
			name: link.name,
			bytes: bytes.length,
		});
		expect(await readAcpMedia(transcript, ref)).toEqual(bytes);
		expect(await readAcpMedia(join(dir, "other.jsonl"), ref)).toBeNull();
		expect(acpContentText(link)).toBe("[document]");
		expect(acpContentText({ type: "text", text: link.uri })).toBe(link.uri);
		expect(
			writer.save({ ...link, uri: `DATA:APPLICATION/PDF;BASE64,${blob}` }),
		).toEqual(ref);
		expect(
			writer.save({ ...link, name: "../elsewhere.pdf" })?.name,
		).toBeUndefined();
		expect(writer.save({ ...link, mimeType: "image/png" })).toBeNull();
		expect(
			acpContentText({ ...link, mimeType: "image/png", name: link.uri }),
		).toBe("[resource]");
		expect(
			writer.save({
				...link,
				uri: `data:application/pdf;base64,${PNG_BASE64}`,
			}),
		).toBeNull();
		expect(
			writer.save({ ...link, uri: "https://example.invalid/report.pdf" }),
		).toBeNull();
		const overBudget = new AcpMediaWriter(
			join(dir, "limited.jsonl"),
			undefined,
			bytes.length - 1,
		);
		expect(overBudget.save(link)).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("typed raster resources and data links require matching inline bytes and MIME", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-acp-inline-raster-"));
	try {
		const transcript = join(dir, "root.jsonl");
		const bytes = Buffer.from(PNG_BASE64, "base64");
		const writer = new AcpMediaWriter(transcript, "replay", bytes.length);
		const resource = {
			type: "resource",
			resource: {
				uri: "file:///fixture.png",
				mimeType: "image/png",
				blob: PNG_BASE64,
			},
		} as const;
		const link = {
			type: "resource_link",
			uri: `data:image/png;base64,${PNG_BASE64}`,
			name: "fixture.png",
		} as const;
		const ref = writer.save(resource)!;
		expect(ref).toMatchObject({ bytes: bytes.length, mediaType: "image/png" });
		expect(acpContentText(resource)).toBe("[image]");
		expect(acpContentText(link)).toBe("[image]");
		expect(writer.save(link)).toEqual(ref);
		expect(await readAcpMedia(transcript, ref)).toEqual(bytes);
		expect(await readAcpMedia(join(dir, "other.jsonl"), ref)).toBeNull();
		expect(writer.save({ ...link, mimeType: "image/jpeg" })).toBeNull();
		expect(
			writer.save({ ...link, uri: `data:image/jpeg;base64,${PNG_BASE64}` }),
		).toBeNull();
		expect(
			writer.save({ ...link, uri: `data:image/svg+xml;base64,${PNG_BASE64}` }),
		).toBeNull();
		expect(writer.save({ ...link, uri: "file:///fixture.png" })).toBeNull();
		expect(
			writer.save({
				...resource,
				resource: { ...resource.resource, mimeType: "image/jpeg" },
			}),
		).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
