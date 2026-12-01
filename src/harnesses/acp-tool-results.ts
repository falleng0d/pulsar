import { createHash, randomUUID } from "node:crypto";
import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import { toolPath } from "../transcripts/describe.ts";
import { MAX_PENDING_CALLS } from "../transcripts/summary.ts";
import type { TranscriptEvent } from "../transcripts/types.ts";
import { hash as childKey } from "./acp-child-index.ts";
import { acpContentText } from "./acp-content.ts";
import { completedEdits, snapshotChanges } from "./acp-edit-results.ts";
import type { AcpMediaRef, AcpMediaWriter } from "./acp-media.ts";
import { vibeSpawnId } from "./acp-vibe-children.ts";
import { antigravityToolInput } from "./antigravity-steps.ts";
import { codexSpawnRecipient } from "./codex-spawn.ts";

type Update = Extract<
	SessionUpdate,
	{ sessionUpdate: "tool_call" | "tool_call_update" }
>;

/** Keep attachments with their call even if the provider sends completion later. */
export function acpToolMedia(
	update: Update,
	writer?: AcpMediaWriter,
): AcpMediaRef[] | undefined {
	if (!writer || !update.content) return undefined;
	const attachments: AcpMediaRef[] = [];
	for (const item of update.content) {
		if (item.type !== "content") continue;
		const ref = writer.save(item.content);
		if (ref) attachments.push(ref);
		if (attachments.length === 32) break;
	}
	return attachments;
}

function readableContent(items: ToolCallContent[], limit: number): string {
	let text = "";
	for (const item of items) {
		let part = "";
		if (item.type === "diff") {
			part = [
				item.path.slice(0, limit),
				"---",
				item.oldText?.slice(0, limit) ?? "",
				"+++",
				item.newText?.slice(0, limit) ?? "",
			].join("\n");
		} else if (item.type === "content") {
			part = acpContentText(item.content);
		}
		if (!part) continue;
		text += (text ? "\n" : "") + part.slice(0, limit + 1 - text.length);
		if (text.length > limit) break;
	}
	return text;
}

interface ToolState {
	callEventId: string;
	name: string;
	title: string;
	rawInput?: unknown;
	path?: string;
	inputTruncated: boolean;
	content: string;
	changes?: ReturnType<typeof snapshotChanges>;
	attachments?: AcpMediaRef[];
	raw: string;
	kind?: Update["kind"];
	exitCode?: number;
	permissionScope?: symbol;
}

type ToolEvent = Omit<TranscriptEvent, "ts"> & { acpImages?: AcpMediaRef[] };

// Reserve the prefix too, so a short provider ID cannot impersonate a hashed ID.
function scopedCallId(raw: string) {
	return raw.length <= 500 && !raw.startsWith("acp-hash:")
		? raw
		: `acp-hash:${createHash("sha256").update(raw).digest("hex")}`;
}

/** ACP updates replace individual fields. A completion can carry only its status. */
export class AcpToolResults {
	private readonly pending = new Map<string, ToolState>();

	private readonly limit: number;
	private readonly pendingLimit: number;

	constructor(limit: number, pendingLimit = MAX_PENDING_CALLS) {
		this.limit = limit;
		this.pendingLimit = pendingLimit;
	}

	has(id: string): boolean {
		return this.pending.has(scopedCallId(id));
	}

	permissionInput(id: string, scope: symbol | undefined) {
		if (!scope || id.length > 500) return undefined;
		const state = this.pending.get(scopedCallId(id));
		if (state?.permissionScope !== scope || state.rawInput == null)
			return undefined;
		return { input: state.rawInput, title: state.title || state.name };
	}

