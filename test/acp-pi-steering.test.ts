import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	bindPiAcpHost,
	PiAcpSteering,
} from "../src/harnesses/acp-pi-steering.ts";

test("managed pi steers only its active session and confirms the exact native message", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-pi-steer-"));
	const path = join(dir, "pi");
	const bridge = new PiAcpSteering(path);
	const signal = new AbortController();
	let idle = true;
	const ctx = {
		isIdle: () => idle,
		signal: signal.signal,
		sessionManager: { getSessionId: () => "native-owned" },
	};
	const other = {
		...ctx,
		sessionManager: { getSessionId: () => "other" },
	};
	const handlers = new Map<
		string,
		(event: unknown, context?: typeof ctx) => unknown
	>();
	let sent = Promise.withResolvers<{ customType: string; content: string }>();
	const host = {
		on(
			event: string,
			handler: (event: unknown, context?: typeof ctx) => unknown,
		) {
			handlers.set(event, handler);
		},
		sendMessage(
			message: { customType: string; content: string },
			options: unknown,
		) {
			expect(options).toEqual({ deliverAs: "steer", triggerTurn: true });
			sent.resolve(message);
		},
	};
	const ready = Promise.withResolvers<void>();
	bridge.onChange = () => {
		if (bridge.ready) ready.resolve();
	};
	try {
		await bridge.listen();
		await bridge.own(process.ppid);
		bridge.bind("native-owned");
		expect(await bindPiAcpHost(host, path, ctx)).toBe(true);
		await ready.promise;
		expect(await bridge.steer("no active run", () => {})).toBe("idle");
		idle = false;
		handlers.get("agent_start")?.({}, other);
		expect(await bridge.steer("not the other run", () => {})).toBe("idle");
		handlers.get("agent_start")?.({}, ctx);
		const delivered = bridge.steer("urgent", () => {});
		const message = { role: "custom", ...(await sent.promise) };
		handlers.get("message_start")?.({ message }, other);
		handlers.get("message_start")?.(
			{ message: { ...message, content: "else" } },
			ctx,
		);
		handlers.get("message_start")?.({ message }, ctx);
		expect(await delivered).toBe("injected");
		sent = Promise.withResolvers<{ customType: string; content: string }>();
		const eventual = Promise.withResolvers<string>();
		const retained = bridge.steer("owned by Pi", eventual.resolve);
		const heldMessage = { role: "custom", ...(await sent.promise) };
		handlers.get("agent_end")?.({}, ctx);
		expect(await retained).toBe("retained");
		expect(bridge.canSubmit).toBe(false);
		handlers.get("agent_start")?.({}, ctx);
		handlers.get("message_start")?.({ message: heldMessage }, ctx);
		expect(await eventual.promise).toBe("injected");
		signal.abort();
		expect(await bridge.steer("settled", () => {})).toBe("idle");
	} finally {
		bridge.close();
		await rm(dir, { recursive: true, force: true });
	}
});
