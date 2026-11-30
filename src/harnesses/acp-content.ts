import type { ContentBlock, SessionUpdate } from "@agentclientprotocol/sdk";

const PDF_DATA_PREFIX = "data:application/pdf;base64,";

/** Only inline bytes are eligible. External URIs never supply file content. */
export function acpMediaPayload(block: ContentBlock): string | undefined {
	if (block.type === "image" && typeof block.data === "string")
		return block.data;
	if (
		block.type === "resource" &&
		block.resource.mimeType === "application/pdf" &&
		"blob" in block.resource &&
		typeof block.resource.blob === "string"
	)
		return block.resource.blob;
	if (
		block.type === "resource_link" &&
		(block.mimeType == null ||
			(typeof block.mimeType === "string" &&
				block.mimeType.toLowerCase() === "application/pdf")) &&
		typeof block.uri === "string" &&
		block.uri.slice(0, PDF_DATA_PREFIX.length).toLowerCase() === PDF_DATA_PREFIX
	)
		return block.uri.slice(PDF_DATA_PREFIX.length);
	return undefined;
}

/** Text shown for ACP content in messages, peer traffic and tool results. */
export function acpContentText(block: ContentBlock): string {
	switch (block.type) {
		case "text":
			return block.text;
		case "image":
		case "audio":
			return `[${block.type}]`;
		case "resource":
			if (acpMediaPayload(block) !== undefined) return "[document]";
			if ("text" in block.resource) return block.resource.text;
			return /^data:/i.test(block.resource.uri)
				? "[resource]"
				: block.resource.uri;
		case "resource_link":
			if (acpMediaPayload(block) !== undefined) return "[document]";
			if (!/^data:/i.test(block.uri)) return block.uri;
			return block.name &&
				block.name.length <= 200 &&
				!/data:/i.test(block.name)
				? block.name
				: "[resource]";
	}
}

/** Text chunks join verbatim. Each attachment occupies its own paragraph. */
export function acpMessageChunk(block: ContentBlock): string {
	const text = acpContentText(block);
	return block.type === "text" || !text ? text : `\n\n${text}\n\n`;
}

/** Keep the same visible content in replay without buffering encoded media. */
export function acpTranscriptUpdate(
	update: SessionUpdate,
	retainMedia?: (encoded: string) => boolean,
): SessionUpdate {
	const content = (block: ContentBlock, chunk = false): ContentBlock => {
		const payload = acpMediaPayload(block);
		if (payload !== undefined && retainMedia?.(payload)) return block;
		return {
			type: "text",
			text: chunk ? acpMessageChunk(block) : acpContentText(block),
		};
	};
	switch (update.sessionUpdate) {
		case "agent_message_chunk":
		case "agent_thought_chunk":
		case "user_message_chunk":
		case "session_message_chunk":
			return {
				...update,
				content: content(update.content, true),
			};
		case "session_message":
			if (!update.content) return update;
			return {
				...update,
				content: update.content.map((block) => content(block)),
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
								content: content(item.content),
							}
						: item,
				),
			};
		default:
			return update;
	}
}
