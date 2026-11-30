import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	ChildHistoryWindows,
	type ChildPage,
	childChanges,
} from "../src/service/child-changes.ts";
import type { TranscriptEvent } from "../src/transcripts/types.ts";
import { agentRecord } from "./subagent-fixtures.ts";

test("child changes page forward without skipping results separated from older calls", async () => {
	const cwd = await mkdtemp(join(tmpdir(), "pulsar-changes-pages-"));
	try {
		execFileSync("git", ["init", "-q", cwd]);
		const agent = agentRecord({ id: "claude:parent/sub:writer", cwd });
		const result = (key: string, failed: boolean): TranscriptEvent => ({
			id: `result-${key}`,
			kind: "tool_result",
			role: "tool",
			text: "created",
			ts: 3,
			tool: { name: "tool", callId: key, isError: failed },
		});
		const call = (key: string): TranscriptEvent => ({
			id: `call-${key}`,
			kind: "tool_call",
			role: "tool",
			text: "Write",
			ts: 1,
			tool: {
				name: "Write",
				callId: key,
				input: { file_path: key, content: `${key}-bytes` },
			},
		});
		const visited: number[] = [];
		const page: ChildPage = async (id, cursor) => {
			expect(id).toBe(agent.id);
			const n = Number(cursor ?? 0);
			visited.push(n);
			return {
				available: true,
				cursor: n >= 32 ? null : String(n + 1),
				events:
					n === 0
						? [result("yes", false), result("no", true)]
						: n === 32
							? [call("yes"), call("no")]
							: [],
			};
		};
		for (let restart = 0; restart < 2; restart++) {
			const windows = new ChildHistoryWindows();
			let cursor: string | undefined;
			visited.length = 0;
			for (let step = 0; step < 5; step++) {
				const { summary, diff } = await childChanges(
					agent,
					"worktree",
					"user",
					page,
					windows,
					"child-source",
					cursor,
					"yes",
				);
				expect(summary.cursor).toBe(cursor);
				if (step === 4) {
					expect(summary.files.map((f) => f.path)).toEqual(["yes"]);
					expect(diff?.patch).toContain("+yes-bytes");
					expect(summary.nextCursor).toBeUndefined();
				} else {
					expect(summary.files).toEqual([]);
					expect(summary.nextCursor).toBeTruthy();
					expect(summary.nextCursor).not.toBe(cursor);
				}
				cursor = summary.nextCursor;
			}
			expect(visited).toEqual(Array.from({ length: 33 }, (_, i) => i));
		}
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});
