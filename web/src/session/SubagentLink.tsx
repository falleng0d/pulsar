import { useQuery } from "@tanstack/react-query";
import { ArrowUpRightIcon } from "lucide-react";
import { api } from "../api/client.ts";
import type { SubagentRow } from "../api/types.ts";
import { useSubagents } from "../data/index.ts";
import { queryClient } from "../data/runtime.ts";

import { navigate } from "../lib/router.ts";
import { SubagentDot } from "./subagent-colors.tsx";

/**
 * In a parent's transcript, a subagent card's way to the subagent's own
 * page: found by the Task call that started it (Claude's `toolUseId`).
 * Renders nothing until the parent's subagent list names that call.
 */
export function SubagentLink({
	agentId,
	parentSubId,
	callId,
}: {
	agentId: string;
	parentSubId?: string;
	callId: string;
}) {
	const list = useSubagents(agentId).data;
	const matches = (s: SubagentRow) =>
		s.callId === callId && (!parentSubId || s.parentSubId === parentSubId);
	const current = list?.items.filter(matches);
	const history = useQuery(
		{
			queryKey: ["subagent-history", agentId],
			queryFn: () => api.subagents(agentId, true),
			enabled: current?.length === 0,
			staleTime: 60_000,
		},
		queryClient,
	);
	const candidates = current?.length
		? current
		: history.data?.items.filter(matches);
	const sub = candidates?.length === 1 ? candidates[0] : undefined;
	if (!sub) return null;
	return (
		<button
			type="button"
			className="ds-task-open"
			data-subagent-link={sub.id}
			onClick={() => navigate({ view: "subagent", id: sub.id })}
		>
			<SubagentDot name={sub.name} callId={sub.callId} />
			Open {sub.name}
			<ArrowUpRightIcon aria-hidden="true" />
		</button>
	);
}
