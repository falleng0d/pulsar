import {
	lazy,
	Suspense,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { ApiError, hasSessionToken, request } from "../../api/client.ts";
import type {
	AgentModes,
	Approval,
	ControlResult,
	DecideResponse,
	QueueItem,
	StopResult,
	TranscriptPage,
} from "../../api/types.ts";
import { AgentAvatar, harnessName } from "../../components/ui/agent-avatar.tsx";
import { prove } from "../../prove/flow.ts";

import "./shared.css";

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
	const [sessions, setSessions] = useState<Session[]>();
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
	const session = sessions?.find((s) => s.id === chosen);
	return (
		<main className="team-page">
			<header className="team-nav">
				<div className="team-nav-inner">
					<img src="/icon-192.png" alt="" width="32" height="32" />
					<strong>Pulsar</strong>
					<span className="team-divider" aria-hidden="true" />
					<h1>Shared sessions</h1>
					<label className="team-picker">
						<span>Session</span>
						<select
							aria-label="Session"
							value={session?.id ?? ""}
							onChange={(e) => {
								choose(e.target.value);
								history.replaceState(
									null,
									"",
									e.target.value
										? `#${encodeURIComponent(e.target.value)}`
										: location.pathname,
								);
							}}
						>
							<option value="">Select a session</option>
							{sessions?.map((s) => (
								<option key={s.id} value={s.id}>
									{s.name} · {s.harness}
								</option>
							))}
						</select>
					</label>
				</div>
			</header>
			<div className="team-content">
				{error && <p role="alert">{error}</p>}
				{!session && !error && (
					<p className="team-empty" role="status">
						{!sessions
							? "Loading shared sessions…"
							: chosen
								? "This session is no longer shared here."
								: sessions.length
									? "Choose a session to open its conversation."
									: "No sessions are shared on this server."}
					</p>
				)}
				{session && (
					<Conversation key={session.id + session.revision} session={session} />
				)}
			</div>
		</main>
	);
}

