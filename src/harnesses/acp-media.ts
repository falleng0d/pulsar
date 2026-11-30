import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import {
	type AcpImageRef,
	acpImageDirectory,
} from "../transcripts/acp-images.ts";
import { sniffImage } from "../transcripts/image-type.ts";
import { IMAGE_MAX_BYTES, type ImageType } from "../transcripts/types.ts";

export type { AcpImageRef } from "../transcripts/acp-images.ts";

const MAX_FILES = 256;
const MAX_MEDIA_BYTES = 32 * 1024 * 1024;

/** Each archive owns its own bytes. Provider strings never name a local file. */
export class AcpMediaWriter {
	private readonly directory: string;
	private bytes = 0;
	private readonly digests = new Set<string>();
	private initialized = false;
	private created = false;

	private readonly scope?: string;
	private readonly limit: number;
	constructor(transcript: string, stage?: "replay", limit = MAX_MEDIA_BYTES) {
		this.scope =
			stage === "replay" ? randomUUID().replaceAll("-", "") : undefined;
		this.limit = limit;
		this.directory = acpImageDirectory(transcript, this.scope);
	}

	private initialize() {
		try {
			mkdirSync(this.directory, { mode: 0o700 });
			this.created = true;
		} catch (error) {
			if (
				(error as NodeJS.ErrnoException).code !== "EEXIST" ||
				this.scope ||
				!lstatSync(this.directory).isDirectory()
			)
				throw error;
			for (const file of readdirSync(this.directory)) {
				if (this.digests.size >= MAX_FILES || this.bytes >= this.limit) break;
				if (!/^[a-f0-9]{64}$/.test(file)) continue;
				const st = lstatSync(join(this.directory, file));
				if (!st.isFile()) continue;
				this.digests.add(file);
				this.bytes += st.size;
			}
		}
		this.initialized = true;
	}

	save(block: ContentBlock): AcpImageRef | null {
		if (
			block.type !== "image" ||
			typeof block.data !== "string" ||
			block.data.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4
		)
			return null;
		const mediaType = sniffImage(
			Buffer.from(block.data.slice(0, 24), "base64"),
		);
		if (
			!mediaType ||
			!(
				mediaType === block.mimeType ||
				(mediaType === "image/jpeg" && block.mimeType === "image/jpg")
			) ||
			block.data.length % 4 === 1 ||
			!/^[A-Za-z0-9+/]+={0,2}$/.test(block.data)
		)
			return null;
		return this.saveBytes(Buffer.from(block.data, "base64"), mediaType);
	}

	saveBytes(data: Buffer, mediaType: ImageType): AcpImageRef | null {
		if (sniffImage(data) !== mediaType) return null;
		if (!data.length || data.length > IMAGE_MAX_BYTES) return null;
		const digest = createHash("sha256").update(data).digest("hex");
		try {
			if (!this.initialized) this.initialize();
			if (!this.digests.has(digest)) {
				if (
					this.digests.size >= MAX_FILES ||
					this.bytes + data.length > this.limit
				)
					return null;
				const path = join(this.directory, digest);
				const fd = openSync(path, "wx", 0o600);
				try {
					writeFileSync(fd, data);
				} catch (error) {
					rmSync(path, { force: true });
					throw error;
				} finally {
					closeSync(fd);
				}
				this.digests.add(digest);
				this.bytes += data.length;
			}
			return {
				digest,
				mediaType,
				bytes: data.length,
				...(this.scope && { scope: this.scope }),
			};
		} catch {
			return null;
		}
	}

	discardStage() {
		if (this.scope && this.created)
			rmSync(this.directory, { recursive: true, force: true });
	}
}
