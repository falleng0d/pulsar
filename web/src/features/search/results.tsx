/**
 * The phone's message results: the search (debounced, cancelled when the
 * query changes) and the rows, shared by Home's "In messages" section
 * (HomeResults.tsx) and the search page (SearchPage.tsx).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { defs } from "../../data/queries.ts";
import { queryClient } from "../../data/runtime.ts";
import { AgentAvatar } from "../../ds/index.ts";
import { ago } from "../../lib/format.ts";
import { navigate } from "../../lib/router.ts";
import { GroupedList, ListItem } from "../../mobile/ui/GroupedList.tsx";
import {
	type MessageHit,
	type MessageSearchResponse,
	savedSessions,
	searchable,
	searchMessages,
} from "./api.ts";
import { Snippet } from "./Snippet.tsx";
import { type SavedScope, savedScopes } from "./scopes.ts";
import { openHit } from "./state.ts";
import "./search.css";

export type Result =
	| { kind: "idle" }
	| { kind: "loading" }
	| { kind: "error"; retry: () => void }
	| { kind: "done"; res: MessageSearchResponse; retry: () => void };

/** The pool's message hits for `q` (idle under 3 letters or when `off`). */
export function useMessageSearch(
	q: string,
	off: boolean,
	saved = false,
): Result {
	const [request, setRequest] = useState(0);
	const retry = () => setRequest((n) => n + 1);
	const [result, setResult] = useState<{
		q: string;
		request: number;
		res?: MessageSearchResponse;
	}>();
	useEffect(() => {
		if (off || !searchable(q)) return;
		const ctrl = new AbortController();
		const t = setTimeout(() => {
			const finish = (res?: MessageSearchResponse) => {
				if (!ctrl.signal.aborted) setResult({ q, request, res });
			};
			searchMessages(q, { signal: ctrl.signal, saved })
				.then(finish)
				.catch(() => finish());
		}, 200);
		return () => {
			clearTimeout(t);
			ctrl.abort();
		};
	}, [q, off, request, saved]);
	if (off || !searchable(q)) return { kind: "idle" };
	if (!result || result.q !== q || result.request !== request)
		return { kind: "loading" };
	return result.res
		? { kind: "done", res: result.res, retry }
		: { kind: "error", retry };
}

export function SearchRetry({
	children,
	retry,
}: {
	children: string;
	retry: () => void;
}) {
	return (
		<span role="status" className="msr-state is-row">
			{children}
			<button type="button" className="msr-all" onClick={retry}>
				Retry
			</button>
		</span>
	);
}

export function SessionMatches({
	query,
	titlesOnly,
}: {
	query: string;
	titlesOnly?: boolean;
}) {
	const at = useQuery(
		{ ...defs.search(query), enabled: !!query, retry: false },
		queryClient,
	);
	if (!query) return null;
	if (at.isError)
		return (
			<p className="msr-state">
				<SearchRetry retry={() => void at.refetch()}>
					Could not search agents and conversations.
				</SearchRetry>
			</p>
		);
	if (at.isPending && titlesOnly) return null;
	if (at.isPending)
		return (
			<p className="msr-state" role="status">
				Searching agents and conversations…
			</p>
		);
	const agents = titlesOnly
		? at.data.agents.filter(
				(a) => a.conversationTitle && a.conversationTitle !== a.name,
			)
		: at.data.agents;
	if (!agents.length) return null;
	return (
		<GroupedList title="Agents and conversations">
			{agents.map((agent) => (
				<ListItem
					key={agent.id}
					className="msr-row"
					link
					linkComponent="button"
					title={agent.conversationTitle || agent.name}
					text={
						agent.conversationTitle
							? `${agent.name} · ${agent.machine}`
							: agent.machine
					}
					media={<AgentAvatar harness={agent.harness} size="sm" />}
					onClick={() => navigate({ view: "agent", id: agent.id })}
				/>
			))}
		</GroupedList>
	);
}

/** One hit: the agent's mark, its name and when, then the snippet. Opens its session at the match. */
export function HitRow({
	hit,
	res,
	q,
}: {
	hit: MessageHit;
	res: MessageSearchResponse;
	q: string;
}) {
	const a = res.agents.find((x) => x.id === hit.agentId);
	return (
		<ListItem
			className="msr-row"
			link
			linkComponent="button"
			chevron={false}
			media={
				a ? (
					<span className="msr-avatar">
						<AgentAvatar harness={a.harness} size="sm" />
					</span>
				) : undefined
			}
			title={
				<strong className="msr-name">
					{a?.conversationTitle ?? a?.name ?? hit.agentId}
				</strong>
			}
			after={
				<time dateTime={new Date(hit.ts).toISOString()}>{ago(hit.ts)}</time>
			}
			text={<Snippet hit={hit} />}
			onClick={() => openHit(hit, q)}
		/>
	);
}

export function SavedSessions({ query }: { query: string }) {
	return (
		<>
			{(["local", "peers"] as const).map((scope) => (
				<SavedGroup key={scope} q={query.trim()} scope={scope} />
			))}
		</>
	);
}

function SavedGroup({ q, scope }: { q: string; scope: SavedScope }) {
	const saved = useQuery(
		{
			queryKey: ["savedSessions", q, scope],
			queryFn: ({ signal }) => savedSessions(q, scope, signal),
			retry: false,
			staleTime: 5000,
		},
		queryClient,
	);
	if (q && saved.isError)
		return (
			<p className="msr-state">
				<SearchRetry
					retry={() => void saved.refetch()}
				>{`Could not search ${savedScopes[scope].toLowerCase()}.`}</SearchRetry>
			</p>
		);
	if (!saved.data?.length) return null;
	return (
		<GroupedList title={savedScopes[scope]}>
			{saved.data.map((s) => (
				<ListItem
					link
					linkComponent="button"
					key={s.id}
					title={s.name}
					text={[s.machine, s.project ?? s.harness].filter(Boolean).join(" · ")}
					after={ago(s.lastSeen)}
					linkProps={{
						type: "button",
						onClick: () => navigate({ view: "agent", id: s.id }),
					}}
				/>
			))}
		</GroupedList>
	);
}
