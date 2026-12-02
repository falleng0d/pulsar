/** A lost handoff confirmation is terminal because a retry could send twice. */
export function receiptLabel(receipt: {
	state: string;
	detail?: string | null;
}): string {
	if (receipt.state === "unknown") return "unconfirmed";
	if (
		["nacked", "failed", "refused"].includes(receipt.state) &&
		/^(?:Delivery unknown:|Dirac did not confirm the whisper\. Delivery is unknown\.|Pi could no longer confirm the message; delivery is unknown$)/i.test(
			receipt.detail ?? "",
		)
	)
		return "unconfirmed";
	return receipt.state;
}
