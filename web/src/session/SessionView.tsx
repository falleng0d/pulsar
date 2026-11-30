import { lazy, Suspense, useEffect, useMemo } from "react";
import type { AgentRow } from "../api/types.ts";
import { PromptInline, promptCallId } from "../approval/PromptInline.tsx";
import { Composer } from "../components/Composer.tsx";
import { useAgent, useLiveEvent, useTranscript } from "../data/index.ts";
import { Slot } from "../lib/registry.tsx";
import { hrefFor, navigate, route } from "../lib/router.ts";
import { observer } from "../lib/signals.ts";
import {
	approvalItem,
	findAgent,
	rememberAgent,
	terminalItem,
} from "../lib/store.ts";
import { ConversationView, TranscriptSkeleton } from "./ConversationView.tsx";
import { Transcript, type TranscriptProps } from "./Transcript.tsx";
import {
	ConversationLoadError,
	TranscriptMissingNotice,
} from "./TranscriptMissing.tsx";
import { useSessionNotice } from "./use-session-notice.ts";
import { useTranscriptWindow } from "./use-transcript-window.tsx";

const TerminalCard = lazy(() => import("../approval/TerminalCard.tsx"));

function SessionViewImpl({
	id,
	mobile,
	inline,
	messageActions,
}: {
	id: string;
	/**
	 * The platform shell draws the header and the approval surface itself
	 * (desktop: components/desktop/SessionDesktop.tsx; phone: mobile/AgentPage.tsx).
	 */
	mobile: boolean;
	/** Shown after the last turn (the desktop's approval notice). */
	inline?: React.ReactNode;
	/** Per-message actions (copy...); see Transcript's `messageActions`. */
	messageActions?: TranscriptProps["messageActions"];
}) {
	// The transcript lives in the query cache (data/hooks.ts useTranscript):
	// a revisit or a hover prefetch shows it at once, refetching behind it,
	// and an optimistic send lands in it.
	const live = findAgent(id);
	const row = useAgent(id).data;
	const agent: AgentRow | null = row ?? live;
	useSessionNotice(id);
	useLiveEvent("sessionRekey", ({ from, to }) => {
		const selected = route.peek();
		if (id === from && selected.view === "agent" && selected.id === from)
			navigate({ ...selected, id: to }, { replace: true, animated: false });
	});
	const t = useTranscript(id);
	const events = t.events;
	const loading = t.isPending;
	const available = t.available && (agent?.hasTranscript ?? true);
	// Why there is no transcript, from the page (never from a cached row
	// alone). A fresh row whose harness keeps none settles it for a daemon
	// too old to say `missing: unsupported`.
	const missing =
		t.missing && row?.hasTranscript === false ? "unsupported" : t.missing;
	useEffect(() => {
		if (row) rememberAgent(row);
	}, [row]);
	const { windowed, streaming, loadEarlier, hasEarlier, pill } =
		useTranscriptWindow(id, t);
	const att = approvalItem(id);
	// The prompt card: at the call that raised it, else after the last turn.
	const ap = att?.approval;
	const callId = useMemo(
		() => (ap ? promptCallId(windowed, ap) : null),
		[windowed, ap?.requestId],
	);
	const prompt = att && ap ? <PromptInline item={att} mobile={mobile} /> : null;
	// A prompt only the terminal answers: read-only, after the last turn.
	const term = prompt ? undefined : terminalItem(id);
	const promptAt = useMemo(
		() => (callId && prompt ? { callId, node: prompt } : null),
		[callId, att, ap?.state, ap?.outcome, mobile],
	);
	const last = windowed[windowed.length - 1];
	const working = agent?.state === "busy" && last?.role === "user";

	return (
		<section
			className={`session${mobile ? " mobile" : ""}`}
			aria-label={`Session ${agent?.name ?? ""}`}
		>
			{agent?.conversationTitle && agent.conversationTitle !== agent.name && (
				<p className="session-conversation-title">{agent.conversationTitle}</p>
			)}
			<ConversationView
				variant={mobile ? "phone" : "desktop"}
				label={`Conversation with ${agent?.name ?? "agent"}`}
				pill={pill}
			>
				{hasEarlier && (
					<button
						type="button"
						className="ds-load-earlier load-earlier"
						onClick={loadEarlier}
					>
						Load earlier messages
					</button>
				)}
				{loading && events.length === 0 && (
					<TranscriptSkeleton variant={mobile ? "phone" : "desktop"} />
				)}
				{t.error && !t.data && (
					<ConversationLoadError
						error={t.error}
						machine={agent?.machine}
						offlineHint="Messages you send will wait and arrive when it’s back."
						fallback="Couldn't load this session"
						onRetry={() => void t.refetch()}
					/>
				)}
				{agent && missing && !loading && events.length === 0 && (
					<TranscriptMissingNotice
						key={id}
						missing={missing}
						harness={agent.harness}
						subject="agent"
						variant={mobile ? "phone" : "desktop"}
						onRetry={() => void t.refetch()}
					/>
				)}
				<Transcript
					events={windowed}
					variant={mobile ? "phone" : "desktop"}
					agent={agent}
					streamingIds={streaming}
					working={working}
					messageActions={messageActions}
					promptAt={promptAt}
				/>
				{!promptAt && prompt}
				{term && (
					<Suspense fallback={null}>
						<TerminalCard item={term} mobile={mobile} />
					</Suspense>
				)}
				{inline}
			</ConversationView>
			{agent?.archived && <ArchivedSession key={id} agent={agent} />}
			{agent && !agent.archived && (
				<Composer
					key={agent.id}
					target={{ kind: "agent", agent }}
					showTo={!mobile}
					compact={mobile}
					placeholder={mobile ? "Message" : `Message ${agent.name}…`}
					autofocus={!mobile}
					bubbleReceipts={agent.hasTranscript && available}
				/>
			)}
		</section>
	);
}

const ResumeSession = lazy(
	() => import("../features/launch/ResumeSession.tsx"),
);

function ArchivedSession({ agent }: { agent: AgentRow }) {
	return (
		<div className="ds-banner" role="status">
			<span>Saved conversation · Session closed</span>
			<Slot name="session.archive" agent={agent} />
			{agent.openSessions?.map((open) => (
				<p key={open.id}>
					<a href={hrefFor({ view: "agent", id: open.id })}>Open {open.name}</a>
				</p>
			))}
			{agent.capabilities?.resume && (
				<Suspense fallback={null}>
					<ResumeSession agent={agent} />
				</Suspense>
			)}
		</div>
	);
}

export default observer(SessionViewImpl);
