import { expect, test } from "bun:test";
import { acpTranscriptUpdate } from "../src/harnesses/acp-content.ts";
import { AcpToolResults } from "../src/harnesses/acp-tool-results.ts";

for (const child of [false, true]) {
	test(`ACP ${child ? "child" : "parent"} updates retain the call identity and late file arguments`, () => {
		const tools = new AcpToolResults(1000);
		const first = tools.apply(
			{
				sessionUpdate: "tool_call",
				toolCallId: "read",
				title: "Reading",
				kind: "read",
				name: "read_file",
				locations: [{ path: "a.ts" }],
			},
			"antigravity",
			child,
		);
		const next = tools.apply(
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "read",
				rawInput: { StartLine: 3, EndLine: 6 },
			},
			"antigravity",
			child,
		);
		expect(first[0]?.tool?.input).toEqual({ path: "a.ts" });
		expect(next[0]).toMatchObject({
			id: first[0]?.id,
			tool: { input: { path: "a.ts", offset: 3, limit: 4 } },
		});
		const result = tools.apply(
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "read",
				status: "completed",
			},
			"antigravity",
			child,
		);
		expect(result).toHaveLength(1);
		expect(result[0]?.tool?.name).toBe("read_file");
	});
}

test("ACP execute results carry output and the numeric exit code on a later status update", () => {
	const tools = new AcpToolResults(1000);
	tools.apply(
		{
			sessionUpdate: "tool_call",
			toolCallId: "s",
			kind: "execute",
			title: "Shell",
			name: "run_command",
			rawInput: { CommandLine: "pwd" },
		},
		"antigravity",
	);
	tools.apply(
		{
			sessionUpdate: "tool_call_update",
			toolCallId: "s",
			rawOutput: { output: "permission denied", exit_code: 1 },
		},
		"antigravity",
	);
	expect(
		tools.apply(
			{ sessionUpdate: "tool_call_update", toolCallId: "s", status: "failed" },
			"antigravity",
		),
	).toMatchObject([
		{
			text: "permission denied",
			tool: { detail: { exitCode: 1 }, isError: true },
		},
	]);
});

test("ACP limits retained arguments and keeps another provider's argument spelling", () => {
	const tools = new AcpToolResults(50, 1);
	const large = tools.apply(
		{
			sessionUpdate: "tool_call",
			toolCallId: "a",
			name: "write_file",
			title: "Write",
			rawInput: { Content: "a".repeat(100) },
		},
		"omp",
	);
	expect(large[0]?.tool).toMatchObject({ truncated: true });
	expect(large[0]?.tool?.input).toBeUndefined();
	const small = tools.apply(
		{
			sessionUpdate: "tool_call",
			toolCallId: "b",
			name: "write_file",
			title: "Write",
			rawInput: { Content: "a" },
		},
		"omp",
	);
	expect(small[0]?.tool?.input).toEqual({ Content: "a" });
	expect(tools.has("a")).toBe(false);
});

test("ACP tool screenshots follow content replacement and survive a status-only completion", () => {
	const tools = new AcpToolResults(100);
	const ref = {
		digest: "1".repeat(64),
		mediaType: "image/png",
		bytes: 20,
	} as const;
	const update = {
		sessionUpdate: "tool_call_update",
		toolCallId: "screen",
	} as const;
	const content = [
		{ type: "content", content: { type: "text", text: "[image]" } },
	] as const;
	const completed = { ...update, status: "completed" } as const;
	for (const replace of [false, true]) {
		tools.apply({ ...update, content: [...content] }, "omp", false, undefined, [
			ref,
		]);
		if (replace) tools.apply({ ...update, content: [] }, "omp");
		const [result] = tools.apply(completed, "omp");
		expect(result?.acpImages).toEqual(replace ? undefined : [ref]);
	}
});

test("setup retains only eligible tool media within its budget", () => {
	const png = {
		type: "image",
		mimeType: "image/png",
		data: "png-bytes",
	} as const;
	const pdf = {
		type: "resource",
		resource: {
			uri: "file:///private/report.pdf",
			mimeType: "application/pdf",
			blob: "pdf-bytes",
		},
	} as const;
	const block = acpTranscriptUpdate(
		{
			sessionUpdate: "tool_call_update",
			toolCallId: "result",
			content: [
				{ type: "content", content: png },
				{ type: "content", content: pdf },
				{
					type: "content",
					content: {
						type: "audio",
						data: "audio-bytes",
						mimeType: "audio/wav",
					},
				},
				{
					type: "content",
					content: {
						type: "resource_link",
						uri: "file:///link-only.pdf",
						name: "report.pdf",
						mimeType: "application/pdf",
					},
				},
			],
		},
		(encoded) => {
			expect(["png-bytes", "pdf-bytes"]).toContain(encoded);
			return encoded === "png-bytes";
		},
	);
	expect(block).toMatchObject({
		content: [
			{ type: "content", content: png },
			{ type: "content", content: { type: "text", text: "[document]" } },
			{ type: "content", content: { type: "text", text: "[audio]" } },
			{
				type: "content",
				content: { type: "text", text: "file:///link-only.pdf" },
			},
		],
	});
	expect(JSON.stringify(block)).not.toContain("pdf-bytes");
	expect(JSON.stringify(block)).not.toContain("/private/");
});
