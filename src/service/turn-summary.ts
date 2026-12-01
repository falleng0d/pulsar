/**
 * What an ended turn did, for its notification: the agent's last message,
 * when the turn started, how many files it changed, and (failed turns) the
 * harness's error. Read from the parsed end of the session log. Text is
 * cleaned (secrets redacted) and cut to `SUMMARY_MAX` here, since the turn
 * record goes to the other machines of the pool.
 */
import {
	patchFiles,
	patchText,
	toolKind,
	toolPath,
} from "../transcripts/describe.ts";
import { applied } from "../transcripts/edit-pieces.ts";
import type { TranscriptEvent } from "../transcripts/types.ts";
import { clean, clip, SUMMARY_MAX, type TurnSummary } from "./push-copy.ts";

/** A message that starts a turn: the operator's, or one Pulsar delivered. */
function starts(e: TranscriptEvent): boolean {
	if (e.sidechain) return false;
	if (e.role === "peer") return true;
	return (
		e.role === "user" &&
		e.kind === "text" &&
		e.subtype !== "hidden" &&
		e.subtype !== "compacted" &&
		e.subtype !== "interrupted"
	);
}

/** The summary of the last turn in `events` (oldest first). */
export function summarizeTurn(
	events: TranscriptEvent[],
	failed?: boolean,
): TurnSummary {
	let start = -1;
	for (let i = events.length - 1; i >= 0; i--)
		if (starts(events[i]!)) {
			start = i;
			break;
		}
	const out: TurnSummary = {};
	if (start >= 0) {
		const prompt = events[start]!;
		out.startedAt = prompt.ts;
		out.turnId = prompt.id;
	}
	const files = new Set<string>();
	let last = "";
	let error: TranscriptEvent | undefined;
	let providerError: TranscriptEvent | undefined;
	let lastEdit: TranscriptEvent | undefined;
	const turn = events.slice(start + 1).filter((e) => !e.sidechain);
	const results = new Map(
		turn
			.filter((e) => e.kind === "tool_result" && e.tool?.callId)
			.map((e) => [e.tool!.callId, e]),
	);
	for (const e of turn) {
		if (e.kind === "tool_call" && e.tool) {
			if (!applied(e, results.get(e.tool.callId))) continue;
			const k = toolKind(e.tool.name);
			if (k === "edit" || k === "write" || k === "notebook" || k === "patch") {
				const result = results.get(e.tool.callId) ?? e;
				if (!lastEdit || result.ts >= lastEdit.ts) lastEdit = result;
				const p = toolPath(e.tool.input);
				if (p) files.add(p);
				else if (k === "patch")
					for (const f of patchFiles(patchText(e.tool.input)))
						files.add(f.path);
			}
		} else if (e.kind === "text" && e.role === "assistant" && e.text.trim()) {
			last = e.text;
			out.event = e.id;
			out.resultAt = e.ts;
		} else if ((e.kind === "system" || e.role === "system") && e.text.trim()) {
			error = e;
			if (e.subtype === "turn_error") providerError = e;
		}
	}
	if (files.size) {
		out.files = files.size;
		out.event ??= lastEdit?.id;
		out.resultAt ??= lastEdit?.ts;
	}
	if (failed ?? Boolean(providerError)) {
		// A failed turn's last message is usually the error itself.
		error = providerError ?? error;
		const raw = error?.text || last;
		if (raw) out.error = clip(clean(raw), SUMMARY_MAX);
		if (error) {
			out.event = error.id;
			out.resultAt = error.ts;
		}
	} else if (last) out.text = clip(clean(last), SUMMARY_MAX);
	return out;
}

/** Turn windows for transcript-based backfill. An active tail is still in progress. */
export function transcriptTurns(
	events: TranscriptEvent[],
	includeTail: boolean,
): TurnSummary[] {
	const turns: TurnSummary[] = [];
	let from = 0;
	for (let at = 1; at < events.length; at++) {
		if (!starts(events[at]!)) continue;
		turns.push(summarizeTurn(events.slice(from, at)));
		from = at;
	}
	if (includeTail) turns.push(summarizeTurn(events.slice(from)));
	return turns.filter(
		(turn) =>
			turn.resultAt !== undefined && (turn.text || turn.files || turn.error),
	);
}
