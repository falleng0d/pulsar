import type { ToolCallContent } from "@agentclientprotocol/sdk";
import { createTwoFilesPatch, OMIT_HEADERS } from "diff";
import { permitsFileEdit } from "../transcripts/describe.ts";
import type { RecordedEdit } from "../transcripts/types.ts";

interface SnapshotChange {
	edit: RecordedEdit;
	/** ACP v1 uses an empty new file with kind=delete for deletion. */
	emptyAfter: boolean;
	deleteOnly: boolean;
}

/** ACP v1 diff fields describe complete file snapshots. Produce a bounded patch before
 * retaining anything between updates. Never open the path to reconstruct a snapshot. */
export function snapshotChanges(content: ToolCallContent[], limit: number) {
	const changes: SnapshotChange[] = [];
	let work = 256 * 1024;
	const deadline = performance.now() + 50;
	let hasDiff = false,
		bytes = Math.min(limit, 32 * 1024),
		rows = 512;
	for (const block of content) {
		if (block.type !== "diff") continue;
		hasDiff = true;
		const { path, oldText: old, newText: next } = block;
		if (
			typeof path !== "string" ||
			!path ||
			path.length > 4096 ||
			/\p{Cc}/u.test(path)
		)
			continue;
		if (old != null && typeof old !== "string") continue;
		// Some providers emit explicit null on deletion. Undefined newText is malformed.
		if (typeof next !== "string" && next !== null) continue;
		if (old == null && next == null) continue;
		if (old === next && old !== "") continue;
		const before = old ?? "",
			after = next ?? "";
		if (Buffer.byteLength(path) > bytes) break;
		bytes -= Buffer.byteLength(path);
		const edit: RecordedEdit = {
			path,
			status: old == null ? "added" : "modified",
		};
		if (
			before !== after &&
			bytes > 0 &&
			rows > 0 &&
			before.length + after.length <= work &&
			performance.now() < deadline
		) {
			work -= before.length + after.length;
			const patch = createTwoFilesPatch(
				"",
				"",
				before,
				after,
				undefined,
				undefined,
				{
					headerOptions: OMIT_HEADERS,
					context: 3,
					maxEditLength: 512,
					timeout: Math.max(1, deadline - performance.now()),
				},
			);
			if (patch && patch.length <= bytes) {
				const count = patch.split("\n").length - 1;
				const size = Buffer.byteLength(patch);
				if (count <= rows && size <= bytes) {
					edit.patch = patch;
					bytes -= size;
					rows -= count;
				}
			}
		}
		changes.push({
			edit,
			emptyAfter: after === "",
			deleteOnly: next === null || (old === "" && next === ""),
		});
		if (changes.length === 32) break;
	}
	return hasDiff ? changes : undefined;
}

export function completedEdits(
	changes: SnapshotChange[] | undefined,
	kind: string | null | undefined,
) {
	if (!changes || !permitsFileEdit(kind)) return;
	const edits: RecordedEdit[] = [];
	for (const { edit, emptyAfter, deleteOnly } of changes) {
		if (kind === "delete") {
			if (emptyAfter && edit.status !== "added")
				edits.push({ ...edit, status: "deleted" });
		} else if (!deleteOnly) edits.push(edit);
	}
	return edits;
}
