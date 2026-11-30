import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { piChildMessaging } from "../src/extension-pi-children.ts";
import { agentClient, registration, startDaemon, until } from "./helpers.ts";

test("a native pi host steers and stops only the addressed child", async () => {
	const { daemon, cleanup } = await startDaemon();
	const parent = await agentClient(
		registration({
			harness: "pi",
			sessionId: null,
			pid: process.pid,
			role: "extension",
		}),
	);
	const sender = await agentClient(
		registration({ name: "Sender", harness: "codex" }),
	);
	const bus = new EventEmitter();
	const adapter = piChildMessaging(
		{
			emit: (k, v) => {
				bus.emit(k, v);
			},
			on: (k, fn) => {
				bus.on(k, fn);
				return () => {
					bus.off(k, fn);
				};
			},
		},
		parent.client,
	);
	bus.on("subagents:rpc:ping", ({ requestId }) =>
		bus.emit(`subagents:rpc:ping:reply:${requestId}`, {
			success: true,
			data: { version: 2 },
		}),
	);
	const received: Array<[string, string]> = [];
	for (const action of ["steer", "stop"]) {
		const channel = `subagents:rpc:${action}`;
		bus.on(channel, ({ requestId, agentId }) => {
			received.push([action, agentId]);
			bus.emit(`${channel}:reply:${requestId}`, { success: true });
			if (action === "stop" && agentId === "pi-other")
				bus.emit("subagents:failed", { id: agentId, status: "stopped" });
		});
	}
	try {
		adapter.connected();
		bus.emit("subagents:started", {
			id: "pi-review",
			type: "reviewer",
			description: "Inspect a fixture",
		});
		bus.emit("subagents:started", { id: "pi-other", type: "critic" });
		const id = `${parent.agent.id}/sub:pi-review`;
		await until(async () =>
			(await daemon.service.subagents.list(parent.agent.id)).items.some(
				(row) =>
					row.id === id && row.messaging.mode === "direct" && row.canStop,
			),
		);
		bus.emit("subagents:usage", { id: "pi-review", model: "fixture/alpha" });
		await until(
			async () =>
				(await daemon.service.subagents.list(parent.agent.id)).items.find(
					(row) => row.id === id,
				)?.model === "fixture/alpha",
		);
		bus.emit("subagents:usage", {
			id: "pi-review",
			model: "wrong-nested",
			parentAgentId: "pi-other",
		});
		bus.emit("subagents:usage", { id: "pi-review", model: "fixture/beta" });
		await until(
			async () =>
				(await daemon.service.subagents.list(parent.agent.id)).items.find(
					(row) => row.id === id,
				)?.model === "fixture/beta",
		);
		expect(
			(await daemon.service.subagents.list(parent.agent.id)).items.find(
				(row) => row.name === "critic",
			)?.model,
		).toBeUndefined();
		await expect(
			sender.client.call("pi.child", { action: "finished", key: "pi-review" }),
		).rejects.toMatchObject({ code: "forbidden" });
		const receipt = await sender.client.call<{ message: { id: string } }>(
			"send",
			{ to: id, body: "test direct", priority: "urgent" },
		);
		await until(
			() => daemon.store.receipt(receipt.message.id, id)?.state === "delivered",
		);
		const result = await daemon.service.interrupts.stop(
			{ kind: "terminal" },
			id,
		);
		expect(result.result).toBe("pending");
		bus.emit("subagents:failed", { id: "pi-review", status: "stopped" });
		expect(received).toEqual([
			["steer", "pi-review"],
			["stop", "pi-review"],
		]);
		expect(parent.pushes).toEqual([]);
		await until(
			async () =>
				(await daemon.service.subagents.list(parent.agent.id)).items.find(
					(row) => row.id === id,
				)?.state === "done",
		);
		expect(
			(await daemon.service.subagents.list(parent.agent.id)).items.find(
				(row) => row.id === id,
			)?.model,
		).toBe("fixture/beta");
		expect(
			(await daemon.service.subagents.list(parent.agent.id)).items.find(
				(row) => row.name === "critic",
			)?.canStop,
		).toBe(true);
		expect(
			(
				await daemon.service.interrupts.stop(
					{ kind: "terminal" },
					`${parent.agent.id}/sub:pi-other`,
				)
			).result,
		).toBe("interrupted");
		parent.client.close();
		await until(
			() =>
				!daemon.service.registry.connectedSubagent(
					`${parent.agent.id}/sub:pi-other`,
				),
		);
	} finally {
		adapter.close();
		parent.client.close();
		sender.client.close();
		await daemon.stop();
		cleanup();
	}
});
