import { useEffect, useState } from "react";
import { api, SendCancelled } from "../../api/client.ts";
import type {
	AgentRow,
	ChangesSummary,
	ReceiptState,
	TranscriptEvent,
} from "../../api/types.ts";
import {
	useAgent,
	useAgents,
	useReceipts,
	useSearch,
} from "../../data/hooks.ts";
import { RECEIPT_WORDS } from "../../lib/format.ts";
import type { PageProps } from "../../lib/registry.tsx";
import { hrefFor, navigate } from "../../lib/router.ts";
import { observer } from "../../lib/signals.ts";
import { approvalItem, can } from "../../lib/store.ts";
import { PageShell } from "../../mobile/ui/PageShell.tsx";
import { newNonce } from "../launch/state.ts";
import {
	conversation,
	handoffText,
	recordHandoff,
	sameWorkspace,
	saveHandoff,
} from "./model.ts";
import "./handoff.css";

const errText = (e: unknown) =>
	e instanceof Error ? e.message : "Could not complete the request.";
type Evidence = {
	events: TranscriptEvent[];
	changes?: ChangesSummary;
	incomplete: boolean;
};

async function evidence(
	id: string,
	selected: string | undefined,
	signal: AbortSignal,
): Promise<Evidence> {
	const changes = api.changes(id, "worktree").catch(() => undefined);
	const events: TranscriptEvent[] = [];
	let cursor: string | null = null;
	let available = true;
	for (let i = 0; i < 8; i++) {
		const page = await api.transcript(id, cursor, null, signal);
		available &&= page.available;
		const seen = new Set(events.map((event) => event.id));
		events.push(...page.events.filter((event) => !seen.has(event.id)));
		cursor = page.cursor;
		const anchor = selected
			? events.find((event) => event.id === selected)
			: events
					.filter(
						(event) =>
							!event.sidechain &&
							event.kind === "text" &&
							(event.role === "user" || event.role === "assistant"),
					)
					.sort((a, b) => b.ts - a.ts)[0];
		if (
			!cursor ||
			(anchor &&
				events.some(
					(event) =>
						event.role === "user" &&
						!event.sidechain &&
						event.kind === "text" &&
						event.ts <= anchor.ts,
				))
		)
			break;
	}
	return {
		events: events.sort((a, b) => a.ts - b.ts),
		changes: await changes,
		incomplete:
			!available ||
			(!!selected && !events.some((event) => event.id === selected)),
	};
}

type Attempt = { id: string; at: number; target: string; body: string };
type Result = {
	id: string;
	target: string;
	state?: ReceiptState;
	detail?: string | null;
};
const attemptLimit = 9 * 60_000;

function readAttempt(key: string): Attempt | null {
	try {
		return JSON.parse(sessionStorage.getItem(key) ?? "null") as Attempt | null;
	} catch {
		return null;
	}
}

