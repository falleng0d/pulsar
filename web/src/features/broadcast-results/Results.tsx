import { useInfiniteQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { receiptLabel } from "../../../../src/receipt-label.ts";
import { ApiError, api } from "../../api/client.ts";
import { queryClient, useReceipts } from "../../data/hooks.ts";
import { RECEIPT_WORDS } from "../../lib/format.ts";
import type { PageProps } from "../../lib/registry.tsx";
import { navigate } from "../../lib/router.ts";
import "./results.css";

export function Audience({ id }: { id: string }) {
	const live = useReceipts(id);
	const heading = useId();
	const older = useInfiniteQuery(
		{
			queryKey: ["broadcast-recipients", id, live.data?.nextCursor],
			initialPageParam: live.data?.nextCursor ?? "",
			queryFn: ({ pageParam }) => api.receipts(id, pageParam),
			getNextPageParam: (page) => page.nextCursor ?? undefined,
			enabled: false,
		},
		queryClient,
	);
	const selectionKey = `pulsar.broadcast.selection:${id}`;
	const [selected, setSelected] = useState<string[]>(() => {
		try {
			const saved: unknown = JSON.parse(
				sessionStorage.getItem(selectionKey) ?? "[]",
			);
			if (Array.isArray(saved))
				return saved.filter((id): id is string => typeof id === "string");
		} catch {}
		return [];
	});
	function saveSelection(next: string[]) {
		setSelected(next);
		try {
			if (next.length)
				sessionStorage.setItem(selectionKey, JSON.stringify(next));
			else sessionStorage.removeItem(selectionKey);
		} catch {}
	}
	if (!live.data)
		return live.error ? (
			<div className="broadcast-detail">
				<p role="alert">
					{live.error instanceof ApiError && live.error.code === "not_found"
						? "This broadcast is unavailable."
						: "Couldn’t load broadcast results."}
				</p>
				<button
					type="button"
					className="d-btn"
					onClick={() => void live.refetch()}
				>
					Retry loading receipts
				</button>
			</div>
		) : (
			<p className="broadcast-detail" role="status">
				Loading receipts…
			</p>
		);
	const rows = new Map(live.data.items.map((row) => [row.agentId, row]));
	for (const page of older.data?.pages ?? [])
		for (const row of page.items)
			if (!rows.has(row.agentId)) rows.set(row.agentId, row);
	return (
		<div className="broadcast-detail">
			<blockquote>{live.data.message.body}</blockquote>
			<h2 id={heading}>Recipients · {live.data.total}</h2>
			<ul aria-labelledby={heading}>
				{Array.from(rows.values(), (row) => (
					<li key={row.agentId}>
						<label>
							<input
								type="checkbox"
								checked={selected.includes(row.agentId)}
								onChange={(e) =>
									saveSelection(
										e.target.checked
											? [...selected, row.agentId]
											: selected.filter((id) => id !== row.agentId),
									)
								}
							/>
							<span>
								<strong>{row.agentName}</strong>
								<small>
									{row.machine} ·{" "}
									{receiptLabel(row) === "unconfirmed"
										? "Delivery unknown"
										: RECEIPT_WORDS[row.state]}
								</small>
								{row.reply && <span>{row.reply}</span>}
							</span>
						</label>
					</li>
				))}
			</ul>
			{older.isError && <p role="alert">Couldn’t load more recipients.</p>}
			{(older.data ? older.hasNextPage : live.data.nextCursor) && (
				<button
					type="button"
					className="d-btn"
					disabled={older.isFetching}
					onClick={() => void older.fetchNextPage()}
				>
					{older.isFetchingNextPage
						? "Loading more recipients…"
						: older.isError
							? "Retry more recipients"
							: "Load more recipients"}
				</button>
			)}
			{selected.length > 0 && (
				<footer>
					<button
						type="button"
						className="d-btn"
						onClick={() => saveSelection([])}
					>
						Clear selection
					</button>
					<button
						type="button"
						className="d-btn primary"
						onClick={() => navigate({ view: "ids", ids: selected })}
					>
						Write follow-up to {selected.length}
					</button>
				</footer>
			)}
		</div>
	);
}
export default function Results({ arg }: PageProps) {
	return (
		<main className="broadcast-report">
			<h1>Broadcast results</h1>
			<Audience key={arg} id={arg} />
		</main>
	);
}
