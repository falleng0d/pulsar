import type { CatchUpItem, TurnSummary } from "../http/wire.ts";
import type { Store } from "../store.ts";
import { type Agent, isFolderGuess } from "../types.ts";
import type { Principal } from "./caller.ts";
import { isLocalSubagentId, splitAddress } from "./pool.ts";
import { archiveAddress } from "./session-history.ts";
import type { Transcripts } from "./transcripts.ts";
import { transcriptTurns } from "./turn-summary.ts";

const REFRESH_MS = 60_000;
const UNKNOWN_SETTLE_MS = 5_000;
const SEED_BATCH = 64;

/** Keep native archives and their live processes on the same conversation address. */
export function catchUpConversation(agent: Agent): string {
	const remote = splitAddress(agent.id);
	if (remote)
		return agent.meta.catchUpConversation
			? `${remote.machineId}/${agent.meta.catchUpConversation}`
			: agent.id;
	return isLocalSubagentId(agent.id)
		? agent.id
		: (archiveAddress(agent) ?? agent.id);
}

type StoredTurn = CatchUpItem & { turnId?: string; resultAt?: number };

export class CatchUp {
	private seeding: Promise<void> | null = null;
	private readonly refreshed = new Map<string, number>();
	private readonly store: Store;
	private readonly now: () => number;

	constructor(store: Store, now = Date.now) {
		this.store = store;
		this.now = now;
		store.db.exec(`
			CREATE TABLE IF NOT EXISTS catch_up_turn (
				agent TEXT NOT NULL, at INTEGER NOT NULL, value TEXT NOT NULL,
				PRIMARY KEY (agent, at)
			);
			CREATE INDEX IF NOT EXISTS catch_up_prompt
				ON catch_up_turn(agent, json_extract(value, '$.turnId'));
			CREATE INDEX IF NOT EXISTS catch_up_event
				ON catch_up_turn(agent, json_extract(value, '$.event'));
			CREATE TABLE IF NOT EXISTS catch_up_read (
				login TEXT NOT NULL, agent TEXT NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (login, agent)
			);
			CREATE TABLE IF NOT EXISTS catch_up_shown (
				login TEXT NOT NULL, agent TEXT NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (login, agent)
			);
		`);
	}

	get loading() {
		return this.seeding !== null;
	}

	record(
		agent: Agent,
		at: number,
		summary: TurnSummary,
		failed = false,
		conversation?: string,
	) {
		this.save(
			agent,
			conversation ?? catchUpConversation(agent),
			at,
			summary,
			failed,
			false,
		);
	}

	private save(
		agent: Agent,
		id: string,
		at: number,
		summary: TurnSummary,
		failed: boolean,
		seeded: boolean,
	) {
		if (!summary.error && !summary.text && !summary.files && !failed) return;
		const db = this.store.db;
		const matching = db
			.prepare(`
			SELECT at, value FROM catch_up_turn WHERE agent=? AND (
				json_extract(value, '$.turnId')=? OR json_extract(value, '$.event')=?
			) ORDER BY at LIMIT 1
		`)
			.get(id, summary.turnId ?? null, summary.event ?? null);
		const base = Math.max(0, Math.trunc(summary.resultAt || at));
		const occupied = db.prepare(
			"SELECT 1 FROM catch_up_turn WHERE agent=? AND at=?",
		);
		let position = matching ? Number(matching.at) : base;
		if (matching && seeded) return;
		if (!matching && (summary.turnId || summary.event))
			while (occupied.get(id, position)) position++;

		const prior = matching
			? (JSON.parse(String(matching.value)) as StoredTurn)
			: undefined;
		const item: StoredTurn = {
			id,
			at: position,
			name: agent.name,
			machine: agent.machine ?? "",
			project: agent.project,
			text:
				summary.error ||
				summary.text ||
				(failed ? "Turn failed" : prior?.text || "Files changed"),
			files: summary.files ?? prior?.files ?? 0,
			event: summary.event ?? prior?.event,
			turnId: summary.turnId ?? prior?.turnId,
			resultAt: prior?.resultAt ?? base,
		};
		db.prepare("INSERT OR REPLACE INTO catch_up_turn VALUES (?, ?, ?)").run(
			id,
			position,
			JSON.stringify(item),
		);
	}

