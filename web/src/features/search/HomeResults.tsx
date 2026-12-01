/**
 * Home's "In messages" section (the home.search slot): while the search
 * field has a query, the best message hits under the filtered tree, and
 * "See all" to the search page with the same query.
 */
import { LoaderCircleIcon } from "lucide-react";
import { navigate } from "../../lib/router.ts";
import { observer } from "../../lib/signals.ts";
import { can } from "../../lib/store.ts";
import { GroupedList, ListItem } from "../../mobile/ui/GroupedList.tsx";
import {
	HitRow,
	SavedSessions,
	SearchRetry,
	SessionMatches,
	useMessageSearch,
} from "./results.tsx";

const SHOWN = 4;

function HomeResults({ query }: { query: string }) {
	const q = query.trim();
	const result = useMessageSearch(q, !can("search"));
	if (!q) return null;
	const openSearch = () =>
		navigate({ view: "page", name: "search", params: { q } });
	const hits = result.kind === "done" ? result.res.hits : [];
	const more = (
		<ListItem
			className="msr-all"
			link
			linkComponent="button"
			title={
				hits.length > SHOWN
					? `See all ${hits.length} messages`
					: "Open in search"
			}
			onClick={openSearch}
		/>
	);
	return (
		<div className="msr-home">
			<SessionMatches query={q} titlesOnly />
			<SavedSessions query={q} />
			{result.kind === "idle" ? (
				<GroupedList label="Search">{more}</GroupedList>
			) : (
				<div data-testid="home-messages">
					<GroupedList title="In messages" label="In messages">
						{result.kind === "loading" && (
							<ListItem
								title={
									<span className="msr-state is-row" role="status">
										<LoaderCircleIcon className="msr-spin" aria-hidden="true" />
										Searching messages…
									</span>
								}
							/>
						)}
						{result.kind === "error" && (
							<ListItem
								title={
									<SearchRetry retry={result.retry}>
										Could not search messages.
									</SearchRetry>
								}
							/>
						)}
						{result.kind === "done" &&
							!result.res.partial &&
							hits.length === 0 && (
								<ListItem
									title={
										<span className="msr-state is-row" role="status">
											No messages match
										</span>
									}
								/>
							)}
						{result.kind === "done" &&
							hits
								.slice(0, SHOWN)
								.map((hit) => (
									<HitRow
										key={`${hit.agentId}#${hit.eventId}`}
										hit={hit}
										res={result.res}
										q={q}
									/>
								))}
						{result.kind === "done" && result.res.partial && (
							<ListItem
								title={
									<SearchRetry
										retry={result.retry}
									>{`Could not search ${result.res.missing?.join(", ") || "one or more machines"}.`}</SearchRetry>
								}
							/>
						)}
						{more}
					</GroupedList>
				</div>
			)}
		</div>
	);
}

export default observer(HomeResults);
