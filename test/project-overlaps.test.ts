import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Lookup } from "../src/service/lookup.ts";
import type { Transcripts } from "../src/service/transcripts.ts";
import type { Views } from "../src/service/views.ts";

test("overlaps distinguish shared paths, linked worktrees, and unrelated repositories", async () => {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pulsar-overlap-")));
	try {
		const repo = join(base, "main"),
			sibling = join(base, "worktree"),
			other = join(base, "clone");
		for (const dir of [repo, other]) execFileSync("git", ["init", "-q", dir]);
		execFileSync("git", [
			"-C",
			repo,
			"-c",
			"user.name=Pulsar",
			"-c",
			"user.email=test@example.invalid",
			"commit",
			"--allow-empty",
			"-qm",
			"Initial",
		]);
		execFileSync("git", [
			"-C",
			repo,
			"worktree",
			"add",
			"--detach",
			"-q",
			sibling,
		]);
		const rows = [repo, repo, sibling, other].map((cwd, i) => ({
			id: `codex:${i}`,
			name: `Agent ${i}`,
			project: "shared",
			cwd,
			machineId: "host",
			machine: "Home",
		}));
		const lookup = new Lookup({
			views: { rows: () => rows } as unknown as Views,
			transcripts: {} as Transcripts,
		});
		lookup.workFor = async (row) => ({
			lastText: null,
			lastTextAt: null,
			touches: [
				{
					path: join(row.cwd!, "file.ts"),
					event: `event-${row.id}`,
					verb: "Edited",
					at: 1,
				},
			],
		});
		const result = await lookup.overlaps("shared", undefined, {
			kind: "terminal",
		});
		expect(
			result.items.map((item) => item.agents.map((a) => a.id).sort()),
		).toEqual([["codex:0", "codex:1"]]);
		expect(result.counterparts).toHaveLength(1);
		expect(result.counterparts[0]?.agents.map((a) => a.event).sort()).toEqual([
			"event-codex:0",
			"event-codex:1",
			"event-codex:2",
		]);
	} finally {
		rmSync(base, { recursive: true, force: true });
	}
});
