import { useEffect, useRef, useState } from "react";
import { hasSessionToken, request } from "../../api/client.ts";
import type { AgentRow } from "../../api/types.ts";
import { registerSlot } from "../../lib/registry.tsx";
import { can } from "../../lib/store.ts";
import { toast } from "../../lib/toast.ts";
import { proveHuman } from "../../prove/state.ts";

type State = {
	available?: boolean;
	shared: boolean;
	revision: number;
	url?: string;
};

export function Share({ agent }: { agent: AgentRow }) {
	const path = `/agents/${encodeURIComponent(agent.id)}/sharing`;
	const [state, setState] = useState<State>();
	const [confirming, setConfirming] = useState(false);
	const dialog = useRef<HTMLDialogElement>(null);
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		const controller = new AbortController();
		setState(undefined);
		void request<State>(path, { signal: controller.signal })
			.then((s) => {
				if (!controller.signal.aborted) setState(s);
			})
			.catch(() => {});
		return () => controller.abort();
	}, [path]);
	useEffect(() => {
		if (confirming) dialog.current?.showModal();
	}, [confirming]);
	if (!state || state.available === false) return null;
	if (state.url)
		return (
			<a className="share-link" href={state.url}>
				Open shared session
			</a>
		);
	async function change() {
		if (!state || busy) return;
		setConfirming(false);
		setBusy(true);
		try {
			if (!hasSessionToken() && (await proveHuman("act")) !== "proven") return;
			setState(
				await request<State>(path, {
					method: "PUT",
					body: { shared: !state.shared, revision: state.revision },
				}),
			);
		} catch (error) {
			void toast(String(error), { tone: "error" });
			setState(await request<State>(path).catch(() => undefined));
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			{confirming && (
				<dialog
					ref={dialog}
					className="share-confirm"
					aria-label={state.shared ? "Stop sharing" : "Share session"}
					onClose={() => setConfirming(false)}
				>
					<h2>
						{state.shared
							? `Make ${agent.name} personal?`
							: `Share ${agent.name}?`}
					</h2>
					<p>
						{state.shared
							? "Teammates and their agents will lose access. Messages they have already read and actions already in progress cannot be recalled."
							: "People and agents admitted by this server can read the full conversation and send instructions. Teammates can approve actions that use this agent’s files, shell, and credentials."}
					</p>
					<footer>
						<button type="button" onClick={() => dialog.current?.close()}>
							Cancel
						</button>
						<button
							type="button"
							className="share-confirm-action"
							onClick={() => {
								dialog.current?.close();
								void change();
							}}
						>
							{state.shared ? "Make personal" : "Confirm sharing"}
						</button>
					</footer>
				</dialog>
			)}
			<button
				className="share-trigger"
				type="button"
				aria-pressed={state.shared}
				disabled={busy}
				aria-haspopup="dialog"
				onClick={() => setConfirming(true)}
			>
				{state.shared ? "Shared" : "Share session"}
			</button>
			{state.shared && (
				<a
					className="share-link"
					href={`/shared#${encodeURIComponent(agent.id)}`}
				>
					Shared sessions
				</a>
			)}
		</>
	);
}
registerSlot("session.header", {
	id: "sharing",
	only: "desktop",
	component: ({ agent }) =>
		can("session-sharing") ? <Share key={agent.id} agent={agent} /> : null,
});