	apply(
		update: Update,
		harness: string,
		child = false,
		permissionScope?: symbol,
		attachments?: AcpMediaRef[],
	): ToolEvent[] {
		const id = scopedCallId(update.toolCallId);
		const prior = this.pending.get(id);
		const fresh =
			update.sessionUpdate === "tool_call" &&
			permissionScope !== prior?.permissionScope;
		const state: ToolState = (!fresh ? prior : undefined) ?? {
			callEventId: child
				? `acp:child-tool:${createHash("sha256").update(update.toolCallId).digest("hex")}`
				: randomUUID(),
			name: "",
			title: "",
			inputTruncated: false,
			content: "",
			raw: "",
			permissionScope:
				update.sessionUpdate === "tool_call" && id === update.toolCallId
					? permissionScope
					: undefined,
		};
		if (update.name) state.name = update.name.slice(0, 200);
		if (update.title) state.title = update.title.slice(0, 500);
		if (update.kind) state.kind = update.kind;
		const name = state.name || state.title.slice(0, 200) || "ACP tool";
		if (update.rawInput !== undefined) {
			state.inputTruncated =
				Buffer.byteLength(JSON.stringify(update.rawInput)) > this.limit;
			state.rawInput = state.inputTruncated ? undefined : update.rawInput;
		}
		if (update.locations) state.path = update.locations[0]?.path.slice(0, 4096);
		if (update.content) {
			state.content = readableContent(update.content, this.limit);
			state.attachments = attachments;
			state.changes = snapshotChanges(update.content, this.limit);
		}
		if (update.rawOutput !== undefined) {
			const raw = update.rawOutput;
			const shell = state.kind === "execute" || name === "run_command";
			const structured =
				shell && raw && typeof raw === "object" && !Array.isArray(raw)
					? (raw as Record<string, unknown>)
					: null;
			const output = structured?.output ?? structured?.text;
			const code = structured?.exitCode ?? structured?.exit_code;
			state.exitCode =
				typeof code === "number" && Number.isSafeInteger(code)
					? code
					: undefined;
			state.raw = (
				typeof raw === "string"
					? raw
					: typeof output === "string"
						? output
						: JSON.stringify(raw)
			).slice(0, this.limit + 1);
		}
		const done = update.status === "completed" || update.status === "failed";
		const edits =
			update.status === "completed" && (state.exitCode ?? 0) === 0
				? completedEdits(state.changes, state.kind)
				: undefined;
		const vibeChild =
			harness === "mistral-vibe" ? vibeSpawnId(update) : undefined;
		const spawnedChildKey = vibeChild
			? childKey(vibeChild)
			: harness === "codex" && update.status === "completed"
				? codexSpawnRecipient(
						name,
						undefined,
						(state.rawInput as { receiverThreadIds?: unknown } | null)
							?.receiverThreadIds,
					)
				: undefined;
		const detail =
			spawnedChildKey || edits !== undefined || state.exitCode !== undefined
				? {
						...(spawnedChildKey && { spawnedChildKey }),
						...(edits !== undefined && { edits }),
						...(state.exitCode !== undefined && { exitCode: state.exitCode }),
					}
				: undefined;
		const provider = {
			...(state.kind && { protocolKind: state.kind }),
			...(state.title && { title: state.title }),
		};
		const events: ToolEvent[] = [];
		if (
			update.sessionUpdate === "tool_call" ||
			update.name ||
			update.title ||
			update.kind ||
			update.rawInput !== undefined ||
			update.locations
		) {
			let input =
				harness === "antigravity"
					? antigravityToolInput(name, state.rawInput)
					: state.rawInput;
			if (
				state.path &&
				!toolPath(input) &&
				(input == null || (typeof input === "object" && !Array.isArray(input)))
			)
				input = { ...(input as object), path: state.path };
			events.push({
				id: state.callEventId,
				role: "tool",
				kind: "tool_call",
				text: state.title || name,
				tool: {
					name,
					...provider,
					callId: id,
					...(done && { isError: update.status === "failed" }),
					...(done && detail && { detail }),
					input,
					done,
					...(state.inputTruncated ? { truncated: true } : {}),
				},
			});
		}
		if (!done) {
			this.pending.set(id, state);
			if (this.pending.size > this.pendingLimit)
				this.pending.delete(this.pending.keys().next().value!);
			return events;
		}
		this.pending.delete(id);
		const text = state.content || state.raw;
		events.push({
			id: `acp:tool:${id}:result`,
			role: "tool",
			kind: "tool_result",
			text: text.slice(0, this.limit),
			...(state.attachments?.length ? { acpImages: state.attachments } : {}),
			tool: {
				name,
				...provider,
				callId: id,
				isError: update.status === "failed",
				truncated: text.length > this.limit,
				...(detail && { detail }),
			},
		});
		return events;
	}
}
