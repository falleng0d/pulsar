import { useLayoutEffect, useRef, useState } from "react";
import { request } from "../../api/client.ts";
import type { AttentionItem, CatchUpItem } from "../../api/types.ts";
import { attentionAction } from "../../approval/attention.ts";
import { openAttention } from "../../approval/focus.ts";
import { useLive } from "../../data/hooks.ts";
import { age } from "../../lib/format.ts";
import type { PageProps } from "../../lib/registry.tsx";
import { route } from "../../lib/router.ts";
import { observer } from "../../lib/signals.ts";
import {
	catchUpRoute,
	openResult,
	openReview,
	saveRead,
} from "./navigation.ts";
import { TurnReview } from "./TurnReview.tsx";

function groupResults(items: CatchUpItem[]) {
	const groups = new Map<string, CatchUpItem[]>();
	for (const item of items) {
		const project = item.project || "No project";
		const group = groups.get(project);
		if (group) group.push(item);
		else groups.set(project, [item]);
	}
	return groups;
}

function scrollFrame(row: HTMLElement) {
	return row.closest("ion-content") ?? row.closest(".d-scroll");
}

function remember(row: HTMLElement) {
	const frame = scrollFrame(row);
	if (!frame) return;
	history.replaceState(
		{
			...history.state,
			catchUpPosition: {
				id: row.dataset.conversation,
				at: row.dataset.result,
				top:
					row.getBoundingClientRect().top - frame.getBoundingClientRect().top,
			},
		},
		"",
	);
}

export const Feed = observer(function Feed() {
	const query = useLive({
		queryKey: ["catch-up"],
		queryFn: () =>
			request<{
				items: CatchUpItem[];
				requests: AttentionItem[];
				loading?: boolean;
				coverage?: { recovering: number; unavailable: string[] };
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
	const root = useRef<HTMLElement>(null);
	const current = route.value;
	const visible =
		current.view === "page" &&
		current.name === catchUpRoute.name &&
		!current.arg;
	useLayoutEffect(() => {
		const position = history.state?.catchUpPosition;
		if (!visible || !data || !position || !root.current) return;
		const section = root.current;
		const frameElement = scrollFrame(section);
		if (!frameElement) return;
		const restore = async () => {
			const phone = section.closest("ion-content");
			const scroll = phone ? await phone.getScrollElement() : frameElement;
			if (
				!scroll ||
				!section.isConnected ||
				history.state?.catchUpPosition?.at !== position.at
			)
				return;
			const rows = [
				...section.querySelectorAll<HTMLElement>("[data-conversation]"),
			];
			const row =
				rows.find((el) => el.dataset.conversation === position.id) ??
				rows.find((el) => Number(el.dataset.result) <= Number(position.at)) ??
				rows.at(-1);
			if (row) {
				scroll.scrollTop +=
					row.getBoundingClientRect().top -
					frameElement.getBoundingClientRect().top -
					position.top;
				row.querySelector("button")?.focus({ preventScroll: true });
			}
			history.replaceState({ ...history.state, catchUpPosition: null }, "");
		};
		const frame = requestAnimationFrame(() => void restore());
		return () => cancelAnimationFrame(frame);
	}, [visible, data]);
	return (
		<section ref={root} className="d-page catch-up">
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
											onClick={() => void openAttention(r)}
										>
											<span className="d-card-text">
												<strong>{r.title}</strong>
												<span className="d-card-sub">
													{r.agent.name} · {r.agent.machine}
												</span>
											</span>
											<span className="d-btn sm">{attentionAction(r)}</span>
										</button>
									</li>
								))}
							</ul>
						</>
					)}
					{data.items.length > 0 && (
						<>
							<h2>Unread results</h2>
							{[...groupResults(data.items)].map(([project, items]) => (
								<section className="catch-up-project" key={project}>
									<h3>{project}</h3>
									<ul className="d-card">
										{items.map((item) => (
											<li
												key={item.id}
												data-conversation={item.id}
												data-result={item.at}
											>
												<button
													type="button"
													className="d-card-row"
													onClick={(e) => {
														const row = e.currentTarget.closest("li");
														if (row) remember(row);
														openResult(item);
													}}
												>
													<span className="d-card-text">
														<strong>{item.name}</strong>
														<span className="d-card-sub">
															{[
																item.machine,
																age(item.at),
																item.failed ? "Failed" : null,
															]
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
												<div className="catch-up-actions">
													<button
														type="button"
														className="d-btn sm"
														onClick={(e) => {
															const row = e.currentTarget.closest("li");
															if (row) remember(row);
															openReview(item);
														}}
													>
														Review turn
													</button>
													<button
														type="button"
														className="d-btn sm"
														onClick={() => void mark(item)}
													>
														Mark read
													</button>
												</div>
											</li>
										))}
									</ul>
								</section>
							))}
						</>
					)}
					{data.coverage?.recovering ? (
						<p role="status">
							Recovering missed results from {data.coverage.recovering}{" "}
							{data.coverage.recovering === 1
								? "conversation"
								: "conversations"}
							…
						</p>
					) : data.loading ? (
						<p role="status">Checking conversations…</p>
					) : null}
					{!!data.coverage?.unavailable.length && (
						<p role="status">
							Some conversation history is unavailable on{" "}
							{data.coverage.unavailable.join(", ")}.
						</p>
					)}
					{!data.loading &&
						!data.coverage?.recovering &&
						!data.coverage?.unavailable.length &&
						!data.items.length &&
						!data.requests.length && (
							<p>No unread results or pending requests.</p>
						)}
				</>
			)}
		</section>
	);
});
export default function CatchUp({ arg, params }: PageProps) {
	return (
		<main className="d-scroll">
			<header className="d-page-head">
				<h1 className="d-title">{arg ? "Review turn" : "Catch up"}</h1>
			</header>
			{arg && params.at ? <TurnReview id={arg} at={params.at} /> : <Feed />}
		</main>
	);
}
