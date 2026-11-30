import { createHash } from "node:crypto";
import { sniffImage } from "../transcripts/image-type.ts";
import { IMAGE_MAX_BYTES, type TranscriptImage } from "../transcripts/types.ts";
import { message, repeated, utf8 } from "./antigravity-proto.ts";

const MAX_IMAGES = 32;

// UserInput.media (19.9) contains an inline MIME (1) and bytes (2).
// The adjacent provider filesystem path is never used.
export function antigravityImages(payload: Uint8Array | number | undefined) {
	return repeated(payload, 9, MAX_IMAGES).flatMap((raw, ordinal) => {
		try {
			const media = message(raw);
			const bytes = media.get(2);
			if (!(bytes instanceof Uint8Array) || bytes.length > IMAGE_MAX_BYTES)
				return [];
			const mediaType = sniffImage(bytes);
			if (!mediaType || mediaType !== utf8(media.get(1))) return [];
			return [{ bytes, mediaType, ordinal }];
		} catch {
			return [];
		}
	});
}

export function antigravityImageRef(
	eventId: string,
	image: ReturnType<typeof antigravityImages>[number],
): TranscriptImage {
	const digest = createHash("sha256").update(image.bytes).digest("hex");
	return {
		id: `${eventId}#img${image.ordinal}-${digest}`,
		mediaType: image.mediaType,
		bytes: image.bytes.length,
		url: "",
	};
}

export function antigravityImageSelector(session: string, id: string) {
	if (!id.startsWith(`${session}#`)) return null;
	const match = /^(\d{1,15})#img(\d{1,2})-[a-f0-9]{64}$/.exec(
		id.slice(session.length + 1),
	);
	if (!match || Number(match[2]) >= MAX_IMAGES) return null;
	return { step: Number(match[1]), ordinal: Number(match[2]) };
}
