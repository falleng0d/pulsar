import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { request } from "../../api/client.ts";
import type { CatchUpItem, TranscriptEvent } from "../../api/types.ts";
import { useAgent, useSubagent } from "../../data/hooks.ts";
import { queryClient } from "../../data/runtime.ts";
import { useChildMessageRoute } from "../../lib/child-message-route.ts";
import { addAgentDraftText } from "../../lib/composer-draft.ts";
import { navigate } from "../../lib/router.ts";
import { buildItems } from "../../session/items.ts";
import { TurnChanges } from "../../session/TurnChanges.tsx";
import { turnChanges } from "../../session/turn-changes.ts";
import { openResult, returnToQueue } from "./navigation.ts";

function Review({
	item,
	events,
}: {
	item: CatchUpItem;
	events: TranscriptEvent[] | null;
}) {
	const isChild = item.id.includes("/sub:");
	const child = useSubagent(isChild ? item.id : null).data;
	const agent = useAgent(isChild ? null : item.id).data;
	const delivery = useChildMessageRoute(child);
	const recipient = isChild
		? child && !delivery.unavailable
			? child.id
			: null
		: agent && !agent.archived && agent.status !== "gone"
			? agent.id
			: null;
	const changes =
		events && turnChanges(buildItems(events), agent?.cwd ?? child?.cwd);
	const [error, setError] = useState<string>();

	function followUp(id: string) {
		const excerpt = item.text
			.split("\n")
			.map((line) => `> ${line}`)
			.join("\n");
		const failure = addAgentDraftText(
			id,
			`Following up on this result:\n\n${excerpt}\n\n`,
			isChild && delivery.viaParent,
		);
		if (failure) {
			setError(failure);
			return;
		}
		navigate({ view: isChild ? "subagent" : "agent", id }, { replace: true });
	}

	return (
		<>
			<h2>{item.name}</h2>
			<p className="d-card-sub">
				{[item.project, item.machine].filter(Boolean).join(" · ")}
			</p>
			<p className="catch-up-summary">{item.text}</p>
			{changes ? (
				<TurnChanges changes={changes} layout="unified" initiallyOpen />
			) : (
				<p className="d-card-sub">
					{events
						? "This turn has no recorded file diffs."
						: "The original turn is unavailable."}
				</p>
			)}
			<div className="catch-up-actions">
				<button
					type="button"
					className="d-btn"
					onClick={() => openResult(item, true)}
				>
					Open result
				</button>
				{recipient && (
					<button
						type="button"
						className="d-btn"
						onClick={() => followUp(recipient)}
					>
						Draft follow-up
					</button>
				)}
			</div>
			{error && <p role="alert">{error}</p>}
		</>
	);
}

export function TurnReview({ id, at }: { id: string; at: string }) {
	const query = useQuery(
		{
			queryKey: ["catch-up-turn", id, at],
			queryFn: ({ signal }) =>
				request<{ item: CatchUpItem; events: TranscriptEvent[] | null }>(
					`/catch-up/turn?${new URLSearchParams({ id, at })}`,
					{ signal },
				),
		},
		queryClient,
	);
	return (
		<section className="d-page catch-up">
			<button
				type="button"
				className="d-link catch-up-return"
				onClick={returnToQueue}
			>
				Back to Catch up
			</button>
			{query.isPending && <p role="status">Loading original turn…</p>}
			{query.isError && (
				<p role="alert">
					Couldn’t load the original turn.{" "}
					<button
						type="button"
						className="d-link"
						onClick={() => void query.refetch()}
					>
						Retry
					</button>
				</p>
			)}
			{query.data && <Review key={at} {...query.data} />}
		</section>
	);
}
