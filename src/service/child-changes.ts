import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import { findRepo, MAX_DIFF_BYTES, unavailable } from "../changes/read.ts";
import type { Lane } from "../exec.ts";
import type {
	ChangedFile,
	ChangesMode,
	ChangesSummary,
	FileDiff,
} from "../http/wire.ts";
import { applied, isFileEdit, pieces } from "../transcripts/edit-pieces.ts";
import type { TranscriptEvent } from "../transcripts/types.ts";
import type { Agent } from "../types.ts";
import type { TranscriptPageResult } from "./transcripts.ts";

export type ChildPage = (
	id: string,
	cursor?: string | null,
) => Promise<TranscriptPageResult>;

/** Read only the selected child's own successful tool records. Git establishes the worktree
 * boundary. Its current index and file contents cannot distinguish two writers of one file. */
export async function childChanges(
	agent: Agent,
	mode: ChangesMode,
	lane: Lane,
	page: ChildPage,
	requested?: string,
) {
	const id = agent.id;
	const base = { agent: id, recordedChild: id, hasChanges: false };
	const cwd = agent.cwd;
	const repo = cwd && mode === "worktree" ? await findRepo(cwd, lane) : null;
	if (!cwd || !repo || repo === "failed") {
		const reason = !cwd
			? "no_cwd"
			: mode !== "worktree"
				? "unsupported"
				: repo === "failed"
					? "git_failed"
					: "not_a_repo";
		return { summary: { ...unavailable(mode, reason), ...base }, diff: null };
	}
	const canonical = await realpath(cwd).catch(() => null);
	if (!canonical)
		return { summary: { ...unavailable(mode, "no_cwd"), ...base }, diff: null };
	const pathInRepo = (path: string, folder: string) => {
		if (
			!path ||
			/\p{Cc}/u.test(path) ||
			/^[a-z][\w+.-]*:\/\//i.test(path) ||
			!isAbsolute(folder)
		)
			return null;
		const target = resolve(folder, path);
		const normalized = target.startsWith(cwd + sep)
			? resolve(canonical, relative(cwd, target))
			: target;
		const key = relative(repo.root, normalized);
		return key &&
			!isAbsolute(key) &&
			!key.split(sep).some((p) => p === ".." || p === ".git")
			? key
			: null;
	};
	const pages: TranscriptEvent[][] = [];
	let cursor: string | null = null;
	for (let n = 0; n < 8; n++) {
		const data = await page(id, cursor);
		if (!data.available)
			return {
				summary: { ...unavailable(mode, "unsupported"), ...base },
				diff: null,
			};
		pages.unshift(data.events);
		if (!data.cursor || data.cursor === cursor) {
			cursor = data.cursor;
			break;
		}
		cursor = data.cursor;
	}
	const events = new Map<string, TranscriptEvent>();
	for (const event of pages.flat())
		if (!event.sidechain) events.set(event.id, event);
	const results = new Map<string, TranscriptEvent>();
	for (const event of events.values())
		if (event.kind === "tool_result" && event.tool?.callId)
			results.set(event.tool.callId, event);
	const rows = new Map<string, ChangedFile>();
	const hashes = new Map<string, ReturnType<typeof createHash>>();
	let patch = "";
	let tooLarge = false;
	for (const event of events.values()) {
		const tool = event.tool;
		if (event.kind !== "tool_call" || !tool || !isFileEdit(tool.name)) continue;
		const result = results.get(tool.callId);
		if (!applied(event, result)) continue;
		for (const piece of pieces(tool.name, tool.input, result?.text)) {
			const folder = tool.cwd ?? canonical;
			const from = pathInRepo(piece.path, folder);
			const path = piece.moveTo ? pathInRepo(piece.moveTo, folder) : from;
			if (!path || !from) continue;
			const status =
				piece.status === "written"
					? "modified"
					: piece.status === "moved"
						? "renamed"
						: piece.status;
			const row = rows.get(path) ?? {
				path,
				status,
				staged: false,
				unstaged: false,
				binary: false,
				added: 0,
				removed: 0,
				key: "",
			};
			row.status = status;
			if (piece.moveTo) row.oldPath = from;
			rows.set(path, row);
			const hash = hashes.get(path) ?? createHash("sha256");
			hashes.set(path, hash);
			hash.update(event.id).update(status);
			for (const hunk of piece.hunks) {
				const lines = hunk.rows;
				const adds = lines.filter((r) => r.sign === "+").length;
				const dels = lines.filter((r) => r.sign === "-").length;
				row.added = (row.added ?? 0) + adds;
				row.removed = (row.removed ?? 0) + dels;
				if (!lines.length) continue;
				// Preserve a provider's actual unified hunk header. Other tools return snippets.
				const header = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(hunk.label)
					? hunk.label
					: `@@ -1,${lines.length - adds} +1,${lines.length - dels} @@${hunk.label ? ` ${hunk.label}` : ""}`;
				const text = [header, ...lines.map((r) => r.sign + r.text), ""].join(
					"\n",
				);
				hash.update(text);
				if (path === requested && !tooLarge) {
					patch += text;
					if (Buffer.byteLength(patch) > MAX_DIFF_BYTES) {
						tooLarge = true;
						patch = "";
					}
				}
			}
		}
	}
	const files = [...rows.values()].sort((a, b) => a.path.localeCompare(b.path));
	for (const row of files) row.key = hashes.get(row.path)!.digest("hex");
	const row = requested === undefined ? undefined : rows.get(requested);
	const diff: FileDiff | null = row
		? {
				recordedChild: id,
				path: row.path,
				...(row.oldPath ? { oldPath: row.oldPath } : {}),
				key: row.key,
				status: row.status,
				binary: false,
				tooLarge,
				patch: patch || null,
			}
		: null;
	const summary: ChangesSummary = {
		mode,
		branch: null,
		head: null,
		upstream: null,
		base: null,
		...base,
		available: true,

		repo: basename(repo.root),
		root: repo.root,
		files: files.slice(0, 500),
		total: files.length,
		truncated: files.length > 500,
		hasChanges: files.length > 0,
		...(cursor ? { changesHistoryIncomplete: true as const } : {}),
		added: files.reduce((n, r) => n + (r.added ?? 0), 0),
		removed: files.reduce((n, r) => n + (r.removed ?? 0), 0),
		stamp: createHash("sha256").update(JSON.stringify(files)).digest("hex"),
	};
	return { summary, diff };
}
