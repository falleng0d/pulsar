import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { IMAGE_MAX_BYTES, IMAGE_TYPES, type ImageType } from "./types.ts";

export interface AcpImageRef {
	digest: string;
	mediaType: ImageType;
	bytes: number;
	/** A load attempt owns its staging directory until it publishes the transcript. */
	scope?: string;
}

export function validAcpImageRef(value: unknown): value is AcpImageRef {
	if (!value || typeof value !== "object") return false;
	const ref = value as Partial<AcpImageRef>;
	return (
		typeof ref.digest === "string" &&
		/^[a-f0-9]{64}$/.test(ref.digest) &&
		(ref.scope === undefined ||
			(typeof ref.scope === "string" && /^[a-f0-9]{32}$/.test(ref.scope))) &&
		IMAGE_TYPES.some((type) => type === ref.mediaType) &&
		typeof ref.bytes === "number" &&
		Number.isSafeInteger(ref.bytes) &&
		ref.bytes > 0 &&
		ref.bytes <= IMAGE_MAX_BYTES
	);
}

export function acpImageDirectory(transcript: string, scope?: string): string {
	return scope ? `${transcript}.${scope}.media` : `${transcript}.media`;
}

/** Read only the private content-addressed file named by this transcript row. */
export async function readAcpImage(
	transcript: string,
	value: unknown,
): Promise<Buffer | null> {
	if (!validAcpImageRef(value)) return null;
	const directory = acpImageDirectory(transcript, value.scope);
	try {
		if (!(await lstat(directory)).isDirectory()) return null;
		const file = await open(
			join(directory, value.digest),
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const st = await file.stat();
			if (!st.isFile() || st.size !== value.bytes) return null;
			const data = Buffer.alloc(value.bytes);
			let offset = 0;
			while (offset < data.length) {
				const { bytesRead } = await file.read(
					data,
					offset,
					data.length - offset,
					offset,
				);
				if (!bytesRead) return null;
				offset += bytesRead;
			}
			return createHash("sha256").update(data).digest("hex") === value.digest
				? data
				: null;
		} finally {
			await file.close();
		}
	} catch {
		return null;
	}
}
