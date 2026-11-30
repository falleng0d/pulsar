import { expect, test } from "bun:test";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { normalizeAcpToolMedia } from "../src/harnesses/acp-tool-media.ts";
import { PNG_BASE64 } from "./fixtures/acp-image-samples.ts";
import { SAMPLE_PDF } from "./fixtures/sample-pdf.ts";

const blob = Buffer.from(SAMPLE_PDF).toString("base64");
const uri = "file:///fixture-mcp.pdf";
const resource = `type='resource' resource=BlobResourceContents(uri=AnyUrl('${uri}'), mimeType='application/pdf', meta=None, blob='${blob}') annotations=None meta=None`;
const url = `data:application/pdf;base64,${blob}`;
const link = `name='fixture data PDF' title=None uri=AnyUrl('${url}') description=None mimeType='application/pdf' size=None icons=None annotations=None meta=None type='resource_link'`;

function toolResult(
	...texts: string[]
): Extract<SessionUpdate, { sessionUpdate: "tool_call_update" }> {
	return {
		sessionUpdate: "tool_call_update",
		toolCallId: "fixture",
		status: "completed",
		content: texts.map((text) => ({
			type: "content",
			content: { type: "text", text },
		})),
	};
}

test("restores exact Python MCP PDF resource and data link tool results", () => {
	const update = normalizeAcpToolMedia(toolResult("Summary", resource, link));
	expect(update).toEqual({
		...toolResult(),
		content: [
			{ type: "content", content: { type: "text", text: "Summary" } },
			{
				type: "content",
				content: {
					type: "resource",
					resource: { uri, blob, mimeType: "application/pdf" },
				},
			},
			{
				type: "content",
				content: {
					type: "resource",
					resource: {
						uri: "file:///fixture%20data%20PDF",
						blob,
						mimeType: "application/pdf",
					},
				},
			},
		],
	});
});

test("preserves prose, code, invalid PDFs, and URI-only tool results", () => {
	const lookalikes = toolResult(
		`Returned record: ${resource}`,
		`\`\`\`python\n${resource}\n\`\`\``,
		`${link}\n`,
		resource.replace("mimeType='application/pdf'", "mimeType='image/png'"),
		resource.replace(blob, Buffer.from("Not a PDF").toString("base64")),
		resource.replace(
			blob,
			Buffer.from("%PDF-1.4\ntruncated").toString("base64"),
		),
		link.replace(url, "https://example.test/document.pdf"),
		url,
	);
	expect(normalizeAcpToolMedia(lookalikes)).toBe(lookalikes);
	const nonTool: SessionUpdate = {
		sessionUpdate: "agent_message_chunk",
		content: { type: "text", text: resource },
	};
	expect(normalizeAcpToolMedia(nonTool)).toBe(nonTool);
});

test("restores Crow PNG blob and data-link records with consistent raster declarations", () => {
	const raster = (record: string) =>
		record.replaceAll("application/pdf", "image/png").replace(blob, PNG_BASE64);
	const input = toolResult(raster(resource), raster(link));
	const output = normalizeAcpToolMedia(input);
	expect(output).toMatchObject({
		content: [
			{
				content: {
					type: "resource",
					resource: { mimeType: "image/png", blob: PNG_BASE64 },
				},
			},
			{
				content: {
					type: "resource",
					resource: { mimeType: "image/png", blob: PNG_BASE64 },
				},
			},
		],
	});
	const wrong = toolResult(
		raster(resource).replace("mimeType='image/png'", "mimeType='image/gif'"),
		raster(link).replace("mimeType='image/png'", "mimeType='image/jpeg'"),
		raster(link).replaceAll("image/png", "image/svg+xml"),
		`Shown as text: ${raster(resource)}`,
	);
	expect(normalizeAcpToolMedia(wrong)).toBe(wrong);
});
