import type { ContentBlock, SessionUpdate } from "@agentclientprotocol/sdk";

/** Text shown for ACP content in messages, peer traffic and tool results. */
export function acpContentText(block: ContentBlock): string {
	switch (block.type) {
		case "text":
			return block.text;
		case "image":
		case "audio":
			return `[${block.type}]`;
		case "resource":
			if ("text" in block.resource) return block.resource.text;
			return /^data:/i.test(block.resource.uri)
				? "[resource]"
				: block.resource.uri;
		case "resource_link":
			return /^data:/i.test(block.uri) ? block.name || "[resource]" : block.uri;
	}
}

/** Text chunks join verbatim. Each attachment occupies its own paragraph. */
export function acpMessageChunk(block: ContentBlock): string {
	const text = acpContentText(block);
	return block.type === "text" || !text ? text : `\n\n${text}\n\n`;
}

/** Keep the same visible content in replay without buffering encoded media. */
export function acpTranscriptUpdate(update: SessionUpdate): SessionUpdate {
	switch (update.sessionUpdate) {
		case "agent_message_chunk":
		case "agent_thought_chunk":
		case "user_message_chunk":
		case "session_message_chunk":
			return {
				...update,
				content: { type: "text", text: acpMessageChunk(update.content) },
			};
		case "session_message":
			if (!update.content) return update;
			return {
				...update,
				content: update.content.map((block) => ({
					type: "text",
					text: acpContentText(block),
				})),
			};
		case "tool_call":
		case "tool_call_update":
			if (!update.content) return update;
			return {
				...update,
				content: update.content.map((item) =>
					item.type === "content"
						? {
								type: "content",
								content: { type: "text", text: acpContentText(item.content) },
							}
						: item,
				),
			};
		default:
			return update;
	}
}
