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

test("typed ACP diffs survive status-only completion and obey field replacement", () => {
	const snapshot = {
		type: "diff" as const,
		path: "file.ts",
		oldText: "a\nb\n",
		newText: "a\nc\n",
	};
	for (const child of [false, true]) {
		const t = new AcpToolResults(1000);
		const base = {
			toolCallId: "same-id",
			sessionUpdate: "tool_call_update" as const,
		};
		const [first] = t.apply(
			{
				sessionUpdate: "tool_call",
				toolCallId: base.toolCallId,
				title: "Repair file",
				kind: "edit",
				status: "in_progress",
				content: [snapshot],
			},
			"fixture",
			child,
		);
		expect(first?.tool).toMatchObject({
			name: "Repair file",
			title: "Repair file",
			protocolKind: "edit",
		});
		expect(first?.tool?.detail?.edits).toBeUndefined();
		const complete = t
			.apply({ ...base, status: "completed" }, "fixture", child)
			.at(-1)!;
		expect(complete.tool?.detail?.edits).toEqual([
			{
				path: "file.ts",
				status: "modified",
				patch: "@@ -1,2 +1,2 @@\n a\n-b\n+c\n",
			},
		]);
		const changed = (
			kind: "edit" | "delete" | "read",
			oldText?: string | null,
			newText: string | null = "",
		) => {
			const result = t.apply(
				{
					sessionUpdate: "tool_call",
					toolCallId: "sample",
					kind,
					title: "Provider label",
					content: [
						{ type: "diff", path: "file", oldText, newText: newText as string },
					],
					status: "completed",
				},
				"fixture",
				child,
			);
			return result.at(-1)?.tool?.detail?.edits;
		};
		expect(changed("edit", undefined, "new\n")).toEqual([
			{ path: "file", status: "added", patch: "@@ -0,0 +1,1 @@\n+new\n" },
		]);
		expect(changed("edit", null, "")).toEqual([
			{ path: "file", status: "added" },
		]);
		expect(changed("edit", "old\n", "")?.[0]?.status).toBe("modified");
		expect(changed("delete", "old\n", null)).toEqual([
			{ path: "file", status: "deleted", patch: "@@ -1,1 +0,0 @@\n-old\n" },
		]);
		expect(changed("delete", "old\n", "")?.[0]?.status).toBe("deleted");
		expect(changed("edit", "same", "same")).toEqual([]);
		expect(changed("read", "before", "after")).toBeUndefined();
		for (const status of ["completed", "failed"] as const) {
			t.apply({ ...base, kind: "edit", content: [snapshot] }, "fixture", child);
			if (status === "completed")
				t.apply({ ...base, content: [] }, "fixture", child);
			expect(
				t.apply({ ...base, status }, "fixture", child).at(-1)?.tool?.detail
					?.edits,
			).toBeUndefined();
		}
	}
});

test("distinct long provider IDs cannot pair an edit with a neighboring completion", () => {
	const t = new AcpToolResults(4096),
		first = `${"q".repeat(500)}A`,
		second = `${"q".repeat(500)}B`;
	for (const [id, path] of [
		[first, "one"],
		[second, "two"],
	] as const) {
		t.apply(
			{
				sessionUpdate: "tool_call",
				toolCallId: id,
				title: "Vendor tool",
				kind: "edit",
				content: [{ type: "diff", path, oldText: "before", newText: "after" }],
			},
			"fixture",
		);
	}
	for (const [id, path] of [
		[second, "two"],
		[first, "one"],
	] as const) {
		expect(
			t
				.apply(
					{
						sessionUpdate: "tool_call_update",
						toolCallId: id,
						status: "completed",
					},
					"fixture",
				)
				.at(-1)?.tool?.detail?.edits?.[0]?.path,
		).toBe(path);
	}
});

test("ACP null input and output patches preserve the recorded operation and result", () => {
	const tools = new AcpToolResults(1000);
	const scope = Symbol();
	const other = Symbol();
	const input = { path: "fixture.txt" };
	tools.apply(
		{
			sessionUpdate: "tool_call",
			toolCallId: "read",
			title: "Read fixture",
			kind: "read",
			rawInput: input,
			rawOutput: "fixture text",
		},
		"fixture",
		false,
		scope,
	);
	tools.apply(
		{ sessionUpdate: "tool_call_update", toolCallId: "read", rawInput: null },
		"fixture",
		false,
		scope,
	);
	expect(tools.permissionInput("read", other)).toBeUndefined();
	expect(tools.permissionInput("read", scope)).toMatchObject({
		input,
		kind: "read",
	});
	expect(
		tools.apply(
			{
				sessionUpdate: "tool_call_update",
				toolCallId: "read",
				status: "completed",
				rawOutput: null,
			},
			"fixture",
			false,
			scope,
		),
	).toMatchObject([{ kind: "tool_result", text: "fixture text" }]);
});
