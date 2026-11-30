import { lstat, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { processStart } from "../processes.ts";
import { parsePush } from "../push-frame.ts";
import { paneRoots } from "../tmux.ts";
import { toolAction } from "../transcripts/activity.ts";
import type {
	ImageResult,
	ImageType,
	TranscriptEvent,
	TranscriptPage,
} from "../transcripts/types.ts";
import { antigravityChildSupport } from "./antigravity-children.ts";
import {
	ANTIGRAVITY_SESSION_ID,
	antigravityConversations,
	antigravityIdent,
	antigravityProcess,
	nativeAntigravityPid,
	nativeAntigravityProcesses,
} from "./antigravity-ident.ts";
import {
	antigravityImageRef,
	antigravityImageSelector,
	antigravityImages,
} from "./antigravity-images.ts";
import {
	hasAntigravityPane,
	interruptAntigravity,
	wakeAntigravityPane,
} from "./antigravity-pane.ts";
import { fields, message, utf8 } from "./antigravity-proto.ts";
import {
	antigravitySummaries,
	savedAntigravitySummary,
} from "./antigravity-status.ts";
import { antigravityStepEvents } from "./antigravity-steps.ts";
import { antigravityModel } from "./antigravity-usage.ts";
import type { HarnessDriver } from "./types.ts";

const PAGE_SIZE = 100;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const MAX_USER_PAYLOAD_BYTES = 12 * 1024 * 1024;
const MAX_MEDIA_PAGE_BYTES = 16 * 1024 * 1024;
interface Step {
	idx: number;
	step_type: number;
	step_payload: Uint8Array;
}

function antigravityEvents(
	sessionId: string,
	row: Step,
	includeImages: boolean,
): TranscriptEvent[] {
	try {
		const root = fields(row.step_payload);
		const clock = message(message(root.get(5)).get(1));
		const seconds = clock.get(1);
		if (
			typeof seconds !== "number" ||
			!Number.isSafeInteger(seconds) ||
			seconds <= 0
		)
			return [];
		const nanos = clock.get(2);
		const base = {
			id: `${sessionId}#${row.idx}`,
			ts:
				seconds * 1000 +
				(typeof nanos === "number" && nanos < 1e9
					? Math.floor(nanos / 1e6)
					: 0),
		};
		const events: TranscriptEvent[] = [];
		if (row.step_type === 14 || row.step_type === 15) {
			const user = row.step_type === 14;
			const input = root.get(user ? 19 : 20);
			const text = utf8(message(input).get(user ? 2 : 1));
			const images =
				user && includeImages
					? antigravityImages(input).map((image) =>
							antigravityImageRef(base.id, image),
						)
					: [];
			if (text || images.length)
				events.push({
					...base,
					role: user ? "user" : "assistant",
					kind: "text",
					text,
					...(images.length ? { images } : {}),
				});
		}
		return [...events, ...antigravityStepEvents(row.step_type, root, base)];
	} catch {
		return [];
	}
}

function openAntigravityDb(path: string) {
	const { DatabaseSync } = createRequire(import.meta.url)(
		"node:sqlite",
	) as typeof import("node:sqlite");
	return new DatabaseSync(path, { readOnly: true });
}

function exactAntigravityDb(
	db: ReturnType<typeof openAntigravityDb>,
	session: string,
) {
	try {
		return !!db
			.prepare("SELECT 1 FROM trajectory_meta WHERE cascade_id = ? LIMIT 1")
			.get(session);
	} catch {
		return false;
	}
}

export function antigravityPage(
	path: string,
	sessionId: string,
	cursor: string | null,
	pageSize = PAGE_SIZE,
	wantImages = false,
): TranscriptPage {
	const before = cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor);
	if (!Number.isSafeInteger(before) || before < 0)
		return { events: [], cursor: null };
	const db = openAntigravityDb(path);
	try {
		const includeImages = wantImages && exactAntigravityDb(db, sessionId);
		const rows = db
			.prepare(`SELECT idx, step_type, step_payload FROM steps
			WHERE idx < ? AND step_format = 0
			AND length(step_payload) <= CASE WHEN step_type = 14 THEN ? ELSE ? END
			ORDER BY idx DESC LIMIT ?`)
			.iterate(
				before,
				includeImages ? MAX_USER_PAYLOAD_BYTES : MAX_PAYLOAD_BYTES,
				MAX_PAYLOAD_BYTES,
				pageSize + 1,
			) as unknown as Iterable<Step>;
		const events: TranscriptEvent[][] = [];
		let bytes = 0;
		let last: string | null = null;
		for (const row of rows) {
			bytes += row.step_payload.byteLength;
			if (
				events.length >= pageSize ||
				(includeImages && bytes > MAX_MEDIA_PAGE_BYTES)
			)
				return { events: events.reverse().flat(), cursor: last };
			events.push(antigravityEvents(sessionId, row, includeImages));
			last = String(row.idx);
		}
		return { events: events.reverse().flat(), cursor: null };
	} finally {
		db.close();
	}
}