function HandoffReview({
	source,
	event,
}: {
	source: AgentRow;
	event?: string;
}) {
	const [query, setQuery] = useState("");
	const search = useSearch(can("search") ? query : "");
	const list = useAgents({ selector: "*" });
	const targets = (
		query.trim() ? (search.data?.agents ?? []) : list.items
	).filter(
		(agent) =>
			agent.id !== source.id &&
			!agent.archived &&
			agent.status !== "gone" &&
			agent.sessionFrom !== "folder",
	);
	const originalFirst = [...targets].sort(
		(a, b) =>
			Number(sameWorkspace(source, b)) - Number(sameWorkspace(source, a)),
	);
	const attemptKey = `pulsar:handoff-attempt:${JSON.stringify([source.id, event])}`;
	const [attempt, setAttempt] = useState(() => readAttempt(attemptKey));
	const [targetId, setTargetId] = useState(attempt?.target ?? "");
	const target = targets.find((item) => item.id === targetId);
	const [body, setBody] = useState(attempt?.body ?? "");
	const [files, setFiles] = useState<number | null>(null);
	const [loading, setLoading] = useState(true);
	const [notice, setNotice] = useState("");
	const [sourceEvent, setSourceEvent] = useState(event);
	const [error, setError] = useState("");
	const [working, setWorking] = useState(false);
	const [result, setResult] = useState<Result | null>(null);
	const liveReceipt = useReceipts(result?.id ?? null).data?.items[0];
	const receiptState = liveReceipt?.state ?? result?.state;
	const receiptDetail = liveReceipt?.detail ?? result?.detail;
	const pending = approvalItem(source.id);
	const prompt =
		pending?.approval?.state === "pending"
			? pending.approval.prompt
			: undefined;
	const outstanding =
		prompt?.kind === "question"
			? prompt.questions.map((question) => question.question).join("\n")
			: ((pending?.approval?.state === "pending"
					? pending?.title
					: undefined) ??
				source.needsYou?.detail ??
				undefined);
	const manualText = () =>
		handoffText(source, [], event, undefined, outstanding);
	useEffect(() => {
		const controller = new AbortController();
		void evidence(source.id, event, controller.signal)
			.then(
				(data) => {
					if (controller.signal.aborted) return;
					setSourceEvent(
						event ??
							data.events.findLast(
								(item) =>
									!item.sidechain &&
									item.kind === "text" &&
									item.role === "user",
							)?.id,
					);
					setFiles(
						data.changes?.available && data.changes.agent === source.id
							? data.changes.total
							: null,
					);
					if (!attempt)
						setBody(
							handoffText(
								source,
								data.events,
								event,
								data.changes,
								outstanding,
							),
						);
					if (data.incomplete)
						setNotice(
							"The selected transcript evidence is unavailable. Add the context you want to send.",
						);
				},
				() => {
					if (controller.signal.aborted) return;
					if (!attempt) setBody(manualText());
					setNotice(
						"The transcript could not be loaded. Add the context you want to send.",
					);
				},
			)
			.finally(() => {
				if (!controller.signal.aborted) setLoading(false);
			});
		return () => controller.abort();
	}, [source.id, event]);

	useEffect(() => {
		if (
			result &&
			receiptState &&
			!["failed", "refused", "nacked", "unknown"].includes(receiptState)
		)
			recordHandoff({
				source: source.id,
				event: sourceEvent,
				destination: result.target,
			});
	}, [result, receiptState, source.id, sourceEvent]);

	function remember(value: Attempt | null) {
		setAttempt(value);
		try {
			if (value) sessionStorage.setItem(attemptKey, JSON.stringify(value));
			else sessionStorage.removeItem(attemptKey);
		} catch {}
	}

	async function send(next: Attempt) {
		setWorking(true);
		setError("");
		remember(next);
		try {
			const response = await api.send({
				ids: [next.target],
				body: next.body,
				priority: "normal",
				clientId: next.id,
			});
			if (
				!response.messageId ||
				response.total !== 1 ||
				response.drift ||
				response.reconfirm
			) {
				remember(null);
				setError(
					"The destination changed. Select an available session and review again.",
				);
				return;
			}
			const id = response.messageId;
			const found = await api.receipts(id).then(
				(page) => page.items[0],
				() => undefined,
			);
			setResult({
				id,
				target: next.target,
				state: found?.state,
				detail: found?.detail,
			});
			remember(null);
		} catch (e) {
			if (e instanceof SendCancelled) remember(null);
			else
				setError(
					`${errText(e)} If the send reached Pulsar, retrying this same request checks its receipt without sending it again.`,
				);
		} finally {
			setWorking(false);
		}
	}

	function newAgent() {
		try {
			const handoff = newNonce();
			saveHandoff(handoff, {
				source: source.id,
				event: sourceEvent,
				body,
				files,
				sourceMachine: source.machineId,
				sourceCwd: source.cwd,
			});
			navigate({
				view: "page",
				name: "new",
				params: {
					handoff,
					...(source.machine ? { machine: source.machine } : {}),
					...(source.cwd ? { cwd: source.cwd } : {}),
				},
			});
		} catch (e) {
			setError(errText(e));
		}
	}

	return (
		<div className="handoff">
			<p>
				<a href={hrefFor(conversation(source.id, sourceEvent))}>
					Open source conversation
				</a>
			</p>
			{loading ? (
				<p role="status">Reading source evidence…</p>
			) : (
				<>
					{notice && <p role="status">{notice}</p>}
					<label htmlFor="handoff-text">Review and edit the handoff</label>
					<textarea
						id="handoff-text"
						rows={12}
						value={body}
						maxLength={16000}
						disabled={!!attempt || !!result}
						onChange={(e) => setBody(e.currentTarget.value)}
					/>
					{result ? (
						<div role="status">
							<p>
								{receiptState
									? RECEIPT_WORDS[receiptState]
									: "Handoff accepted by Pulsar"}
							</p>
							{receiptDetail && <p>{receiptDetail}</p>}
							<a href={hrefFor(conversation(result.target))}>
								Open destination conversation
							</a>
						</div>
					) : (
						<>
							{can("search") && (
								<label>
									Find a destination
									<input
										type="search"
										value={query}
										disabled={!!attempt}
										onChange={(e) => setQuery(e.currentTarget.value)}
									/>
								</label>
							)}
							<label htmlFor="handoff-target">Existing destination</label>
							<select
								id="handoff-target"
								value={targetId}
								disabled={!!attempt}
								onChange={(e) => setTargetId(e.currentTarget.value)}
							>
								<option value="">Choose a session</option>
								{originalFirst.map((agent) => (
									<option key={agent.id} value={agent.id}>
										{agent.name} · {agent.harness} · {agent.machine || "local"}
										{sameWorkspace(source, agent) ? " · Original worktree" : ""}
									</option>
								))}
							</select>
							{!query.trim() && list.hasNextPage && (
								<button
									type="button"
									className="d-btn"
									disabled={!!attempt || list.isFetchingNextPage}
									onClick={() => void list.fetchNextPage()}
								>
									Load more sessions
								</button>
							)}
							{target && (
								<p>Destination workspace: {target.cwd || "Unavailable"}</p>
							)}
							{target && files !== 0 && !sameWorkspace(source, target) && (
								<p role="status">
									{files === null
										? "Source worktree changes could not be verified."
										: `${files} uncommitted source paths were found.`}{" "}
									The handoff sends text. The destination does not receive
									source files.
								</p>
							)}
							<div className="handoff-actions">
								<button
									type="button"
									className="d-btn primary"
									disabled={!body.trim() || working || !target || !!attempt}
									onClick={() =>
										target &&
										void send({
											id: newNonce(),
											target: target.id,
											at: Date.now(),
											body,
										})
									}
								>
									Send reviewed handoff
								</button>
								{can("launch") && (
									<button
										type="button"
										className="d-btn"
										disabled={!body.trim() || !!attempt}
										onClick={newAgent}
									>
										Choose a new agent
									</button>
								)}
								{attempt && !working && (
									<button
										type="button"
										className="d-btn"
										onClick={() => {
											if (Date.now() - attempt.at < attemptLimit)
												void send(attempt);
											else
												setError(
													"The retry window ended. Check the destination conversation before starting another handoff.",
												);
										}}
									>
										Retry same send
									</button>
								)}
							</div>
						</>
					)}
					{error && <p role="alert">{error}</p>}
				</>
			)}
		</div>
	);
}

const Review = observer(({ params }: PageProps) => {
	const { data: source, isError } = useAgent(params.source || null);
	if (!source)
		return (
			<p role="status">
				{isError || !params.source
					? "Source conversation unavailable."
					: "Loading source conversation…"}
			</p>
		);
	return (
		<HandoffReview
			key={JSON.stringify([source.id, params.event])}
			source={source}
			event={params.event}
		/>
	);
});

export default function HandoffDesktop(props: PageProps) {
	return (
		<section className="d-page">
			<h1>Hand off</h1>
			<Review {...props} />
		</section>
	);
}

export function HandoffPhone(props: PageProps) {
	return (
		<PageShell
			title="Hand off"
			route={{ view: "page", name: "handoff", params: props.params }}
		>
			<Review {...props} />
		</PageShell>
	);
}
