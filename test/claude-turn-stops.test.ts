import { expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { claudeSessionHook } from "../src/hook.ts";
import { restoreEnv, startDaemon } from "./helpers.ts";
import { agentRecord } from "./subagent-fixtures.ts";

test("Claude Stop binds the pending request to its parent session, native process, and prompt", async () => {
	const { daemon, home, cleanup } = await startDaemon();
	const previous = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = home;
	try {
		const svc = daemon.service;
		const pid = process.pid;
		const sessionId = crypto.randomUUID();
		const id = `claude:${sessionId}`;
		const a = svc.registry.upsert(
			agentRecord({ id, sessionId, pid, harness: "claude", status: "busy" }),
		);
		const dir = join(home, "sessions");
		await mkdir(dir, { recursive: true });
		const sessionFile = join(dir, `${pid}.json`);
		const register = (sessionId: string) =>
			writeFile(sessionFile, JSON.stringify({ pid, sessionId }));
		await register(sessionId);
		const first = crypto.randomUUID(),
			second = crypto.randomUUID();
		const hook = async (event: string, prompt: string, child?: string) => {
			let response: unknown;
			await claudeSessionHook(
				JSON.stringify({
					hook_event_name: event,
					prompt_id: prompt,
					session_id: sessionId,
					agent_id: child,
				}),
				async (text) => {
					response = JSON.parse(text);
				},
				join(home, "bus.sock"),
				pid,
				"turn",
			);
			return response;
		};
		await hook("PreToolUse", first);
		expect(svc.registry.canStop(a)).toBe(false);
		await hook("UserPromptSubmit", first);
		expect(svc.registry.canStop(a)).toBe(true);
		const stop = () => svc.stopAgent({ kind: "terminal" }, id);
		expect(await stop()).toMatchObject({
			result: "pending",
			via: "claude-hook",
		});
		expect(await hook("PreToolUse", first, "child")).toBeUndefined();
		expect(await hook("PostToolUse", second)).toBeUndefined();
		await register(crypto.randomUUID());
		expect(await hook("PreToolUse", first)).toBeUndefined();
		await register(sessionId);
		expect(await hook("PreToolUse", first)).toMatchObject({
			continue: false,
			hookSpecificOutput: { permissionDecision: "deny" },
		});
		// Parallel tools of the stopped turn must also stop.
		expect(await hook("PostToolUse", first)).toMatchObject({ continue: false });
		expect(svc.registry.canStop(a)).toBe(false);
		await hook("UserPromptSubmit", second);
		expect(await hook("PostToolUse", first)).toBeUndefined();
		await hook("Stop", first);
		expect(await hook("PreToolUse", second)).toBeUndefined();
		expect(svc.registry.canStop(a)).toBe(true);
		await hook("StopFailure", second);
		expect(svc.registry.canStop(a)).toBe(false);
	} finally {
		restoreEnv("CLAUDE_CONFIG_DIR", previous);
		await daemon.stop();
		cleanup();
	}
});