async function antigravityImage(
	path: string,
	session: string,
	id: string,
): Promise<ImageResult> {
	const missing = { ok: false, reason: "not_found" } as const;
	const selector = antigravityImageSelector(session, id);
	if (!selector || !(await lstat(path).catch(() => null))?.isFile())
		return missing;
	let db: ReturnType<typeof openAntigravityDb> | undefined;
	try {
		db = openAntigravityDb(path);
		if (!exactAntigravityDb(db, session)) return missing;
		const row = db
			.prepare(`SELECT step_payload FROM steps
			WHERE idx = ? AND step_type = 14 AND step_format = 0
			AND length(step_payload) <= ?`)
			.get(selector.step, MAX_USER_PAYLOAD_BYTES) as
			| { step_payload: Uint8Array }
			| undefined;
		if (!row) return missing;
		const content = antigravityImages(fields(row.step_payload).get(19)).find(
			(image) => image.ordinal === selector.ordinal,
		);
		if (
			!content ||
			antigravityImageRef(`${session}#${selector.step}`, content).id !== id
		)
			return missing;
		return {
			ok: true,
			mediaType: content.mediaType,
			data: Buffer.from(content.bytes),
		};
	} catch {
		return missing;
	} finally {
		db?.close();
	}
}

type EnvelopeImages = {
	text: string;
	images: Array<{ data: Buffer; mediaType: ImageType }>;
};

