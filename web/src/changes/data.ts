/** Reads for the changes viewer (see docs/app.md, "Changes"). */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import { ApiError, api } from "../api/client.ts";
import type { ChangedFile, ChangesMode, ChangesSummary } from "../api/types.ts";
import { keys, queryClient, useLive } from "../data/hooks.ts";

/** Polling when the stream does not keep the summary live (ms). */
const POLL_MS = 4000;

/** Opaque continuation for the rendered page. No cursor means live edits. */
export const ChangesCursor = createContext<string | undefined>(undefined);

/** The home node identifies recorded edits with its unqualified child ID.
 * Resource addresses use one optional machine prefix before the parent ID. */
function matchesChild(id: string, recordedChild?: string) {
	const child = id.indexOf("/sub:");
	if (child < 0) return true;
	const machine = id.indexOf("/");
	return (machine < child ? id.slice(machine + 1) : id) === recordedChild;
}

function checkedSummary(id: string, summary: ChangesSummary): ChangesSummary {
	if (
		summary.agent === id &&
		(!summary.available || matchesChild(id, summary.recordedChild))
	)
		return summary;
	return {
		...summary,
		agent: id,
		available: false,
		reason: "unsupported",
		nextCursor: undefined,
		hasChanges: false,
		files: [],
		total: 0,
		repo: null,
		root: null,
		branch: null,
		head: null,
		upstream: null,
		base: null,
		added: 0,
		removed: 0,
	};
}

/** Current edits are enough to open Changes. The history flag keeps it
 * accessible after the worktree becomes clean. */
export function canShowChanges(summary: ChangesSummary | undefined): boolean {
	return (
		!!summary?.available && (summary.total > 0 || summary.hasChanges === true)
	);
}

/** A bounded history scan can leave the viewer available for manual use. */
export function canOpenChanges(summary: ChangesSummary | undefined): boolean {
	return (
		canShowChanges(summary) ||
		(summary?.available === true &&
			(summary.agent.includes("/sub:")
				? !!summary.nextCursor
				: summary.changesHistoryIncomplete === true))
	);
}

/** The worktree summary; the stream keeps the newest mounted one live. */
export function useChanges(agentId: string, mode: ChangesMode) {
	const cursor = useContext(ChangesCursor);
	const q = useLive(
		{
			queryKey: cursor
				? ["recordedChanges", agentId, mode, cursor]
				: keys.changes(agentId, mode),
			queryFn: async () => {
				const summary = await api.changes(agentId, mode, cursor);
				if (summary.cursor !== cursor)
					throw new Error(
						"The response does not match this part of the history.",
					);
				return summary;
			},
			poll: cursor ? false : POLL_MS,
		},
		{ keepPrevious: !agentId.includes("/sub:") },
	);
	const summary =
		q.data?.agent === agentId && !(cursor && q.isError)
			? checkedSummary(agentId, q.data)
			: undefined;
	const errorText =
		q.error instanceof ApiError && q.error.code === "bad_cursor"
			? "This edit history link has expired."
			: "Couldn't read this agent's changes.";
	return { data: summary, isError: q.isError, refetch: q.refetch, errorText };
}

function peekOptions(agentId: string) {
	return {
		queryKey: keys.changesPeek(agentId),
		queryFn: () => api.changes(agentId, "worktree"),
		staleTime: 10_000,
		retry: false,
	};
}

export async function inRepository(agentId: string) {
	return checkedSummary(
		agentId,
		await queryClient.fetchQuery(peekOptions(agentId)),
	).available;
}

/** The count beside a session: worktree mode, a slow poll, no stream topic. */
export function useChangesPeek(agentId: string) {
	return useQuery(
		{
			...peekOptions(agentId),
			select: (summary) => checkedSummary(agentId, summary),
			enabled: !!agentId,
			refetchInterval: 15_000,
		},
		queryClient,
	);
}

/**
 * One file's diff, by the summary entry's key: a change to the file
 * refetches it, while the previous diff of the same file stays on screen.
 */
export function useChangeFile(
	agentId: string,
	mode: ChangesMode,
	file: ChangedFile | null,
	enabled = true,
) {
	const cursor = useContext(ChangesCursor);
	return useQuery(
		{
			queryKey: [
				...keys.changeFile(agentId, mode, file?.path ?? "", file?.key ?? ""),
				cursor ?? "",
			],
			queryFn: async () => {
				const d = await api.changeFile(agentId, mode, file!.path, cursor);
				if (
					d.cursor !== cursor ||
					d.path !== file!.path ||
					!matchesChild(agentId, d.recordedChild)
				)
					throw new Error("The response does not match this edit.");
				return d;
			},
			enabled: enabled && !!file,
			staleTime: Number.POSITIVE_INFINITY,
			gcTime: 60_000,
			retry: false,
			placeholderData: (prev, prevQuery) =>
				prevQuery?.queryKey[1] === agentId &&
				prevQuery.queryKey[2] === mode &&
				prevQuery.queryKey[3] === file?.path &&
				prevQuery.queryKey[5] === (cursor ?? "")
					? keepPreviousData(prev)
					: undefined,
		},
		queryClient,
	);
}
