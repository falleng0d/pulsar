import { ArrowUpRightIcon } from "lucide-react";
import { useSubagents } from "../data/index.ts";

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
	const candidates = list?.items.filter(
		(s) =>
			s.callId === callId && (!parentSubId || s.parentSubId === parentSubId),
	);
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
