import type { DaemonClient } from "./client.ts";
import {
	answerControl,
	type ControlApi,
	type ControlContext,
} from "./extension-controls.ts";
import { lazyCrypto } from "./lazy.ts";
import type { PulsarToolSession } from "./mcp-tools.ts";
import type { PublicAgent } from "./types.ts";

type Manager = { getSessionId?(): string | undefined };
type NativeSession = {
	sessionManager?: Manager;
	isStreaming?: boolean;
	model?: { provider: string; id: string };
	prompt?(line: string): Promise<void>;
	steer?(line: string): Promise<void>;
};
type Relay = (manager: Manager) => PulsarToolSession | null;
const controlSlot = Symbol.for("pulsar.pi.childControls");
type Context = ControlContext & { sessionManager?: Manager };
type ChildControls = { api: ControlApi; ctx: Context };
const relaySlot = Symbol.for("pulsar.pi.childTools");
const pluginSlot = Symbol.for("pi-subagents:manager");
const runtime = globalThis as typeof globalThis & {
	[relaySlot]?: Relay;
	[controlSlot]?: {
		bindings: WeakMap<Manager, ChildControls>;
		announce?: (manager: Manager) => void;
	};
	[pluginSlot]?: {
		getRecord(key: string):
			| {
					id: string;
					status: string;
					session?: NativeSession;
			  }
			| undefined;
	};
};

export function bindPiChildControls(
	api: ControlApi,
	ctx: Context | undefined,
	active = true,
) {
	if (!ctx?.sessionManager || !api.getCommands) return;
	runtime[controlSlot] ??= { bindings: new WeakMap() };
	const controls = runtime[controlSlot];
	if (active) controls.bindings.set(ctx.sessionManager, { api, ctx });
	else if (controls.bindings.get(ctx.sessionManager)?.api === api)
		controls.bindings.delete(ctx.sessionManager);
	else return;
	controls.announce?.(ctx.sessionManager);
}

export function piChildToolSession(manager?: Manager) {
	return (manager && runtime[relaySlot]?.(manager)) || null;
}

async function answerChildControl(
	session: NativeSession,
	host: ChildControls,
	request: { kind?: string; line?: string },
) {
	if (request.kind === "commands" || request.kind === "setting")
		return answerControl(request, {
			pi: host.api,
			ctx: host.ctx,
			harness: "pi",
			settingsDuringTurn: true,
		});
	const line = request.line;
	if (request.kind === "command" && line && session.isStreaming) {
		const name = line.slice(1).split(" ")[0];
		const entry = host.api.getCommands?.().find((c) => c.name === name);
		if (entry?.source === "extension" && session.prompt) {
			// AgentSession dispatches registered extension commands before checking streaming.
			await session.prompt(line);
			return { result: "ok" };
		}
		if (entry?.source === "skill" && session.steer) {
			// The SDK expands the child's own skill and queues it in its current run.
			await session.steer(line);
			return { result: "ok" };
		}
	}
	return {
		result: "unsupported",
		detail: "This command is unavailable in the active pi child.",
	};
}

interface Bus {
	on(channel: string, callback: (data: unknown) => void): () => void;
	emit(channel: string, data: unknown): void;
}
type Info = {
	name: string;
	description: string;
	model?: string;
	stopped?: boolean;
	controls?: boolean;
};
const object = (data: unknown) => (data ?? {}) as Record<string, unknown>;

