import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { DaemonClient } from "../src/client.ts";
import { AcpChildren } from "../src/harnesses/acp-children.ts";
import {
	AcpToolScopes,
	acpToolProof,
} from "../src/harnesses/acp-tool-scope.ts";
import { acpTranscriptPath } from "../src/harnesses/acp-transcript.ts";
import type { Message } from "../src/types.ts";
import { agentClient, registration, startDaemon, until } from "./helpers.ts";

test("managed MCP claims bind each invocation once to its own session, transport, tool and arguments", () => {
	const key = "private",
		scopes = new AcpToolScopes(key);
	const args = { body: "hello", to: "sibling" };
	function observe(
		session: string,
		id: string,
		tool = "send",
		rawInput = args,
	) {
		scopes.observe(session, {
			sessionUpdate: "tool_call",
			toolCallId: id,
			title: tool,
			name: `mcp__pulsar__${tool}`,
			status: "in_progress",
			rawInput,
		});
	}
	observe("child", "tool-a");
	observe("root", "tool-b");
	observe("sibling", "tool-c");
	const signed = acpToolProof(key, "tool-a", "send", {
		to: "sibling",
		body: "hello",
	});
	expect(scopes.consume("tool-b", signed, "send")).toBeUndefined();
	expect(scopes.consume("tool-a", signed, "inbox")).toBeUndefined();
	expect(
		scopes.consume(
			"tool-a",
			acpToolProof("different-bridge", "tool-a", "send", args),
			"send",
		),
	).toBeUndefined();
	expect(
		scopes.consume(
			"tool-a",
			acpToolProof(key, "tool-a", "send", { ...args, to: "root" }),
			"send",
		),
	).toBeUndefined();
	expect(scopes.consume("tool-a", signed, "send")).toBe("child");
	expect(scopes.consume("tool-a", signed, "send")).toBeUndefined();
	observe("child", "tool-b");
	expect(
		scopes.consume("tool-b", acpToolProof(key, "tool-b", "send", args), "send"),
	).toBeUndefined();
	scopes.observe("sibling", {
		sessionUpdate: "tool_call_update",
		toolCallId: "tool-c",
		status: "completed",
	});
	expect(
		scopes.consume("tool-c", acpToolProof(key, "tool-c", "send", args), "send"),
	).toBeUndefined();
	expect(scopes.consume(undefined, undefined, "send")).toBeUndefined();
});

test("the owning ACP connection binds a child inbox without exposing a sibling or the root", async () => {
	const isolated = await startDaemon();
	const clients: DaemonClient[] = [];
	try {
		const reg = registration({
			harness: "claude",
			sessionId: "scope-root",
			pid: process.pid,
			meta: { acp: "1", acpToolScope: "1" },
		});
		const host = await agentClient(reg);
		clients.push(host.client);
		const scopes = new AcpToolScopes("transport-key");
		host.client.on("control", (raw) => {
			const r = raw as {
				requestId: string;
				callId: string;
				proof: string;
				tool: string;
			};
			const sessionId = scopes.consume(r.callId, r.proof, r.tool);
			void host.client.call("control_result", {
				requestId: r.requestId,
				result: sessionId ? "ok" : "unsupported",
				sessionId,
			});
		});
		const children = new AcpChildren("claude", reg.sessionId!, () => {});
		await mkdir(dirname(acpTranscriptPath("claude", reg.sessionId!)), {
			recursive: true,
		});
		for (const sessionId of ["first", "second"])
			children.update(
				reg.sessionId!,
				{
					sessionUpdate: "subagent_update",
					sessionId,
					title: sessionId,
					state: { state: "running" },
				},
				() => {},
			);
		await children.flush();
		await isolated.daemon.service.subagents.refresh(host.agent.id);
		const rows = async () =>
			(await isolated.daemon.service.subagents.list(host.agent.id)).items;
		const before = await rows();
		expect(before.map((r) => r.messaging.mode)).toEqual(["parent", "parent"]);
		const first = before.find((r) => r.name === "first")!,
			second = before.find((r) => r.name === "second")!;
		const issue = (
			session: string,
			callId: string,
			tool: string,
			args: object,
		) => {
			scopes.observe(session, {
				sessionUpdate: "tool_call",
				name: `mcp__pulsar__${tool}`,
				title: tool,
				rawInput: args,
				toolCallId: callId,
				status: "pending",
			});
			return {
				callId,
				tool,
				proof: acpToolProof("transport-key", callId, tool, args),
			};
		};
		const caller = async () => {
			const { client } = await agentClient({ ...reg, role: "cli" });
			clients.push(client);
			return client;
		};
		const bind = async (
			session: string,
			id: string,
			tool: string,
			args: object,
		) => {
			const client = await caller();
			const claim = issue(session, id, tool, args);
			const result = await client.call<{
				agent: { capabilities?: { inbox?: boolean } };
			}>("acp.tool.bind", claim);
			if (session !== reg.sessionId)
				expect(result.agent.capabilities?.inbox).toBeTrue();
			else
				expect(
					isolated.daemon.service.registry.view(
						isolated.daemon.service.registry.get(host.agent.id)!,
					).capabilities?.inbox,
				).toBeTrue();
			return client;
		};
		const readFirst = await bind("first", "initial", "inbox", {});
		expect(await readFirst.call("inbox")).toMatchObject({ messages: [] });
		await expect(
			readFirst.call("send", { to: second.id, body: "denied" }),
		).rejects.toThrow();
		await until(
			async () =>
				(await rows()).find((r) => r.id === first.id)?.messaging.mode ===
				"direct",
		);
		expect((await rows()).find((r) => r.id === second.id)?.messaging.mode).toBe(
			"parent",
		);
		const payload = { to: first.id, body: "private message" };
		const send = await bind("second", "send-1", "send", payload);
		const { message } = await send.call<{ message: Message }>("send", payload);
		expect(message.fromId).toBe(second.id);
		expect(message.to).toBe(first.id);
		await expect(send.call("send", payload)).rejects.toThrow();
		const inspect = await bind("first", "inbox-1", "inbox", {});
		expect(await inspect.call("inbox")).toMatchObject({
			messages: [{ body: "private message" }],
		});
		const root = await bind(reg.sessionId!, "root-1", "inbox", {});
		expect(await root.call("inbox")).toMatchObject({ messages: [] });
		const invalid = await caller();
		await expect(
			invalid.call(
				"acp.tool.bind",
				issue("undeclared", "foreign-id", "inbox", {}),
			),
		).rejects.toThrow();
		await expect(
			invalid.call("acp.tool.bind", {
				proof: acpToolProof("transport-key", "send-1", "send", payload),
				tool: "send",
				callId: "send-1",
			}),
		).rejects.toThrow();
		host.client.close();
		await until(
			() => !isolated.daemon.service.sessions.extensionFor(host.agent.id),
		);
		await expect(inspect.call("inbox")).rejects.toThrow();
	} finally {
		for (const c of clients) c.close();
		await isolated.daemon.stop();
		isolated.cleanup();
	}
});