	/** Backfill results already in the transcript and sessions with only polling. */
	async seed(
		agents: Agent[],
		transcripts: Pick<Transcripts, "page">,
		as: Principal,
	) {
		if (this.seeding) return this.seeding;
		const now = this.now();
		const candidates = new Map<string, Agent>();
		for (const agent of agents) {
			if (isFolderGuess(agent)) continue;
			const id = catchUpConversation(agent);
			if (now - (this.refreshed.get(id) ?? -Infinity) < REFRESH_MS) continue;
			const prior = candidates.get(id);
			if (!prior || (prior.status === "gone" && agent.status !== "gone"))
				candidates.set(id, agent);
		}
		if (!candidates.size) return;
		const pending = [...candidates].slice(0, SEED_BATCH);
		const earliest = this.store.db.prepare(
			"SELECT MIN(COALESCE(json_extract(value, '$.resultAt'), at)) AS at FROM catch_up_turn WHERE agent=?",
		);
		const worker = async () => {
			for (let entry = pending.pop(); entry; entry = pending.pop()) {
				const [id, agent] = entry;
				try {
					const target = splitAddress(agent.id) ? id : agent.id;
					const page = await transcripts.page(target, null, as);
					if (!page.available || id !== catchUpConversation(agent)) continue;
					const turns = transcriptTurns(
						page.events,
						agent.status !== "busy",
					).filter(
						(turn) =>
							agent.status !== "unknown" ||
							now - turn.resultAt! >= UNKNOWN_SETTLE_MS,
					);
					const known = earliest.get(id)?.at;
					const unseen = known == null ? turns.slice(-1) : turns;
					for (const turn of unseen) {
						const at = turn.resultAt!;
						if (known == null || at >= Number(known))
							this.save(agent, id, at, turn, Boolean(turn.error), true);
					}
				} catch {
					// A disconnected peer or a rotated transcript can be read on a later visit.
				} finally {
					this.refreshed.delete(id);
					this.refreshed.set(id, this.now());
					if (this.refreshed.size > 10_000)
						this.refreshed.delete(this.refreshed.keys().next().value!);
				}
			}
		};
		this.seeding = Promise.all([worker(), worker(), worker()])
			.then(() => undefined)
			.finally(() => {
				this.seeding = null;
			});
		return this.seeding;
	}

	list(login: string): CatchUpItem[] {
		const db = this.store.db;
		// A shown row is fixed until a read advances that operator's cursor.
		db.prepare(`DELETE FROM catch_up_shown WHERE login=? AND at<=(
			SELECT at FROM catch_up_read r WHERE r.login=catch_up_shown.login AND r.agent=catch_up_shown.agent
		)`).run(login);
		db.prepare(`INSERT OR IGNORE INTO catch_up_shown
			SELECT ?,t.agent,CASE WHEN r.at IS NULL THEN MAX(t.at) ELSE MIN(t.at) END
			FROM catch_up_turn t LEFT JOIN catch_up_read r ON r.agent=t.agent AND r.login=?
			WHERE r.at IS NULL OR t.at>r.at GROUP BY t.agent
		`).run(login, login);
		return db
			.prepare(`
			SELECT t.value FROM catch_up_shown s JOIN catch_up_turn t
			ON t.agent=s.agent AND t.at=s.at WHERE s.login=? ORDER BY t.at DESC,t.agent
		`)
			.all(login)
			.map((row) => {
				const {
					turnId: _turnId,
					resultAt: _resultAt,
					...item
				} = JSON.parse(String(row.value)) as StoredTurn;
				return item;
			});
	}

	read(login: string, agent: string, at: number) {
		this.store.db
			.prepare(`INSERT INTO catch_up_read
			SELECT ?,agent,at FROM catch_up_turn WHERE agent=? AND at=?
			ON CONFLICT(login,agent) DO UPDATE SET at=MAX(at,excluded.at)
		`)
			.run(login, agent, at);
		this.store.db
			.prepare(`DELETE FROM catch_up_shown WHERE login=? AND agent=?
			AND at<=(SELECT at FROM catch_up_read WHERE login=? AND agent=?)
		`)
			.run(login, agent, login, agent);
	}
}
