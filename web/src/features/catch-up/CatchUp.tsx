import { useState } from "react";
import { request } from "../../api/client.ts";
import type { AttentionItem, CatchUpItem } from "../../api/types.ts";
import { openPrompt } from "../../approval/focus.ts";
import { useLive } from "../../data/hooks.ts";
import { age } from "../../lib/format.ts";
import { navigate } from "../../lib/router.ts";

let selected: CatchUpItem | undefined;
function saveRead(item: CatchUpItem) {
	return request("/catch-up/read", {
		method: "POST",
		body: { id: item.id, at: item.at },
	});
}
if (typeof window !== "undefined")
	window.addEventListener("pulsar:event-visible", (event) => {
		const detail = (event as CustomEvent<{ agentId: string; eventId: string }>)
			.detail;
		if (
			selected?.event &&
			selected.id === detail?.agentId &&
			selected.event === detail.eventId
		) {
			const item = selected;
			selected = undefined;
			void saveRead(item).catch(() => {}); // The server keeps it unread on failure.
		}
	});

export function Feed() {
	const query = useLive({
		queryKey: ["catch-up"],
		queryFn: () =>
			request<{
				items: CatchUpItem[];
				requests: AttentionItem[];
				loading?: boolean;
			}>("/catch-up"),
		poll: 5000,
	});
	const [retryItem, setRetryItem] = useState<CatchUpItem>();
	async function mark(item: CatchUpItem) {
		try {
			await saveRead(item);
			setRetryItem(undefined);
			await query.refetch();
		} catch {
			setRetryItem(item);
		}
	}
	const data = query.data;
	return (
		<section className="d-page catch-up">
			{(query.isError || retryItem) && (
				<p role="alert">
					{retryItem
						? "Couldn’t save your read position."
						: "Couldn’t load updates."}{" "}
					<button
						type="button"
						className="d-link"
						onClick={() => {
							if (retryItem) void mark(retryItem);
							else void query.refetch();
						}}
					>
						Retry
					</button>
				</p>
			)}
			{query.isPending && <p role="status">Loading updates…</p>}
			{data && (
				<>
					{data.requests.length > 0 && (
						<>
							<h2>Needs you</h2>
							<ul className="d-card">
								{data.requests.map((r) => (
									<li key={r.id}>
										<button
											className="d-card-row"
											type="button"
											onClick={() =>
												r.kind === "approval"
													? void openPrompt(r.approval?.agentId ?? r.agent.id)
													: navigate({ view: "agent", id: r.agent.id })
											}
										>
											<span className="d-card-text">
												<strong>{r.title}</strong>
												<span className="d-card-sub">
													{r.agent.name} · {r.agent.machine}
												</span>
											</span>
										</button>
									</li>
								))}
							</ul>
						</>
					)}
					{data.items.length > 0 && (
						<>
							<h2>Unread results</h2>
							<ul className="d-card">
								{data.items.map((item) => (
									<li key={item.id} data-conversation={item.id}>
										<button
											type="button"
											className="d-card-row"
											onClick={() => {
												const target = {
													view: item.id.includes("/sub:")
														? ("subagent" as const)
														: ("agent" as const),
													id: item.id,
													event: item.event,
												};
												selected = item;
												navigate(target);
											}}
										>
											<span className="d-card-text">
												<strong>{item.name}</strong>
												<span className="d-card-sub">
													{[item.project, item.machine, age(item.at)]
														.filter(Boolean)
														.join(" · ")}
												</span>
												<span>{item.text}</span>
												{item.files > 0 && (
													<span className="d-card-sub">
														{item.files}{" "}
														{item.files === 1
															? "file changed"
															: "files changed"}
													</span>
												)}
											</span>
										</button>
										<button
											type="button"
											className="d-btn sm"
											onClick={() => void mark(item)}
										>
											Mark read
										</button>
									</li>
								))}
							</ul>
						</>
					)}
					{data.loading && <p role="status">Checking conversations…</p>}
					{!data.loading && !data.items.length && !data.requests.length && (
						<p>No unread results or pending requests.</p>
					)}
				</>
			)}
		</section>
	);
}
export default function CatchUp() {
	return (
		<main className="d-scroll">
			<header className="d-page-head">
				<h1 className="d-title">Catch up</h1>
			</header>
			<Feed />
		</main>
	);
}
