import { expect, test } from "bun:test";
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DaemonClient } from "../src/client.ts";
import { AcpChildren } from "../src/harnesses/acp-children.ts";
import { acpToolProof } from "../src/harnesses/acp-tool-scope.ts";
import { acpTranscriptPath } from "../src/harnesses/acp-transcript.ts";
import { QwenToolScopes } from "../src/harnesses/qwen-tool-scope.ts";
import { PROTOCOL_VERSION } from "../src/types.ts";
import { agentClient, registration, startDaemon } from "./helpers.ts";

test("Qwen hook binds each invocation to its actor, input, root and immutable parent chain", async () => {
	const h = await startDaemon();
	const scope = new QwenToolScopes(h.home, "transport");
	try {
		const env: NodeJS.ProcessEnv = {
			QWEN_CODE_SYSTEM_DEFAULTS_PATH: "/private/operator-defaults.json",
		};
		const root = "session-one";
		expect(
			await scope.start({ QWEN_CODE_SYSTEM_SETTINGS_PATH: "admin-policy" }),
		).toBe(false);
		expect(await scope.start(env)).toBe(true);
		expect(env.QWEN_CODE_SYSTEM_DEFAULTS_PATH).toBe(
			"/private/operator-defaults.json",
		);
		const path = env.QWEN_CODE_SYSTEM_SETTINGS_PATH!;
		const config = JSON.parse(await readFile(path, "utf8")).hooks.PreToolUse[0]
			.hooks[0];
		const children = new AcpChildren("qwen", root, () => {});
		await mkdir(dirname(acpTranscriptPath("qwen", root)), { recursive: true });
		await scope.bind(root, children);
		expect(await readFile(path, "utf8")).toBe("{}");
		async function hook(
			event: string,
			data: Record<string, unknown>,
			authorized = true,
		) {
			const res = await fetch(config.url, {
				method: "POST",
				headers: authorized ? config.headers : {},
				body: JSON.stringify({
					session_id: root,
					hook_event_name: event,
					...data,
				}),
			});
			return res.ok ? res.json() : res.status;
		}
		const birth = async (call: string, parent?: string) => {
			await hook("PreToolUse", {
				agent_id: parent,
				tool_name: "agent",
				tool_call_id: call,
				tool_input: { description: "Twin", prompt: `Own task ${call}` },
			});
			await hook("SubagentStart", {
				agent_type: "task",
				agent_id: `task-${call}`,
			});
		};
		const child = "task-a",
			nested = "task-n";
		await birth("a");
		await birth("b");
		await birth("n", child);
		expect(children.ownedBy(nested, child)).toBe(true);
		const args = { to: "peer", body: "exact body" };
		async function issue(actor?: string, session_id = root) {
			const frame = {
				session_id,
				agent_id: actor,
				tool_name: "mcp__pulsar__send",
				tool_input: args,
			};
			const out = (await hook("PreToolUse", frame)) as {
				hookSpecificOutput?: { updatedInput?: { _pulsarQwen?: string } };
			};
			return out.hookSpecificOutput?.updatedInput?._pulsarQwen;
		}
		expect(await hook("PreToolUse", {}, false)).toBe(403);
		expect(await issue("task-unseen")).toBeUndefined();
		expect(await issue(root)).toBeUndefined();
		expect(await issue(undefined, "other")).toBeUndefined();
		for (const actor of [undefined, child, "task-b", nested]) {
			const id = await issue(actor),
				proof = acpToolProof("transport", id, "send", args);
			expect(
				await scope.consume(
					id,
					acpToolProof("transport", id, "send", { ...args, body: "changed" }),
					"send",
				),
			).toBeUndefined();
			expect(await scope.consume(id, proof, "send")).toBe(actor ?? root);
			expect(await scope.consume(id, proof, "send")).toBeUndefined();
		}
		const prior = await issue(nested);
		await birth("a", "task-b");
		expect(
			await scope.consume(
				prior,
				acpToolProof("transport", prior, "send", args),
				"send",
			),
		).toBeUndefined();
		expect(await issue(child)).toBeUndefined();
		expect(await issue(nested)).toBeUndefined();
		expect(await issue("task-b")).toBeString();
		await children.flush();
	} finally {
		scope.close();
		await h.daemon.stop();
		h.cleanup();
	}
});

test("previous Qwen workers and borrowed CLI roots cannot perform unscoped agent operations", async () => {
	const h = await startDaemon();
	const clients: DaemonClient[] = [];
	try {
		const reg = registration({
			harness: "qwen",
			sessionId: "old-qwen",
			meta: { acp: "1" },
			pid: process.pid,
		});
		const host = await agentClient(reg);
		clients.push(host.client);
		const oldMcp = new DaemonClient();
		clients.push(oldMcp);
		await oldMcp.connect(false);
		await expect(
			oldMcp.call("hello", {
				protocol: PROTOCOL_VERSION,
				registration: { ...reg, role: "mcp" },
			}),
		).rejects.toThrow("scoped");
		const oldCli = await agentClient({ ...reg, role: "cli" });
		clients.push(oldCli.client);
		for (const method of ["inbox", "whoami", "set_identity", "send"])
			await expect(oldCli.client.call(method, {})).rejects.toThrow("verify");
	} finally {
		for (const client of clients) client.close();
		await h.daemon.stop();
		h.cleanup();
	}
});
