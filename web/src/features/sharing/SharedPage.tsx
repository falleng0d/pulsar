import { lazy, Suspense, useEffect, useState } from "react";
import { ApiError, hasSessionToken, request } from "../../api/client.ts";
import type {
	AgentModes,
	Approval,
	ControlResult,
	QueueItem,
	StopResult,
	TranscriptPage,
} from "../../api/types.ts";
import { prove } from "../../prove/flow.ts";

const SharedPrompt = lazy(() =>
	import("../../interactions/InteractionCard.tsx").then((m) => ({
		default: m.SharedPrompt,
	})),
);
type Session = { id: string; name: string; harness: string; revision: number };

type Queued = Pick<
	QueueItem,
	"messageId" | "body" | "state" | "canWithdraw" | "canPromote"
> & { name?: string };
export function SharedPage() {
	const [sessions, setSessions] = useState<Session[]>([]);
	const [chosen, choose] = useState(() => {
		try {
			return decodeURIComponent(location.hash.slice(1));
		} catch {
			return "";
		}
	});
	const [error, setError] = useState("");
	useEffect(() => {
		const controller = new AbortController();
		async function refresh() {
			try {
				const result = await request<{ sessions: Session[] }>("/shared", {
					signal: controller.signal,
				});
				if (!controller.signal.aborted) {
					setSessions(result.sessions);
					setError("");
				}
			} catch (e) {
				if (!controller.signal.aborted) {
					setSessions([]);
					setError(String(e));
				}
			}
		}
		void refresh();
		const timer = setInterval(() => void refresh(), 3000);
		return () => {
			controller.abort();
			clearInterval(timer);
		};
	}, []);
	const session = sessions.find((s) => s.id === chosen);
	return (
		<main className="mx-auto max-w-3xl space-y-4 p-5">
			<h1>Shared sessions</h1>
			{error && <p role="alert">{error}</p>}
			<select
				aria-label="Session"
				value={session?.id ?? ""}
				onChange={(e) => choose(e.target.value)}
			>
				<option value="">Select a session</option>
				{sessions.map((s) => (
					<option key={s.id} value={s.id}>
						{s.name} · {s.harness}
					</option>
				))}
			</select>
			{session && (
				<Conversation key={session.id + session.revision} session={session} />
			)}
		</main>
	);
}

