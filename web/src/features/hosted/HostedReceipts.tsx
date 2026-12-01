import { useState } from "react";
import type {
	HostedProvider,
	HostedWriteReceipt,
} from "../../../../src/hosted/wire.ts";
import { api, ProveCancelled, request } from "../../api/client.ts";
import { observer, signal } from "../../lib/signals.ts";
import { hello } from "../../lib/store.ts";
import { providers, taskUrl } from "./providers.ts";

interface Source {
	machine: string;
	name: string;
	provider: HostedProvider;
	nonce: string;
	taskId?: string;
}

interface Entry extends Source {
	at: number;
	receipt: HostedWriteReceipt;
}

const KEY = "pulsar:hosted-requests";
const KEEP = 7 * 24 * 60 * 60_000;

function recent(): Entry[] {
	try {
		const entries: Entry[] = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
		return entries.filter(
			(entry) => entry?.provider in providers && Date.now() - entry.at < KEEP,
		);
	} catch {
		return [];
	}
}

const entries = signal(recent());

export function rememberHostedRequest(
	source: Source,
	receipt: HostedWriteReceipt,
) {
	const previous = entries.peek();
	const original = previous.find((entry) => entry.nonce === source.nonce);
	if (
		original?.receipt.state === "accepted" ||
		original?.receipt.state === "rejected"
	)
		return;
	const next = [
		{ ...(original ?? source), receipt, at: original?.at ?? Date.now() },
		...previous.filter(
			(entry) => entry.nonce !== source.nonce && Date.now() - entry.at < KEEP,
		),
	].slice(0, 30);
	entries.value = next;
	try {
		sessionStorage.setItem(KEY, JSON.stringify(next));
	} catch {}
}

function Receipt({ entry }: { entry: Entry }) {
	const [checking, setChecking] = useState(false);
	const [error, setError] = useState("");
	const { receipt } = entry;
	const href =
		receipt.state === "accepted"
			? taskUrl(receipt.url, entry.provider)
			: undefined;
	const status = {
		"not-found": "No receipt on the original machine",
		unknown: "Outcome unknown",
		rejected: "Request rejected",
		accepted: "Task accepted",
	}[receipt.state];

	async function check() {
		setChecking(true);
		setError("");
		const params = { action: "receipt" as const, nonce: entry.nonce };
		const target =
			entry.machine === hello.peek()?.machineId
				? {}
				: { machine: entry.machine };
		try {
			const result = await api.acting(
				"hosted.write",
				target,
				params,
				(assertion) =>
					request<HostedWriteReceipt>("/hosted", {
						method: "POST",
						body: {
							...target,
							params,
							...(assertion !== undefined && { assertion }),
						},
					}),
			);
			rememberHostedRequest(entry, result);
		} catch (e) {
			if (!(e instanceof ProveCancelled))
				setError(
					e instanceof Error ? e.message : "Could not check the request.",
				);
		} finally {
			setChecking(false);
		}
	}

	return (
		<li>
			<p>
				<strong>
					{providers[entry.provider].name} ·{" "}
					{entry.taskId ? "Follow-up" : "New task"}
				</strong>{" "}
				<span>on {entry.name}</span>
			</p>
			<p role="status">
				{status}
				{receipt.state === "accepted" && receipt.id ? ` · ${receipt.id}` : ""}
			</p>
			{href && (
				<a
					className="hosted-button"
					href={href}
					target="_blank"
					rel="noopener noreferrer"
				>
					Open in {providers[entry.provider].name}
				</a>
			)}
			{(receipt.state === "unknown" || receipt.state === "not-found") && (
				<button
					type="button"
					className="hosted-button"
					disabled={checking}
					onClick={() => void check()}
				>
					{checking ? "Checking…" : "Check request receipt"}
				</button>
			)}
			{error && <p role="alert">{error}</p>}
		</li>
	);
}

export const HostedReceipts = observer(function HostedReceipts() {
	const rows = entries.value;
	if (!rows.length) return null;
	return (
		<details className="hosted-connections">
			<summary>Recent requests</summary>
			<ul>
				{rows.map((entry) => (
					<Receipt key={entry.nonce} entry={entry} />
				))}
			</ul>
		</details>
	);
});
