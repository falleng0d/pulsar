import { createRequire } from "node:module";
import { join } from "node:path";
import {
	ANTIGRAVITY_SESSION_ID,
	antigravityConversations,
} from "../harnesses/antigravity-ident.ts";
import { message } from "../harnesses/antigravity-proto.ts";
import type { InterruptOutcome } from "../harnesses/types.ts";
import { processStart } from "../processes.ts";
import type { Agent } from "../types.ts";

type Turn = { index: number; timestamp: string };

/** The indexed user-step number and the provider timestamp distinguish turns even after a rewind. */
export function nativeUserTurn(
	session: string,
	directory = antigravityConversations(),
): Turn | null {
	if (!ANTIGRAVITY_SESSION_ID.test(session)) return null;
	const { DatabaseSync } = createRequire(import.meta.url)(
		"node:sqlite",
	) as typeof import("node:sqlite");
	let db: InstanceType<typeof DatabaseSync> | undefined;
	try {
		db = new DatabaseSync(join(directory, `${session}.db`), { readOnly: true });
		const row = db
			.prepare(
				"SELECT idx, substr(metadata, 1, 128) AS header FROM steps WHERE step_type = 14 ORDER BY idx DESC LIMIT 1",
			)
			.get();
		if (
			!row ||
			typeof row.idx !== "number" ||
			row.idx < 0 ||
			!(row.header instanceof Uint8Array)
		)
			return null;
		// Field 1 of step metadata is its timestamp, before any variable-length metadata.
		const raw = row.header;
		if (raw[0] !== 10 || !raw[1] || raw[1] > 24 || raw[1] + 2 > raw.length)
			return null;
		const stamp = raw.subarray(2, 2 + raw[1]);
		const seconds = message(stamp).get(1);
		if (typeof seconds !== "number" || seconds <= 0) return null;
		return { index: row.idx, timestamp: Buffer.from(stamp).toString("hex") };
	} catch {
		return null;
	} finally {
		db?.close();
	}
}

interface Pending {
	pid: number;
	birth: string;
	session: string;
	key: Turn;
	expires: number;
}
const TIMEOUT = 30 * 60 * 1000;
export class NativeHookStops {
	private readonly pending = new Map<string, Pending>();
	has(id: string) {
		const hit = this.pending.get(id);
		if (hit && hit.expires > Date.now()) return true;
		this.pending.delete(id);
		return false;
	}
	async request(agent: Agent, root: Agent): Promise<InterruptOutcome> {
		const via = "native-hook";
		const pid = root.pid;
		const session = agent.sessionId;
		const key = session && nativeUserTurn(session);
		const birth = pid && (await processStart(pid, "user"));
		if (
			!pid ||
			!birth ||
			!key ||
			!session ||
			(root.meta.processStart && root.meta.processStart !== birth)
		)
			return {
				result: "unsupported",
				via,
				detail: "Antigravity could not verify the current turn.",
			};
		// Check again after reading process identity: never bind a pending click to another turn.
		const current = nativeUserTurn(session);
		if (
			!current ||
			current.index !== key.index ||
			current.timestamp !== key.timestamp
		)
			return {
				result: "not-running",
				via,
				detail: "The selected turn already ended.",
			};
		for (const id of this.pending.keys()) this.has(id);
		this.pending.set(agent.id, {
			pid,
			birth,
			session,
			key,
			expires: Date.now() + TIMEOUT,
		});
		return {
			result: "pending",
			via,
			detail: "Stop requested at the next Antigravity invocation boundary.",
		};
	}

	consume(
		agent: Agent,
		pid: number,
		birth: string | null,
		phase: unknown,
		initial: unknown,
		invocation: unknown,
	): boolean {
		if (!this.has(agent.id)) return false;
		const p = this.pending.get(agent.id)!;
		if (
			p.pid !== pid ||
			!birth ||
			birth !== p.birth ||
			agent.sessionId !== p.session
		) {
			this.pending.delete(agent.id);
			return false;
		}
		const now = nativeUserTurn(p.session);
		if (
			!now ||
			now.index !== p.key.index ||
			now.timestamp !== p.key.timestamp ||
			phase === "end"
		) {
			this.pending.delete(agent.id);
			return false;
		}
		if (
			phase !== "post" ||
			typeof initial !== "number" ||
			!Number.isSafeInteger(initial) ||
			initial <= now.index ||
			typeof invocation !== "number" ||
			!Number.isSafeInteger(invocation) ||
			invocation < 0
		)
			return false;
		this.pending.delete(agent.id);
		return true;
	}
}