/** pi-subagents protocol v2 exposes steer/stop on exact, first-level child IDs. */
export function piChildMessaging(
	events: Bus,
	client: Pick<DaemonClient, "call" | "on">,
) {
	const live = new Map<string, Info>();

	const unsubscribe: Array<() => void> = [];
	let bound = false;
	let protocol: Promise<boolean> | undefined;
	const report = (
		key: string,
		action: string,
		extra: Record<string, unknown> = {},
	) => client.call("pi.child", { key, action, ...extra }).catch(() => {});
	const rpc = (command: string, args: Record<string, unknown>) =>
		new Promise<{ success?: boolean; error?: string; data?: unknown }>(
			(resolve) => {
				const requestId = lazyCrypto().randomUUID();
				const channel = `subagents:rpc:${command}`;
				const off = events.on(`${channel}:reply:${requestId}`, (reply) => {
					clearTimeout(timer);
					off();
					resolve(object(reply));
				});
				const timer = setTimeout(() => {
					off();
					resolve({ error: "pi did not confirm the request." });
				}, 3000);
				timer.unref?.();
				events.emit(channel, { requestId, ...args });
			},
		);
	function announce(key: string, info: Info) {
		protocol ??= rpc("ping", {}).then(
			(reply) => reply.success === true && object(reply.data).version === 2,
		);
		void protocol.then((supported) => {
			if (!supported || !bound || live.get(key) !== info) return;
			const manager =
				runtime[pluginSlot]?.getRecord?.(key)?.session?.sessionManager;
			info.controls =
				!!manager &&
				!!runtime[controlSlot]?.bindings.has(manager) &&
				find(manager) === key;
			void report(key, "started", info);
		});
	}
	unsubscribe.push(
		events.on("subagents:started", (data) => {
			const { id, type, description } = object(data);
			if (
				typeof id !== "string" ||
				!/^[a-zA-Z0-9_-]{1,100}$/.test(id) ||
				live.size >= 200
			)
				return;
			const info = {
				name: typeof type === "string" ? type : id,
				description: typeof description === "string" ? description : "",
			};
			live.set(id, info);
			if (bound) announce(id, info);
		}),
	);
	unsubscribe.push(
		events.on("subagents:usage", (data) => {
			const { id, model, parentAgentId, workflowId } = object(data);
			if (
				typeof id !== "string" ||
				typeof model !== "string" ||
				parentAgentId ||
				workflowId
			)
				return;
			const child = live.get(id);
			// The plugin usage row can retain its spawn model after a child selector change.
			const selected = runtime[pluginSlot]?.getRecord?.(id)?.session?.model;
			const value = (selected ? `${selected.provider}/${selected.id}` : model)
				.trim()
				.slice(0, 200);
			if (!child || !value || child.model === value) return;
			child.model = value;
			if (bound) announce(id, child);
		}),
	);
	for (const event of ["completed", "failed"])
		unsubscribe.push(
			events.on(`subagents:${event}`, (data) => {
				const { id, status } = object(data);
				if (typeof id !== "string") return;
				const child = live.get(id);
				if (!child) return;
				child.stopped = status === "stopped";
				live.delete(id);
				if (bound) void report(id, "finished", { model: child.model });
			}),
		);
	client.on("pi.child", async (frame) => {
		const { key, event, data } = object(frame);
		if (typeof key !== "string" || !bound) return;
		const child = live.get(key);
		if (!child) return;
		const payload = object(data);
		if (event === "control" && typeof payload.requestId === "string") {
			let reply: Record<string, unknown> = {
				result: "unsupported",
				detail: "Pi child controls are unavailable.",
			};
			try {
				const session = runtime[pluginSlot]?.getRecord?.(key)?.session;
				const manager = session?.sessionManager;
				const binding = manager && runtime[controlSlot]?.bindings.get(manager);
				if (binding && manager && find(manager) === key && session) {
					reply = await answerChildControl(session, binding, payload);
					if (
						payload.kind === "setting" &&
						reply.result === "ok" &&
						session.model
					) {
						child.model = `${session.model.provider}/${session.model.id}`;
						announce(key, child);
					}
				}
			} catch (error) {
				reply = { result: "failed", detail: (error as Error).message };
			}
			await report(key, "control_result", {
				...reply,
				requestId: payload.requestId,
			});
			return;
		}
		if (event === "interrupt" && typeof payload.requestId === "string") {
			const result = await rpc("stop", { agentId: key });
			await report(key, "interrupt_result", {
				requestId: payload.requestId,
				result: !result.success
					? "unsupported"
					: child.stopped
						? "interrupted"
						: "pending",
				detail:
					result.error ??
					(result.success && !child.stopped
						? "Stop requested. Waiting for the pi subagent to finish."
						: undefined),
			});
		} else if (
			event === "push" &&
			typeof payload.text === "string" &&
			typeof object(payload.message).id === "string"
		) {
			const result = await rpc("steer", {
				agentId: key,
				message: payload.text,
			});
			// A lost reply can follow successful delivery. Keep its receipt sent.
			if (typeof result.success !== "boolean") return;
			await report(key, result.success ? "ack" : "nack", {
				messageId: object(payload.message).id,
				via: "extension",
				reason: result.error,
			});
		}
	});
	// Child contexts and AgentRecord.session expose the very same SDK manager.
	// An equal UUID string in another object is insufficient to claim the record.
	function find(manager: Manager) {
		if (!bound || !manager.getSessionId?.()) return;
		let match: string | undefined;
		for (const key of live.keys()) {
			const record = runtime[pluginSlot]?.getRecord?.(key);
			if (
				record?.id !== key ||
				record.status !== "running" ||
				record.session?.sessionManager !== manager
			)
				continue;
			if (match) return;
			match = key;
		}
		return match;
	}
	const sessionFor: Relay = (manager) => {
		const key = find(manager);
		if (!key) return null;
		const session: PulsarToolSession = {
			me: null,
			async call<T>(method: string, params?: unknown, timeoutMs?: number) {
				if (find(manager) !== key) throw new Error("Pi child session ended.");
				if (method === "list")
					session.me = (
						await session.call<{ agent: PublicAgent }>("whoami")
					).agent;
				return client.call<T>(
					"pi.child",
					{ action: "tool", key, method, params },
					timeoutMs,
				);
			},
		};
		return session;
	};
	const attachControls = (manager: Manager) => {
		const key = find(manager);
		const row = key && live.get(key);
		if (!key || !row) return;
		if (!!row.controls !== !!runtime[controlSlot]?.bindings.has(manager))
			announce(key, row);
	};
	return {
		connected() {
			runtime[controlSlot] ??= { bindings: new WeakMap() };
			const controls = runtime[controlSlot];
			controls.announce = attachControls;
			runtime[relaySlot] = sessionFor;
			bound = true;
			for (const [key, info] of live) announce(key, info);
		},
		disconnected() {
			bound = false;
		},
		close() {
			if (runtime[relaySlot] === sessionFor) delete runtime[relaySlot];
			const controls = runtime[controlSlot];
			if (controls?.announce === attachControls) delete controls.announce;
			bound = false;
			live.clear();
			for (const off of unsubscribe) off();
		},
	};
}
export type PiChildEvents = Bus;
