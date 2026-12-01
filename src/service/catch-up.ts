import type { CatchUpItem, TurnSummary } from "../http/wire.ts";
import type { Store } from "../store.ts";
import type { Agent } from "../types.ts";
import type { Principal } from "./caller.ts";
import { archiveAddress } from "./session-history.ts";
import type { Transcripts } from "./transcripts.ts";
import { summarizeTurn } from "./turn-summary.ts";

export class CatchUp {
	private seeding: Promise<void> | null = null;
	private refreshed = 0;

	private readonly store: Store;
	constructor(store: Store) {
		this.store = store;
		store.db.exec(`
			CREATE TABLE IF NOT EXISTS catch_up_turn (
				agent TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL,
				PRIMARY KEY (agent, at)
			);
			CREATE TABLE IF NOT EXISTS catch_up_read (
				login TEXT NOT NULL, agent TEXT NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (login, agent)
			);
		`);
	}

	record(agent: Agent, at: number, summary: TurnSummary, failed = false) {
		if (!summary.error && !summary.text && !summary.files && !failed) return;
		const id = agent.id.includes("/")
			? agent.id
			: (archiveAddress(agent) ?? agent.id);
		const item: CatchUpItem = {
			id,
			at,
			name: agent.name,
			machine: agent.machine ?? "",
			project: agent.project,
			text:
				summary.error ||
				summary.text ||
				(failed ? "Turn failed" : "Files changed"),
			files: summary.files ?? 0,
			event: summary.event,
		};
		this.store.db
			.prepare("INSERT OR REPLACE INTO catch_up_turn VALUES (?, ?, ?)")
			.run(id, at, JSON.stringify(item));
	}

	/** Seed sessions that were open before this daemon saw a finished turn. */
	async seed(agents: Agent[], transcripts: Transcripts, as: Principal) {
		if (this.seeding) return this.seeding;
		if (Date.now() - this.refreshed < 60_000) return;
		const pending = agents.filter(
			(a) =>
				!this.store.db
					.prepare("SELECT 1 FROM catch_up_turn WHERE agent=? LIMIT 1")
					.get(archiveAddress(a) ?? a.id),
		);
		const worker = async () => {
			for (let agent = pending.pop(); agent; agent = pending.pop()) {
				try {
					const page = await transcripts.page(agent.id, null, as);
					const result = page.events.findLast(
						(e) =>
							!e.sidechain &&
							e.role === "assistant" &&
							e.kind === "text" &&
							e.text.trim(),
					);
					if (result)
						this.record(
							agent,
							result.ts,
							summarizeTurn(
								page.events.slice(0, page.events.indexOf(result) + 1),
								false,
							),
						);
				} catch {
					// An offline peer or a closed session can be retried on the next visit.
				}
			}
		};
		this.seeding = Promise.all([worker(), worker(), worker()])
			.then(() => {
				this.refreshed = Date.now();
			})
			.finally(() => {
				this.seeding = null;
			});
		return this.seeding;
	}

	list(login: string): CatchUpItem[] {
		// First visit shows the latest result per conversation. A read marker then
		// exposes the first unseen result so that a busy agent cannot skip a turn.
		return this.store.db
			.prepare(`SELECT t.value FROM catch_up_turn t JOIN (
			SELECT t.agent, CASE WHEN r.at IS NULL THEN MAX(t.at) ELSE MIN(t.at) END AS at
			FROM catch_up_turn t LEFT JOIN catch_up_read r ON r.agent=t.agent AND r.login=?
			WHERE r.at IS NULL OR t.at>r.at GROUP BY t.agent
		) n ON t.agent=n.agent AND t.at=n.at ORDER BY t.at DESC`)
			.all(login)
			.map((row) => JSON.parse(String(row.value)) as CatchUpItem);
	}

	read(login: string, agent: string, at: number) {
		this.store.db
			.prepare(`INSERT INTO catch_up_read
			SELECT ?,agent,at FROM catch_up_turn WHERE agent=? AND at=?
			ON CONFLICT(login,agent) DO UPDATE SET at=MAX(at,excluded.at)`)
			.run(login, agent, at);
	}
}
