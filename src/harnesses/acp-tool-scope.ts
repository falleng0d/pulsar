import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { lazyCrypto } from "../lazy.ts";

export const ACP_TOOL_KEY = "PULSAR_ACP_TOOL_KEY";

/** Bind an invocation to the private MCP transport and the exact tool input
 * both the MCP host and ACP stream report. Tool arguments cannot set this key. */
export function acpToolProof(
	key: string,
	id: unknown,
	name: unknown,
	args: unknown,
) {
	if (
		typeof id !== "string" ||
		!/^[A-Za-z0-9_-]{1,160}$/.test(id) ||
		typeof name !== "string" ||
		!/^[a-z_]{1,50}$/.test(name) ||
		!args ||
		typeof args !== "object" ||
		Array.isArray(args)
	)
		return;
	const entries = Object.entries(args).sort(([a], [b]) =>
		a < b ? -1 : a > b ? 1 : 0,
	);
	const payload = JSON.stringify([id, name, entries]);
	return lazyCrypto().createHmac("sha256", key).update(payload).digest("hex");
}

/** Only the live provider stream can establish which session produced an ID. */
export class AcpToolScopes {
	private readonly calls = new Map<
		string,
		{ session: string; proof: string; tool: string; expires: number }
	>();
	private readonly seen = new Set<string>();
	private readonly key: string;
	constructor(key: string) {
		this.key = key;
	}
	observe(session: string, update: SessionUpdate) {
		if (
			update.sessionUpdate !== "tool_call" &&
			update.sessionUpdate !== "tool_call_update"
		)
			return;
		const id = update.toolCallId;
		if (update.status === "completed" || update.status === "failed") {
			this.calls.delete(id);
			return;
		}
		if (update.sessionUpdate !== "tool_call") return;
		const tool = update.name?.match(/^mcp__pulsar__([a-z_]+)$/)?.[1];
		if (!tool) return;
		const proof = acpToolProof(this.key, id, tool, update.rawInput);
		if (!proof) return;
		if (this.calls.has(id) || this.seen.has(id)) {
			this.calls.delete(id);
			return;
		}
		// Never evict a live invocation to admit a later one.
		const now = Date.now();
		for (const [key, call] of this.calls)
			if (call.expires <= now) this.calls.delete(key);
		if (this.calls.size >= 256) return;
		this.seen.add(id);
		if (this.seen.size > 4096)
			this.seen.delete(this.seen.values().next().value!);
		this.calls.set(id, { session, proof, tool, expires: now + 15 * 60_000 });
	}
	consume(id: unknown, proof: unknown, tool: unknown) {
		if (typeof id !== "string") return;
		const call = this.calls.get(id);
		if (
			!call ||
			call.expires <= Date.now() ||
			call.proof !== proof ||
			call.tool !== tool
		)
			return;
		this.calls.delete(id);
		return call.session;
	}
}
