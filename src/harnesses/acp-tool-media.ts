import type { ContentBlock, SessionUpdate } from "@agentclientprotocol/sdk";
import { isAcpPdf } from "../transcripts/acp-images.ts";
import { DOCUMENT_MAX_BYTES } from "../transcripts/types.ts";

const MAX_ENCODED = Math.ceil(DOCUMENT_MAX_BYTES / 3) * 4;

// Some MCP clients serialize Pydantic objects into text before forwarding the
// result. Match the complete emitted records, including field order and MIME.
const BLOB_RESOURCE =
	/^type='resource' resource=BlobResourceContents\(uri=AnyUrl\('([^'\\\r\n]{1,4096})'\), mimeType='application\/pdf', meta=None, blob='([A-Za-z0-9+/]+={0,2})'\) annotations=None meta=None(?![\s\S])/;
const DATA_LINK =
	/^name=(?:'([^'\\\r\n]{1,255})'|"([^"\\\r\n]{1,255})") title=None uri=AnyUrl\('data:application\/pdf;base64,([A-Za-z0-9+/]+={0,2})'\) description=None mimeType='application\/pdf' size=None icons=None annotations=None meta=None type='resource_link'(?![\s\S])/;

function pdfBlock(text: string): ContentBlock | null {
	if (text.length > MAX_ENCODED + 4500) return null;
	const resource = BLOB_RESOURCE.exec(text);
	const link = resource ? null : DATA_LINK.exec(text);
	const blob = resource?.[2] ?? link?.[3];
	if (!blob || blob.length % 4 !== 0 || blob.length > MAX_ENCODED) return null;
	const padding = blob.endsWith("==") ? 2 : blob.endsWith("=") ? 1 : 0;
	if ((blob.length / 4) * 3 - padding > DOCUMENT_MAX_BYTES) return null;
	// Check the header and EOF without allocating another document-sized buffer.
	const edges = Buffer.concat([
		Buffer.from(blob.slice(0, 24), "base64"),
		Buffer.from(blob.slice(-1368), "base64"),
	]);
	if (!isAcpPdf(edges)) return null;
	return {
		type: "resource",
		resource: {
			mimeType: "application/pdf",
			uri:
				resource?.[1] ??
				`file:///${encodeURIComponent(Buffer.from(link?.[1] ?? link?.[2] ?? "document.pdf").toString("utf8"))}`,
			blob,
		},
	};
}

/** Restore inline PDF blocks from known MCP tool results. Never resolves a URI. */
export function normalizeAcpToolMedia(update: SessionUpdate): SessionUpdate {
	if (
		(update.sessionUpdate !== "tool_call" &&
			update.sessionUpdate !== "tool_call_update") ||
		!update.content
	)
		return update;
	let changed = false;
	const content = update.content.map((item) => {
		if (
			item.type !== "content" ||
			item.content?.type !== "text" ||
			typeof item.content.text !== "string"
		)
			return item;
		const block = pdfBlock(item.content.text);
		if (!block) return item;
		changed = true;
		return { ...item, content: block };
	});
	return changed ? { ...update, content } : update;
}
