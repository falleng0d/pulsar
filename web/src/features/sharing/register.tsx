import { useEffect, useState } from "react";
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
	if (!state || state.available === false) return null;
	if (state.url) return <a href={state.url}>Open shared session</a>;
	async function change() {
		if (!state || busy) return;
		if (!state.shared && !confirming) {
			setConfirming(true);
			return;
		}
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
				<p>
					Everyone admitted by this server can read the full history, send
					instructions, and approve actions with this agent’s file, shell, and
					credential access.{" "}
					<button type="button" onClick={() => setConfirming(false)}>
						Cancel
					</button>
				</p>
			)}
			<button
				type="button"
				aria-pressed={state.shared}
				disabled={busy}
				onClick={() => void change()}
			>
				{state.shared
					? "Shared"
					: confirming
						? "Confirm sharing"
						: "Share session"}
			</button>
			{state.shared && (
				<a href={`/shared#${encodeURIComponent(agent.id)}`}>Shared sessions</a>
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