function Conversation({ session }: { session: Session }) {
	const path = `/shared/${encodeURIComponent(session.id)}`;
	const [verified, setVerified] = useState(hasSessionToken);
	const [older, setOlder] = useState<TranscriptPage>();
	const [queue, setQueue] = useState<Queued[]>([]);
	const [notice, setNotice] = useState("");
	const [pane, setPane] = useState<"conversation" | "controls">("conversation");
	const [refreshKey, refreshAfterAction] = useState(0);
	const [loadError, setLoadError] = useState("");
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
					setLoadError("");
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
					setLoadError(String(e));
				}
			}
		}
		void refresh();
		const timer = setInterval(() => void refresh(), 3000);
		return () => {
			controller.abort();
			clearInterval(timer);
		};
	}, [path, session.revision, verified, refreshKey]);
	async function act(fn: () => Promise<unknown>) {
		if (busy) return;
		setBusy(true);
		setNotice("");
		setError("");
		try {
			await fn();
			refreshAfterAction((i) => i + 1);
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
	function decide(prompt: Approval, body: Record<string, unknown>) {
		return act(async () => {
			const result = await request<DecideResponse>(
				`${path}/approvals/${encodeURIComponent(prompt.requestId)}`,
				{
					method: "POST",
					body: {
						...body,
						inputHash: prompt.inputHash,
						revision: session.revision,
					},
				},
			);
			setPrompts((current) =>
				current.map((item) =>
					item.requestId === prompt.requestId ? result.approval : item,
				),
			);
			setNotice(
				result.won
					? "Decision recorded."
					: "This request was already answered.",
			);
		});
	}
	const cursor = older ? older.cursor : page?.cursor;
	const events = new Map(
		[...(older?.events ?? []), ...(page?.events ?? [])].map((e) => [e.id, e]),
	);
	const log = useRef<HTMLDivElement>(null);
	const following = useRef(true);
	const pending = prompts.filter((p) => p.state === "pending").length;
	useLayoutEffect(() => {
		const el = log.current;
		if (el && following.current) el.scrollTop = el.scrollHeight;
	}, [page, verified, pane]);
	const control = async (op: string, params: Record<string, string>) => {
		const result = await request<ControlResult>(`${path}/act`, {
			method: "POST",
			body: { op, params, revision: session.revision },
		});
		if (result.result !== "ok") throw new Error(result.detail ?? result.result);
	};
	return (
		<section className="team-room">
			<header className="team-heading">
				<AgentAvatar harness={session.harness} size="lg" />
				<div>
					<h2>{session.name}</h2>
					<small>{harnessName(session.harness)}</small>
				</div>
			</header>
			{notice && <p role="status">{notice}</p>}
			{(error || loadError) && <p role="alert">{error || loadError}</p>}
			{!verified ? (
				<div className="team-lock">
					<h3>Verify your identity</h3>
					<p>
						Use your passkey to read this conversation and control the agent.
					</p>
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
				</div>
			) : (
				<div className="team-layout" data-pane={pane}>
					<nav className="team-tabs" aria-label="Session view">
						<button
							type="button"
							aria-pressed={pane === "conversation"}
							onClick={() => setPane("conversation")}
						>
							Conversation
						</button>
						<button
							type="button"
							aria-pressed={pane === "controls"}
							onClick={() => setPane("controls")}
						>
							Controls {pending > 0 && <span>{pending} pending</span>}
						</button>
					</nav>
					<section className="team-chat" aria-label="Conversation">
						<h3>Conversation</h3>
						<div
							className="team-log"
							ref={log}
							// biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users must be able to scroll transcript history.
							tabIndex={0}
							aria-label="Conversation history"
							role="region"
							onScroll={(e) => {
								const el = e.currentTarget;
								following.current =
									el.scrollHeight - el.scrollTop - el.clientHeight < 32;
							}}
						>
							{!events.size && (
								<p className="team-muted">
									{page ? "No messages yet." : "Loading conversation…"}
								</p>
							)}
							{cursor && (
								<button
									type="button"
									disabled={busy}
									onClick={() =>
										void act(async () => {
											following.current = false;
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
								<article className="team-event" data-role={e.role} key={e.id}>
									<header>
										<strong>
											{e.from ||
												(e.role === "assistant"
													? session.name
													: e.role === "user"
														? "Operator"
														: e.role)}
										</strong>
										<time dateTime={new Date(e.ts).toISOString()}>
											{new Date(e.ts).toLocaleTimeString([], {
												hour: "2-digit",
												minute: "2-digit",
											})}
										</time>
									</header>
									<p>{e.text || e.tool?.summary || e.tool?.name || e.kind}</p>
								</article>
							))}
						</div>
						<div className="team-composer">
							<textarea
								placeholder={`Message ${session.name}…`}
								aria-label="Message"
								readOnly={busy}
								value={draft}
								onChange={(e) => setDraft(e.target.value)}
							/>
							<div className="team-actions">
								<button
									className="team-primary"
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
							</div>
						</div>
					</section>
					<aside className="team-sidebar" aria-label="Agent controls">
						<section className="team-panel">
							<h3>Approvals</h3>
							{page && !prompts.length && (
								<p className="team-muted">No approval requests.</p>
							)}
							{prompts.map((p) => (
								<article className="team-approval" key={p.requestId}>
									<strong>{p.tool}</strong>
									<Suspense
										fallback={<pre>{JSON.stringify(p.input, null, 2)}</pre>}
									>
										<SharedPrompt
											approval={p}
											harness={session.harness}
											disabled={busy}
											submit={(answer) =>
												void decide(p, {
													decision: "answer",
													answer,
												})
											}
										/>
									</Suspense>
									{p.readOnly && p.state === "pending" && (
										<p className="team-muted">
											Answer in the agent’s own interface.
										</p>
									)}
									<div className="team-actions">
										{!!p.sessionRules?.length &&
											p.state === "pending" &&
											!p.readOnly && (
												<button
													type="button"
													disabled={busy}
													onClick={() =>
														void decide(p, {
															decision: "allow-session",
															sessionRules: p.sessionRules,
														})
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
														className={
															decision === "deny" ? "team-deny" : "team-primary"
														}
														key={decision}
														disabled={busy}
														onClick={() => void decide(p, { decision })}
													>
														{decision === "allow-once" ? "Allow once" : "Deny"}
													</button>
												)))}
									</div>
								</article>
							))}
						</section>
						{queue.length > 0 && (
							<details className="team-panel">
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
													!(action === "withdraw"
														? q.canWithdraw
														: q.canPromote)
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
						<details className="team-panel">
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
								placeholder="/command"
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
					</aside>
				</div>
			)}
		</section>
	);
}