/** Match complete Pulsar frames against user steps in the same native session. */
export async function antigravityImagesByEnvelope(
	session: string,
	messageIds: ReadonlySet<string>,
	directory = antigravityConversations(),
): Promise<Map<string, EnvelopeImages>> {
	const none = new Map<string, EnvelopeImages>();
	if (!messageIds.size || !ANTIGRAVITY_SESSION_ID.test(session)) return none;
	const path = join(directory, `${session}.db`);
	if (!(await lstat(path).catch(() => null))?.isFile()) return none;
	const maxRows = 4096;
	const maxScanBytes = 64 * 1024 * 1024;
	const maxImageBytes = 16 * 1024 * 1024;
	let db: ReturnType<typeof openAntigravityDb> | undefined;
	try {
		db = openAntigravityDb(path);
		db.exec("BEGIN");
		if (!exactAntigravityDb(db, session)) return none;
		// Check the entire supported user history fits before reading any rows.
		// If the scan ends early, an unseen duplicate could claim the same ID.
		const bound = db
			.prepare(`SELECT count(*) AS rows, sum(bytes) AS bytes,
			max(bytes) AS largest FROM (
				SELECT length(step_payload) AS bytes FROM steps
				WHERE step_type = 14 AND step_format = 0 ORDER BY idx DESC LIMIT ?
			)`)
			.get(maxRows + 1) as {
			rows: number;
			bytes: number | null;
			largest: number | null;
		};
		if (
			bound.rows > maxRows ||
			(bound.bytes ?? 0) > maxScanBytes ||
			(bound.largest ?? 0) > MAX_USER_PAYLOAD_BYTES
		)
			return none;
		const seen = new Set<string>();
		const matches = new Map<string, EnvelopeImages>();
		let imageBytes = 0;
		const rows = db
			.prepare(`SELECT step_payload FROM steps
			WHERE step_type = 14 AND step_format = 0
			AND instr(step_payload, CAST(' m_' AS BLOB)) > 0
			AND length(step_payload) <= ? LIMIT ?`)
			.iterate(MAX_USER_PAYLOAD_BYTES, maxRows + 1);
		for (const row of rows) {
			if (!(row.step_payload instanceof Uint8Array)) continue;
			const input = fields(row.step_payload).get(19);
			const text = utf8(message(input).get(2));
			const id = parsePush(text)?.messageId;
			if (!id || !/^m_[a-z0-9]{8,64}$/.test(id) || !messageIds.has(id))
				continue;
			if (seen.has(id)) {
				matches.delete(id);
				continue;
			}
			seen.add(id);
			const images = antigravityImages(input).map(({ bytes, mediaType }) => ({
				data: Buffer.from(bytes),
				mediaType,
			}));
			imageBytes += images.reduce((sum, image) => sum + image.data.length, 0);
			if (imageBytes > maxImageBytes) return none;
			if (images.length) matches.set(id, { text, images });
		}
		return matches;
	} catch {
		return none;
	} finally {
		db?.close();
	}
}

