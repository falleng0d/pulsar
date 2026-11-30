/**
 * What an agent's turn changed, from the file-editing tool calls the
 * transcript already holds (Claude Edit/MultiEdit/Write/NotebookEdit, Codex
 * and OpenCode apply_patch, pi/omp/OpenCode edit and write): the files with
 * their +/− and each file's hunks in call order. Not a net diff: an edit
 * carries only its snippets, so a file's diff is its edits one after the
 * other. Pure: no React, no DOM.
 */
import {
	applied,
	isFileEdit,
	type Piece,
	pieces,
	type TurnFileStatus,
} from "../../../src/transcripts/edit-pieces.ts";

export {
	applied,
	isFileEdit,
	type TurnFileStatus,
} from "../../../src/transcripts/edit-pieces.ts";

import type { TranscriptEvent } from "../api/types.ts";
import type { DiffItem } from "./Diff.tsx";
import type { Item } from "./items.ts";
import type { ChatMessage } from "./messages.ts";

export interface TurnFile {
	/** The absolute path when the folder is known, else as the tool gave it. */
	key: string;
	/** The path shown: relative to the agent's folder when inside it. */
	path: string;
	/** The path it moved from (apply_patch `Move to`). */
	from?: string;
	status: TurnFileStatus;
	added: number;
	removed: number;
	/** Rows for `DiffBody`: `a`/`b` index `before`/`after`. */
	items: DiffItem[];
	before: string;
	after: string;
}

export interface TurnChanges {
	files: TurnFile[];
	added: number;
	removed: number;
}

// A history re-renders on every live event: compute each call's pieces once.
const cache = new WeakMap<TranscriptEvent, Piece[]>();

function callPieces(call: TranscriptEvent, result?: TranscriptEvent): Piece[] {
	const key = result ?? call;
	let p = cache.get(key);
	if (!p) {
		p = pieces(
			call.tool?.name ?? "",
			call.tool?.input,
			result?.text,
			result?.tool?.detail?.edits ?? call.tool?.detail?.edits,
		);
		cache.set(key, p);
	}
	return p;
}

function absolute(path: string, cwd: string | null | undefined): string {
	if (path.startsWith("/") || path.startsWith("~/") || !cwd) return path;
	return `${cwd.replace(/\/$/, "")}/${path.replace(/^\.\//, "")}`;
}

function relative(path: string, cwd: string | null | undefined): string {
	if (cwd && path.startsWith(`${cwd.replace(/\/$/, "")}/`))
		return path.slice(cwd.replace(/\/$/, "").length + 1);
	return path;
}

/** Edit calls in these parts, subagents' own edits included, in order. */
function editCalls(parts: Item[], out: Extract<Item, { t: "tool" }>[] = []) {
	for (const p of parts) {
		if (p.t === "tool") {
			if (
				p.call &&
				(p.result?.tool?.detail?.edits ||
					p.call.tool?.detail?.edits ||
					isFileEdit(
						p.call.tool?.name,
						p.result?.tool?.protocolKind ?? p.call.tool?.protocolKind,
					))
			)
				out.push(p);
			else if (!p.call && p.result?.tool?.detail?.edits?.length)
				out.push({ ...p, call: p.result });
		} else if (p.t === "task" || p.t === "side") editCalls(p.children, out);
	}
	return out;
}

// The same applied calls give the same object, so an open summary doesn't
// re-render while later turns stream. Keyed by the turn's first applied call.
const turns = new WeakMap<
	TranscriptEvent,
	{ sig: string; value: TurnChanges }
>();

/** The files these parts (one turn's) changed, or null when none. */
export function turnChanges(
	parts: Item[],
	cwd?: string | null,
): TurnChanges | null {
	const calls = editCalls(parts).filter((it) => applied(it.call!, it.result));
	if (!calls.length) return null;
	const head = calls[0]!.call!;
	const sig = `${cwd ?? ""}\n${calls.map((it) => `${it.call!.id}:${it.result?.id ?? ""}`).join(",")}`;
	const hit = turns.get(head);
	if (hit?.sig === sig) return hit.value;
	const value = build(calls, cwd);
	if (value) turns.set(head, { sig, value });
	return value;
}

