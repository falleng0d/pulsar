import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { readFrames, writeFrame } from "../rpc.ts";
import type { AcpChildren } from "./acp-children.ts";
import { kiloLineage } from "./kilo-tool-scope.ts";

type Status = "created" | "running" | "completed" | "failed" | "cancelled";
type StatusListener = (
	parent: string,
	id: string,
	status: Status,
	title?: string,
) => void;

/** Only the original provider plugin can answer the challenge. Stdio MCP and
 * provider shells cannot publish events into this connection. */
export class KiloEvents {
	private readonly key: string;
	private readonly path: string;
	private server?: Server;
	private peer?: Socket;
	private sockets = new Set<Socket>();
	private root?: string;
	private children?: AcpChildren;
	onStatus?: StatusListener;
	deliveryEcho?: (id: string, text: string) => boolean;
	constructor(path: string, key: string) {
		this.path = path;
		this.key = key;
	}
	async listen() {
		const server = createServer((socket) => {
			if (this.sockets.size >= 8) {
				socket.destroy();
				return;
			}
			this.sockets.add(socket);
			socket.on("error", () => {});
			socket.on("close", () => {
				this.sockets.delete(socket);
				if (this.peer === socket) this.peer = undefined;
			});
			socket.setTimeout(5000, () => socket.destroy());
			const nonce = randomUUID();
			writeFrame(socket, { event: "challenge", data: nonce });
			readFrames(socket, (frame) => {
				if (!("event" in frame)) return;
				if (this.peer !== socket) {
					if (
						this.peer ||
						frame.event !== "prove" ||
						frame.data !==
							createHmac("sha256", this.key)
								.update("kilo-events:" + nonce)
								.digest("hex")
					) {
						socket.destroy();
						return;
					}
					this.peer = socket;
					socket.setTimeout(0);
					if (this.root)
						writeFrame(socket, { event: "owned", data: this.root });
					return;
				}
				if (frame.event === "child") this.apply(frame.data);
			});
		});
		this.server = server;
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(this.path, () => {
				server.off("error", reject);
				resolve();
			});
		});
	}
	bind(root: string, children: AcpChildren) {
		this.root = root;
		this.children = children;
		if (this.peer) writeFrame(this.peer, { event: "owned", data: root });
	}
	close() {
		for (const s of this.sockets) s.destroy();
		this.server?.close();
	}
	private apply(data: unknown) {
		if (!data || typeof data !== "object" || !this.children) return;
		const { path, meta, part, status } = data as Record<string, unknown>;
		if (!kiloLineage(path) || path.length < 2 || path[0] !== this.root) return;
		const id = path.at(-1)!,
			parent = path.at(-2)!;
		const info =
			meta && typeof meta === "object" ? (meta as Record<string, unknown>) : {};
		const title =
			typeof info.title === "string" ? info.title.slice(0, 120) : undefined;
		if (
			status !== undefined &&
			!["created", "running", "completed", "failed", "cancelled"].includes(
				String(status),
			)
		)
			return;
		for (let i = 1; i < path.length; i++) {
			const p = path[i - 1]!,
				child = path[i]!,
				leaf = child === id;
			if (!this.children.announced(child) || (leaf && (title || status))) {
				this.children.update(
					p,
					{
						sessionUpdate: "subagent_update",
						sessionId: child,
						...(leaf && title && { title }),
						...(leaf && typeof info.cwd === "string" && { cwd: info.cwd }),
						...(leaf &&
							typeof status === "string" &&
							status !== "created" && {
								state: { state: status === "running" ? "running" : "idle" },
							}),
					},
					() => {},
				);
			}
			if (!this.children.ownedBy(child, p)) return;
		}
		if (status) this.onStatus?.(parent, id, status as Status, title);
		if (!part || typeof part !== "object") return;
		const item = part as Record<string, unknown>;
		if (
			typeof item.id !== "string" ||
			!/^prt_[A-Za-z0-9]{6,100}$/.test(item.id)
		)
			return;
		if (
			item.type === "text" &&
			(item.role === "user" || item.role === "assistant") &&
			typeof item.text === "string" &&
			item.text.length <= 128 * 1024
		) {
			if (item.role === "user" && this.deliveryEcho?.(id, item.text)) return;
			this.children.recordNativeText(id, item.id, item.role, item.text);
		} else if (
			item.type === "tool" &&
			typeof item.name === "string" &&
			item.name.length <= 128 &&
			typeof item.callId === "string" &&
			item.callId.length <= 160 &&
			typeof item.output === "string" &&
			item.output.length <= 128 * 1024
		) {
			this.children.update(
				id,
				{
					sessionUpdate: "tool_call",
					toolCallId: item.callId,
					title: item.name,
					name: item.name,
					rawInput: item.input,
					status: "in_progress",
				},
				() => {},
			);
			this.children.update(
				id,
				{
					sessionUpdate: "tool_call_update",
					toolCallId: item.callId,
					status: item.error === true ? "failed" : "completed",
					content: [
						{ type: "content", content: { type: "text", text: item.output } },
					],
				},
				() => {},
			);
		}
	}
}
