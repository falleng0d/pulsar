import { redactSecrets } from "../../../../src/search/redact.ts";
import type {
	AgentRow,
	ChangesSummary,
	TranscriptEvent,
} from "../../api/types.ts";
import { splitAttached } from "../../lib/attachments.ts";
import { hrefFor, navigate } from "../../lib/router.ts";
import { buildItems, chronological } from "../../session/items.ts";
import { turnChanges } from "../../session/turn-changes.ts";

export function conversation(id: string, event?: string) {
	return {
		view: id.includes("/sub:") ? ("subagent" as const) : ("agent" as const),
		id,
		event,
	};
}

/** Keep selected diff text out of the URL and out of durable storage. */
const quoteKey = (id: string) => `pulsar:handoff-quote:${id}`;

export function handoffQuote(id?: string): string {
	if (!id) return "";
	try {
		return sessionStorage.getItem(quoteKey(id)) ?? "";
	} catch {
		return "";
	}
}

export function openHandoff(
	id: string,
	event?: string,
	evidence?: { quote: string; catchUpAt: string },
) {
	const quote = evidence && crypto.randomUUID();
	if (quote && evidence)
		sessionStorage.setItem(quoteKey(quote), redactSecrets(evidence.quote));
	navigate({
		view: "page",
		name: "handoff",
		params: {
			source: id,
			...(event && { event }),
			...(quote && evidence && { quote, catchUpAt: evidence.catchUpAt }),
		},
	});
	if (evidence)
		history.replaceState({ ...history.state, handoffFromReview: true }, "");
}

const excerpt = (value: string) =>
	redactSecrets(splitAttached(value).text).trim().slice(0, 3500);
const fileList = (files: { path: string }[]) =>
	files
		.slice(0, 12)
		.map((file) => redactSecrets(file.path).slice(0, 160))
		.join(", ");

export type HandoffSource = Pick<
	AgentRow,
	"id" | "name" | "harness" | "machine" | "machineId" | "cwd" | "needsYou"
>;

export function handoffText(
	source: HandoffSource,
	events: TranscriptEvent[],
	selected: string | undefined,
	changes: ChangesSummary | undefined,
	outstanding: string | undefined,
) {
	const ordered = chronological(events);
	const visibleMessage = (event: TranscriptEvent, role: "user" | "assistant") =>
		!event.sidechain &&
		event.kind === "text" &&
		event.role === role &&
		!event.id.startsWith("local:");
	const anchor = selected
		? ordered.findIndex((event) => event.id === selected && !event.sidechain)
		: ordered.findLastIndex(
				(event) =>
					visibleMessage(event, "user") || visibleMessage(event, "assistant"),
			);
	const from = ordered.findLastIndex(
		(event, i) => i <= anchor && visibleMessage(event, "user"),
	);
	const until = ordered.findIndex(
		(event, i) => i > anchor && visibleMessage(event, "user"),
	);
	const turn =
		anchor < 0
			? []
			: ordered.slice(Math.max(from, 0), until < 0 ? undefined : until);
	const request = ordered[from];
	const result = turn.findLast((event) => visibleMessage(event, "assistant"));
	const link = (event?: string) =>
		new URL(hrefFor(conversation(source.id, event)), location.href).href;
	const sections = [
		`Handoff from ${source.name} (${source.harness}, ${source.machine || "local"}).\nSource conversation: ${link(selected || request?.id || result?.id)}`,
	];
	if (request && excerpt(request.text))
		sections.push(
			`Selected request (${link(request.id)}):\n${excerpt(request.text)}`,
		);
	if (result && excerpt(result.text))
		sections.push(
			`Last result for this request (${link(result.id)}):\n${excerpt(result.text)}`,
		);
	if (request) {
		const interruption = turn.findLast(
			(event) =>
				!event.sidechain &&
				event.kind === "system" &&
				event.subtype === "interrupted",
		);
		if (interruption)
			sections.push(
				`The selected turn was interrupted (${link(interruption.id)}).`,
			);
		const failure = turn.findLast(
			(event) =>
				!event.sidechain &&
				event.kind === "system" &&
				event.subtype === "turn_error",
		);
		if (failure)
			sections.push(
				`The selected turn failed (${link(failure.id)}).${excerpt(failure.text) ? `\n${excerpt(failure.text)}` : ""}`,
			);
		const edits = turnChanges(buildItems(turn), source.cwd);
		if (edits)
			sections.push(
				`Confirmed edits in this turn (${edits.files.length}): ${fileList(edits.files)}`,
			);
	}
	if (changes?.available && changes.agent === source.id) {
		sections.push(
			[
				`Source worktree at review: ${changes.branch || "detached HEAD"}${changes.head ? ` (${changes.head})` : ""}.`,
				...(changes.total
					? [`Uncommitted paths (${changes.total}): ${fileList(changes.files)}`]
					: []),
			].join("\n"),
		);
	}
	if (outstanding)
		sections.push(`Outstanding at review:\n${excerpt(outstanding)}`);
	return sections.join("\n\n");
}

export function sameWorkspace(
	source: HandoffSource,
	target: Pick<AgentRow, "machineId" | "cwd">,
) {
	return (
		!!source.machineId &&
		source.machineId === target.machineId &&
		!!source.cwd &&
		source.cwd === target.cwd
	);
}

export interface HandoffDraft {
	source: string;
	event?: string;
	body: string;
	files: number | null;
	sourceMachine: string;
	sourceCwd: string | null;
}

export interface HandoffLink {
	source: string;
	event?: string;
	destination: string;
}

const key = (id: string) => `pulsar:handoff:${id}`;
const linksKey = "pulsar:handoff:links";
export function saveHandoff(id: string, draft: HandoffDraft) {
	sessionStorage.setItem(key(id), JSON.stringify(draft));
}

export function loadHandoff(id: string | undefined): HandoffDraft | null {
	if (!id) return null;
	try {
		return JSON.parse(
			sessionStorage.getItem(key(id)) ?? "null",
		) as HandoffDraft | null;
	} catch {
		return null;
	}
}

export function handoffLinks(): HandoffLink[] {
	try {
		return JSON.parse(
			localStorage.getItem(linksKey) ??
				sessionStorage.getItem(linksKey) ??
				"[]",
		) as HandoffLink[];
	} catch {
		return [];
	}
}

export function recordHandoff(link: HandoffLink) {
	const previous = handoffLinks();
	try {
		localStorage.setItem(
			linksKey,
			JSON.stringify(
				[
					link,
					...previous.filter(
						(item) =>
							item.source !== link.source ||
							item.destination !== link.destination,
					),
				].slice(0, 100),
			),
		);
	} catch {
		// The sent message still has its source link.
	}
}
