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

export function openHandoff(id: string, event?: string) {
	navigate({
		view: "page",
		name: "handoff",
		params: { source: id, ...(event && { event }) },
	});
}

const excerpt = (value: string) =>
	redactSecrets(splitAttached(value).text).trim().slice(0, 3500);
const fileList = (files: { path: string }[]) =>
	files
		.slice(0, 12)
		.map((file) => redactSecrets(file.path).slice(0, 160))
		.join(", ");

export function handoffText(
	source: AgentRow,
	events: TranscriptEvent[],
	selected: string | undefined,
	changes: ChangesSummary | undefined,
	outstanding: string | undefined,
) {
	const ordered = chronological(events);
	const messages = ordered.filter(
		(e) =>
			!e.sidechain &&
			e.kind === "text" &&
			(e.role === "user" || e.role === "assistant") &&
			!e.id.startsWith("local:"),
	);
	const selectedIndex = selected
		? messages.findIndex((e) => e.id === selected)
		: messages.length - 1;
	const request = messages
		.slice(0, selectedIndex + 1)
		.findLast((e) => e.role === "user");
	const requestIndex = request ? messages.indexOf(request) : 0;
	const next = messages.findIndex(
		(e, i) => i > requestIndex && e.role === "user",
	);
	const result =
		selectedIndex >= 0
			? messages
					.slice(requestIndex, next < 0 ? undefined : next)
					.findLast((e) => e.role === "assistant")
			: undefined;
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
		const from = ordered.indexOf(request);
		const until = next < 0 ? undefined : ordered.indexOf(messages[next]!);
		const turn = ordered.slice(from, until);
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
	source: AgentRow,
	target: Pick<AgentRow, "machineId" | "cwd">,
) {
	return (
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
			sessionStorage.getItem(linksKey) ?? "[]",
		) as HandoffLink[];
	} catch {
		return [];
	}
}

export function recordHandoff(link: HandoffLink) {
	const previous = handoffLinks();
	try {
		sessionStorage.setItem(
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
