import type { ContentBlock } from "@agentclientprotocol/sdk";

import { dataUrl } from "../transcripts/summary.ts";

type KimiPromptBlock =
	| { type: "text"; text: string }
	| {
			type: "image";
			source: { kind: "base64"; media_type: string; data: string };
	  };

/** Convert verified prompt blocks produced by acpPrompt for the selected KAP agent. */
export function kimiKapContent(content: ContentBlock[]): KimiPromptBlock[] {
	return content.map((block) => {
		if (block.type === "text") return { type: "text", text: block.text };
		if (block.type === "image")
			return {
				type: "image",
				source: {
					kind: "base64",
					media_type: block.mimeType,
					data: block.data,
				},
			};
		throw new Error(`Kimi prompt content is unsupported: ${block.type}`);
	});
}

/** Inline bytes attested by the addressed agent's KAP user-message record. */
export function kimiKapImages(attachments: unknown): ContentBlock[] {
	if (!Array.isArray(attachments)) return [];
	const images: ContentBlock[] = [];
	for (const a of attachments.slice(0, 32)) {
		if (a?.kind !== "image" || typeof a.url !== "string") continue;
		const info = dataUrl(a.url);
		if (info && info.mediaType === a.media_type)
			images.push({
				type: "image",
				mimeType: info.mediaType,
				data: a.url.slice(info.start),
			});
	}
	return images;
}
