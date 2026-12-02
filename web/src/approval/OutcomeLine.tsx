import {
	CircleCheckIcon,
	CircleMinusIcon,
	CircleSlashIcon,
	ClockIcon,
} from "lucide-react";
import { useState } from "react";
import { hrefFor, route } from "../lib/router.ts";
import { nextAttention } from "./attention.ts";
import { openAttention } from "./focus.ts";

export const awaitingProvider = (outcome: string) =>
	outcome.startsWith("Answer submitted. Waiting for provider confirmation.");
export const unconfirmedProvider = (outcome: string) =>
	outcome.startsWith("Provider did not confirm your answer.");

/** An answered prompt in the conversation: one line where its card was. */
export function OutcomeLine({
	outcome,
	denied,
	next,
}: {
	outcome: string;
	denied?: boolean;
	next?: string;
}) {
	const no =
		denied ||
		/^(Denied|Declined|Keep|Expired|Already answered: (Denied|Declined))/i.test(
			outcome,
		);
	return (
		<>
			<p
				className={`prompt-outcome${no ? " no" : ""}`}
				role="status"
				id="approval"
			>
				{awaitingProvider(outcome) ? (
					<ClockIcon aria-hidden="true" />
				) : unconfirmedProvider(outcome) ||
					/^(Connection closed|Closed:)/.test(outcome) ? (
					<CircleMinusIcon aria-hidden="true" />
				) : no ? (
					<CircleSlashIcon aria-hidden="true" />
				) : (
					<CircleCheckIcon aria-hidden="true" />
				)}
				<span>{outcome}</span>
			</p>
			{next && <NextRequest requestId={next} />}
		</>
	);
}

export function NextRequest({ requestId }: { requestId: string }) {
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState("");
	async function next() {
		const from = hrefFor(route.peek());
		setBusy(true);
		setNotice("");
		try {
			const [{ queryClient }, { defs }] = await Promise.all([
				import("../data/hooks.ts"),
				import("../data/queries.ts"),
			]);
			const { items } = await queryClient.fetchQuery({
				...defs.attention(),
				staleTime: 0,
			});
			if (from !== hrefFor(route.peek())) return;
			const item = nextAttention(items, requestId, Date.now());
			if (item) await openAttention(item, true);
			else setNotice("No more requests to answer here.");
		} catch {
			setNotice("Couldn’t check requests. Try again.");
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="prompt-next">
			<button
				type="button"
				className="d-btn sm"
				disabled={busy}
				onClick={() => void next()}
			>
				{busy ? "Checking requests…" : "Next request"}
			</button>
			{notice && <span role="status">{notice}</span>}
		</div>
	);
}