function build(
	calls: Extract<Item, { t: "tool" }>[],
	cwd?: string | null,
): TurnChanges | null {
	const files = new Map<
		string,
		{ file: TurnFile; hunks: Piece["hunks"]; firstStatus: TurnFileStatus }
	>();
	for (const it of calls) {
		const call = it.call!;
		const base = call.tool?.cwd ?? cwd;
		for (const piece of callPieces(call, it.result)) {
			let key = absolute(piece.path, base);
			let entry = files.get(key);
			if (!entry) {
				entry = {
					file: {
						key,
						path: relative(key, cwd),
						status: piece.status,
						added: 0,
						removed: 0,
						items: [],
						before: "",
						after: "",
					},
					hunks: [],
					firstStatus: piece.status,
				};
				files.set(key, entry);
			} else if (piece.status === "deleted") entry.file.status = "deleted";
			else if (entry.file.status === "deleted")
				// Deleted, then written again in the same turn.
				entry.file.status = "modified";
			entry.hunks.push(...piece.hunks);
			if (piece.moveTo) {
				// The file lives on under its new name.
				const to = absolute(piece.moveTo, base);
				files.delete(key);
				key = to;
				entry.file.key = to;
				entry.file.from = entry.file.path;
				entry.file.path = relative(to, cwd);
				if (entry.firstStatus !== "added") entry.file.status = "moved";
				files.set(to, entry);
			}
		}
	}
	if (!files.size) return null;
	let added = 0;
	let removed = 0;
	const out: TurnFile[] = [];
	for (const { file, hunks } of files.values()) {
		const before: string[] = [];
		const after: string[] = [];
		const labelled = hunks.length > 1 || hunks.some((h) => h.label);
		hunks.forEach((h, i) => {
			if (labelled)
				file.items.push({ hunk: h.label || `Change ${i + 1}`, key: `h${i}` });
			const coords = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(h.label);
			let oldLine = Number(coords?.[1]),
				newLine = Number(coords?.[2]);
			for (const r of h.rows) {
				const numbers = coords
					? {
							...(r.sign !== "+" && { oldLine: oldLine++ }),
							...(r.sign !== "-" && { newLine: newLine++ }),
						}
					: {};
				if (r.sign === "+") {
					file.items.push({
						...numbers,
						sign: "+",
						b: after.length,
						text: r.text,
					});
					after.push(r.text);
					file.added++;
				} else if (r.sign === "-") {
					file.items.push({
						...numbers,
						sign: "-",
						a: before.length,
						text: r.text,
					});
					before.push(r.text);
					file.removed++;
				} else {
					file.items.push({
						...numbers,
						sign: " ",
						a: before.length,
						b: after.length,
						text: r.text,
					});
					before.push(r.text);
					after.push(r.text);
				}
			}
		});
		file.before = before.join("\n");
		file.after = after.join("\n");
		added += file.added;
		removed += file.removed;
		out.push(file);
	}
	return { files: out, added, removed };
}

/**
 * Each finished turn's changes, keyed by the id of the turn's last assistant
 * message (where the summary shows). A turn runs from one user or peer
 * message to the next; system rows inside it don't end it. While `busy`, the
 * last turn is still going and gets no summary yet.
 */
export function turnSummaries(
	messages: ChatMessage[],
	cwd?: string | null,
	busy = false,
): ReadonlyMap<string, TurnChanges> {
	const out = new Map<string, TurnChanges>();
	let parts: Item[] = [];
	let lastId: string | null = null;
	const close = () => {
		if (lastId) {
			const c = turnChanges(parts, cwd);
			if (c) out.set(lastId, c);
		}
		parts = [];
		lastId = null;
	};
	for (const m of messages) {
		if (m.kind === "user" || m.kind === "peer") close();
		else if (m.kind === "assistant") {
			parts.push(...m.parts);
			lastId = m.id;
		}
	}
	if (!busy) close();
	return out;
}
