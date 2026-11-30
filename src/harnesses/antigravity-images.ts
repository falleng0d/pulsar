import { createHash } from "node:crypto";
import { acpPdfName, isAcpPdf } from "../transcripts/acp-images.ts";
import { sniffImage } from "../transcripts/image-type.ts";
import { obj, parseArgs } from "../transcripts/summary.ts";
import {
	DOCUMENT_MAX_BYTES,
	IMAGE_MAX_BYTES,
	type MediaType,
} from "../transcripts/types.ts";
import {
	message,
	repeated,
	utf8,
	type WireFields,
} from "./antigravity-proto.ts";

const MAX_IMAGES = 32;

function inlineMedia<T extends MediaType>(
	payload: Uint8Array | number | undefined,
	field: number,
	identify: (bytes: Uint8Array, mime: string) => T | null,
) {
	return repeated(payload, field, MAX_IMAGES).flatMap((raw, ordinal) => {
		try {
			const media = message(raw);
			const bytes = media.get(2);
			if (!(bytes instanceof Uint8Array)) return [];
			const mime = utf8(media.get(1));
			const mediaType = identify(bytes, mime);
			if (!mediaType || mediaType !== mime) return [];
			return [{ bytes, mediaType, ordinal }];
		} catch {
			return [];
		}
	});
}

function rasterType(bytes: Uint8Array) {
	return bytes.length <= IMAGE_MAX_BYTES ? sniffImage(bytes) : null;
}

// UserInput.media (19.9) contains an inline MIME (1) and bytes (2).
// The adjacent provider filesystem path is never used.
export function antigravityImages(payload: Uint8Array | number | undefined) {
	return inlineMedia(payload, 9, rasterType);
}

/** Only a successful named tool's public ToolResult (140.2.4) supplies media. */
export function antigravityToolMedia(
	root: WireFields,
): Array<{
	bytes: Uint8Array;
	mediaType: MediaType;
	ordinal: number;
	name?: string;
}> {
	if (root.get(4) !== 3) return [];
	const descriptor = message(message(root.get(5)).get(4));
	if (!utf8(descriptor.get(1)) || !utf8(descriptor.get(2))) return [];
	const result = message(root.get(140)).get(2);
	const media = inlineMedia(result, 4, (bytes, mime) => {
		if (mime !== "application/pdf") return rasterType(bytes);
		if (bytes.length > DOCUMENT_MAX_BYTES) return null;
		const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
		return isAcpPdf(data) ? "application/pdf" : null;
	});
	const args = descriptor.get(3);
	if (
		media.length === 1 &&
		media[0]?.mediaType === "application/pdf" &&
		utf8(descriptor.get(2)) === "read_file" &&
		args instanceof Uint8Array &&
		args.length <= 8192
	) {
		const path = obj(parseArgs(utf8(args)))?.Path;
		const name =
			typeof path === "string"
				? acpPdfName(path.split(/[/\\]/).at(-1))
				: undefined;
		if (name) return [{ ...media[0], name }];
	}
	return media;
}

export function antigravityImageRef<T extends MediaType>(
	eventId: string,
	image: { bytes: Uint8Array; mediaType: T; ordinal: number; name?: string },
) {
	const digest = createHash("sha256").update(image.bytes).digest("hex");
	const kind = image.mediaType === "application/pdf" ? "doc" : "img";
	return {
		id: `${eventId}#${kind}${image.ordinal}-${digest}`,
		mediaType: image.mediaType,
		bytes: image.bytes.length,
		...(image.name && { name: image.name }),
		url: "",
	};
}

export function antigravityImageSelector(session: string, id: string) {
	if (!id.startsWith(`${session}#`)) return null;
	const match = /^(\d{1,15})#(?:img|doc)(\d{1,2})-[a-f0-9]{64}$/.exec(
		id.slice(session.length + 1),
	);
	if (!match || Number(match[2]) >= MAX_IMAGES) return null;
	return { step: Number(match[1]), ordinal: Number(match[2]) };
}