async function fileSignature(path: string) {
	try {
		const info = await stat(path, { bigint: true });
		return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
}

export function antigravitySource(path: string, sessionId: string) {
	let lastSignature: string | undefined;
	return {
		kind: "poll" as const,
		fetch: async (cursor: string | null) =>
			antigravityPage(path, sessionId, cursor, PAGE_SIZE, true),
		image: (id: string) => antigravityImage(path, sessionId, id),
		async poll() {
			const [db, wal] = await Promise.all([
				fileSignature(path),
				fileSignature(`${path}-wal`),
			]);
			if (!db) {
				lastSignature = undefined;
				return null;
			}
			const signature = `${db}|${wal ?? ""}`;
			if (signature === lastSignature) return null;
			const page = antigravityPage(path, sessionId, null, PAGE_SIZE, true);
			// Use the stamps taken before the read so a concurrent commit is
			// still detected on the next poll.
			lastSignature = signature;
			return page;
		},
	};
}

export async function readAntigravitySession(
	sessionId: string,
	directory = antigravityConversations(),
) {
	if (!ANTIGRAVITY_SESSION_ID.test(sessionId)) return null;
	const path = join(directory, `${sessionId}.db`);
	const info = await lstat(path).catch(() => null);
	if (!info?.isFile()) return null;
	let db: ReturnType<typeof openAntigravityDb> | undefined;
	try {
		db = openAntigravityDb(path);
		if (!exactAntigravityDb(db, sessionId)) return null;
	} catch {
		return null;
	} finally {
		db?.close();
	}
	return {
		lastSeen: info.mtimeMs,
		...savedAntigravitySummary(directory, sessionId),
	};
}

export const antigravity: HarnessDriver = {
	...antigravityIdent,
	readSession: readAntigravitySession,
	push: {
		canPush: hasAntigravityPane,
		deliver: (agent, text) => wakeAntigravityPane(agent, text),
	},
	canInterrupt: (agent) => hasAntigravityPane(agent) && agent.status === "busy",
	interrupt: (agent) => interruptAntigravity(agent),
	subagents: antigravityChildSupport(
		antigravityConversations,
		async (id, path) =>
			(await readAntigravitySession(id, dirname(path)))
				? { source: antigravitySource(path, id), parse: () => [] }
				: null,
	),
	async activity({ sessionId }) {
		if (!sessionId || !ANTIGRAVITY_SESSION_ID.test(sessionId)) return null;
		const path = join(antigravityConversations(), `${sessionId}.db`);
		const { events } = antigravityPage(path, sessionId, null, 8);
		for (const e of events.reverse()) {
			if (e.tool?.isError) return "Tool returned an error";
			if (e.tool) return toolAction(e.tool.name, e.kind === "tool_result");
			if (e.notice?.summary) return e.notice.summary;
			if (e.role === "assistant") return "Sent a reply";
			if (e.role === "user") return "Received a prompt";
		}
		return null;
	},
	nativeResume: {
		valid: (id) => ANTIGRAVITY_SESSION_ID.test(id),
		args: (id) => ["agy", "--conversation", id],
	},
	async verifyWakeHost(pid, sessionId) {
		if (
			!ANTIGRAVITY_SESSION_ID.test(sessionId) ||
			!Number.isSafeInteger(pid) ||
			pid <= 1
		)
			return null;
		const [native, actual] = await Promise.all([
			nativeAntigravityPid(pid),
			antigravityProcess(pid, true, "user"),
		]);
		return native && actual.sessionId === sessionId
			? { cwd: actual.cwd }
			: null;
	},
	scan: {
		intervalMs: 20_000,
		tracksPid: true,
		async sessions(knownPids) {
			const { processes: matches, partial } = await nativeAntigravityProcesses(
				undefined,
				undefined,
				undefined,
				knownPids,
			);
			const panes = matches.length
				? await paneRoots()
				: new Map<number, string>();
			const sessions = await Promise.all(
				matches.map(async ({ pid, presence }) => {
					const [{ cwd, sessionId, foreignStore }, birth] = presence
						? ([
								{
									cwd: savedAntigravitySummary(
										antigravityConversations(),
										presence.sessionId,
									).cwd,
									sessionId: presence.sessionId,
									foreignStore: false,
								},
								presence.birth,
							] as const)
						: await Promise.all([
								antigravityProcess(pid, partial === true),
								processStart(pid, "background"),
							]);
					const meta: Record<string, string> = {};
					if (birth) meta.processStart = birth;
					const pane = panes.get(pid);
					if (pane && sessionId) meta.tmux = pane;
					if (foreignStore) meta.foreignAntigravityStore = "1";
					return {
						harness: "antigravity",
						sessionId: sessionId ?? `pid:${pid}`,
						pid,
						cwd,
						meta,
					};
				}),
			);
			const verified = partial
				? sessions.filter(
						(s) =>
							ANTIGRAVITY_SESSION_ID.test(s.sessionId) && s.meta.processStart,
					)
				: sessions;
			if (partial && !verified.length)
				throw new Error(
					"Antigravity partial scan could not verify a live lock and process birth",
				);
			const summaries = antigravitySummaries(
				join(dirname(antigravityConversations()), "conversation_summaries.db"),
				verified
					.map((s) => s.sessionId)
					.filter((id) => ANTIGRAVITY_SESSION_ID.test(id)),
			);
			const results = verified.map((s) => {
				const info = summaries.get(s.sessionId);
				if (info?.title) {
					s.meta.harnessName = info.title;
					s.meta.harnessNameSource = "auto";
				}
				return {
					...s,
					model: antigravityModel(s.sessionId),
					status: info?.status ?? "unknown",
				};
			});
			return partial ? { sessions: results, partial } : results;
		},
	},
	transcript: {
		async locate(agent) {
			const explicit =
				agent.sessionId && ANTIGRAVITY_SESSION_ID.test(agent.sessionId)
					? agent.sessionId
					: null;
			const id =
				explicit ?? (await antigravityProcess(agent.pid ?? null)).sessionId;
			if (!id) return null;
			const path = join(antigravityConversations(), `${id}.db`);
			if (!(await lstat(path).catch(() => null))?.isFile()) return null;
			return antigravitySource(path, id);
		},
		parse: () => [],
	},
};
