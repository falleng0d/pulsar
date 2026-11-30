import type { InterruptResult } from "../http/wire.ts";

/** One Stop request per observed turn. Sending session/cancel has no ACP reply. */
export class AcpTurnStop {
	private request?: Promise<InterruptResult>;
	private resolve?: (result: InterruptResult) => void;

	send(cancel: () => Promise<void>): Promise<InterruptResult> {
		if (this.request) return this.request;
		this.request = new Promise<InterruptResult>((resolve, reject) => {
			// Reply before the daemon's three-second extension deadline.
			const timer = setTimeout(() => resolve("pending"), 1500);
			timer.unref();
			this.resolve = (result) => {
				clearTimeout(timer);
				resolve(result);
			};
			void cancel().catch((error) => {
				clearTimeout(timer);
				reject(error);
			});
		});
		return this.request;
	}

	ended(reason?: unknown) {
		this.resolve?.(
			reason === "cancelled"
				? "interrupted"
				: typeof reason === "string" && reason
					? "not-running"
					: "pending",
		);
	}
}
