import type { ContentBlock } from "@agentclientprotocol/sdk";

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