function Conversation({ session }: { session: Session }) {
	const path = `/shared/${encodeURIComponent(session.id)}`;
	const [verified, setVerified] = useState(hasSessionToken);
	const [older, setOlder] = useState<TranscriptPage>();
	const [queue, setQueue] = useState<Queued[]>([]);
	const [notice, setNotice] = useState("");
	const [modes, setModes] = useState<AgentModes>();
	const [command, setCommand] = useState("");
	const [page, setPage] = useState<TranscriptPage>();
	const [prompts, setPrompts] = useState<Approval[]>([]);
	const [draft, setDraft] = useState("");
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (!verified) return;
		const controller = new AbortController();
		async function refresh() {
			try {
				const q = `?revision=${session.revision}`;
				const result = await Promise.all([
					request<TranscriptPage>(`${path}/transcript${q}`, {
						signal: controller.signal,
					}),
					request<Queued[]>(`${path}/queue${q}`, { signal: controller.signal }),
					request<Approval[]>(`${path}/approvals${q}`, {
						signal: controller.signal,
					}),
				]);
				if (!controller.signal.aborted) {
					setPage(result[0]);
					setPrompts(result[2]);
					setQueue(result[1]);
				}
			} catch (e) {
				if (!controller.signal.aborted) {
					setPage(undefined);
					setOlder(undefined);
					setQueue([]);
					setModes(undefined);
					if (e instanceof ApiError && e.code === "session_required")
						setVerified(false);
					setPrompts([]);
					setError(String(e));
				}
			}
		}
		void refresh();
		const timer = setInterval(() => void refresh(), 3000);
		return () => {
			controller.abort();
			clearInterval(timer);
		};
	}, [path, session.revision, verified]);
	async function act(fn: () => Promise<unknown>) {
		if (busy) return;
		setBusy(true);
		setNotice("");
		setError("");
		try {
			await fn();
		} catch (e) {
			setError(String(e));
		} finally {
			setBusy(false);
		}
	}
	const post = (suffix: string, body: Record<string, unknown>) =>
		request(path + suffix, {
			method: "POST",
			body: { ...body, revision: session.revision },
		});
	const cursor = older ? older.cursor : page?.cursor;
	const events = new Map(
		[...(older?.events ?? []), ...(page?.events ?? [])].map((e) => [e.id, e]),
	);
	const control = async (op: string, params: Record<string, string>) => {
		const result = await request<ControlResult>(`${path}/act`, {
			method: "POST",
			body: { op, params, revision: session.revision },
		});
		if (result.result !== "ok") throw new Error(result.detail ?? result.result);
	};
	return (
		<section className="space-y-3">
			<h2>{session.name}</h2>
			{notice && <p role="status">{notice}</p>}
			{error && <p role="alert">{error}</p>}
			{!verified ? (
				<button
					type="button"
					disabled={busy}
					onClick={() =>
						void act(async () => {
							await prove(true);
							setVerified(true);
						})
					}
				>
					Prove human
				</button>
			) : (
				<>
					{cursor && (
						<button
							type="button"
							disabled={busy}
							onClick={() =>
								void act(async () => {
									const previous = await request<TranscriptPage>(
										`${path}/transcript?revision=${session.revision}&cursor=${encodeURIComponent(cursor)}`,
									);
									setOlder({
										...previous,
										cursor: previous.cursor,
										events: [
											...previous.events,
											...(older?.events ?? []),
											...(page?.events ?? []),
										],
									});
								})
							}
						>
							Load earlier messages
						</button>
					)}
					{Array.from(events.values()).map((e) => (
						<article key={e.id}>
							<strong>{e.from ?? e.role}</strong>
							<pre className="whitespace-pre-wrap">{e.text}</pre>
						</article>
					))}
					{prompts.map((p) => (
						<article key={p.requestId}>
							<strong>{p.tool}</strong>
							<Suspense
								fallback={<pre>{JSON.stringify(p.input, null, 2)}</pre>}
							>
								<SharedPrompt
									approval={p}
									harness={session.harness}
									disabled={busy}
									submit={(answer) =>
										void act(() =>
											post(`/approvals/${encodeURIComponent(p.requestId)}`, {
												decision: "answer",
												inputHash: p.inputHash,
												answer,
											}),
										)
									}
								/>
							</Suspense>
							{!!p.sessionRules?.length &&
								p.state === "pending" &&
								!p.readOnly && (
									<button
										type="button"
										disabled={busy}
										onClick={() =>
											void act(() =>
												post(`/approvals/${encodeURIComponent(p.requestId)}`, {
													decision: "allow-session",
													sessionRules: p.sessionRules,
													inputHash: p.inputHash,
												}),
											)
										}
									>
										Allow for session · {p.sessionRules.join(", ")}
									</button>
								)}
							{p.outcome ??
								(p.state === "pending" &&
									!p.readOnly &&
									(!p.kind || p.kind === "permission") &&
									["allow-once", "deny"].map((decision) => (
										<button
											type="button"
											key={decision}
											disabled={busy}
											onClick={() =>
												void act(() =>
													post(
														`/approvals/${encodeURIComponent(p.requestId)}`,
														{ decision, inputHash: p.inputHash },
													),
												)
											}
										>
											{decision === "allow-once" ? "Allow once" : "Deny"}
										</button>
									)))}
						</article>
					))}
					{queue.length > 0 && (
						<details>
							<summary>Queued ({queue.length})</summary>
							{queue.map((q) => (
								<article key={q.messageId}>
									<strong>{q.name}</strong>
									<p>{q.body}</p>
									<p>{q.state}</p>
									{(["withdraw", "promote"] as const).map((action) => (
										<button
											key={action}
											type="button"
											disabled={
												busy ||
												!(action === "withdraw" ? q.canWithdraw : q.canPromote)
											}
											onClick={() =>
												void act(() =>
													post("/act", {
														op: `queue.${action}`,
														params: { messageId: q.messageId },
													}),
												)
											}
										>
											{action === "withdraw" ? "Cancel delivery" : "Send now"}
										</button>
									))}
								</article>
							))}
						</details>
					)}
					<details>
						<summary>Session controls</summary>
						<button
							type="button"
							disabled={busy}
							onClick={() =>
								void act(async () =>
									setModes(
										await request<AgentModes>(
											`${path}/modes?revision=${session.revision}`,
										),
									),
								)
							}
						>
							Show modes
						</button>
						{modes?.reason && <p>{modes.reason}</p>}
						{modes?.modes.map((mode) => (
							<button
								type="button"
								key={mode.id}
								disabled={busy || !modes.canSwitch}
								onClick={() =>
									void act(() => control("agents.mode", { mode: mode.id }))
								}
							>
								{mode.label}
							</button>
						))}
						<input
							aria-label="Slash command"
							value={command}
							onChange={(e) => setCommand(e.target.value)}
						/>
						<button
							type="button"
							disabled={busy || !command.startsWith("/")}
							onClick={() =>
								void act(async () => {
									await control("agents.command", { line: command });
									setCommand("");
								})
							}
						>
							Run command
						</button>
					</details>
					<textarea
						aria-label="Message"
						value={draft}
						onChange={(e) => setDraft(e.target.value)}
					/>
					<button
						type="button"
						disabled={busy || !draft.trim()}
						onClick={() =>
							void act(async () => {
								await post("/send", { body: draft });
								setDraft("");
								setNotice("Message sent.");
							})
						}
					>
						Send
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={() =>
							void act(async () => {
								const result = (await post("/stop", {})) as StopResult;
								setNotice(result.detail || result.result);
							})
						}
					>
						Stop turn
					</button>
				</>
			)}
		</section>
	);
}
