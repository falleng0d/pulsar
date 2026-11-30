import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpChildren } from "../src/harnesses/acp-children.ts";
import { KiloEvents } from "../src/harnesses/kilo-events.ts";
import { readFrames, writeFrame } from "../src/rpc.ts";

test("native Kilo events require a verified host, exact ancestry and public part type", async () => {
	const temp = await mkdtemp(join(tmpdir(), "pulsar-kilo-event-")),
		path = join(temp, "ev");
	const root = "ses_11111111",
		child = "ses_22222222",
		sibling = "ses_33333333";
	const service = new KiloEvents(path, "fixture");
	const parent = new Map<string, string>(),
		parts: string[] = [],
		states: string[] = [],
		tools: string[] = [];
	const children = {
		announced: (id: string) => parent.has(id),
		ownedBy: (id: string, p: string) => parent.get(id) === p,
		update(
			p: string,
			v: {
				sessionUpdate: string;
				sessionId: string;
				title?: string;
				state?: { state: string };
			},
		) {
			if (v.sessionUpdate === "subagent_update") {
				if (!parent.has(v.sessionId)) parent.set(v.sessionId, p);
				if (v.title || v.state)
					states.push([v.sessionId, v.title, v.state?.state].join(" "));
			} else tools.push(p + " " + v.sessionUpdate);
		},
		recordNativeText: (id: string, key: string, role: string, text: string) =>
			parts.push([id, key, role, text].join(" ")),
	};
	let done!: () => void;
	const complete = new Promise<void>((resolve) => {
		done = resolve;
	});
	service.onStatus = (p, id, status) => {
		if (p === root && id === child && status === "completed") done();
	};
	service.deliveryEcho = (_, text) => text === "DELIVERY";
	try {
		await service.listen();
		service.bind(root, children as unknown as AcpChildren);
		const bad = connect(path);
		const badClosed = once(bad, "close");
		readFrames(bad, () => writeFrame(bad, { event: "prove", data: "wrong" }));
		await badClosed;
		const socket = connect(path);
		readFrames(socket, (f) => {
			if (!("event" in f)) return;
			if (f.event === "challenge")
				writeFrame(socket, {
					event: "prove",
					data: createHmac("sha256", "fixture")
						.update("kilo-events:" + f.data)
						.digest("hex"),
				});
			if (f.event !== "owned") return;
			const publish = (path: string[], v: object) =>
				writeFrame(socket, { event: "child", data: { path, ...v } });
			const t = (text: string, role = "assistant") => ({
				type: "text",
				id: "prt_12345678",
				role,
				text,
			});
			publish([sibling, child], { status: "running", part: t("foreign") });
			publish([root], { part: t("duplicate root") });
			publish([root, child], {
				status: "running",
				meta: { title: "Actual child", cwd: "/scratch" },
			});
			publish([root, sibling, child], { part: t("reparented") });
			publish([root, child], { part: { ...t("private"), type: "reasoning" } });
			publish([root, child], { part: t("DELIVERY", "user") });
			publish([root, child], { part: t("Answer") });
			publish([root, child], {
				part: {
					id: "prt_33333333",
					type: "tool",
					name: "read",
					callId: "call_1",
					input: {},
					output: "public output",
				},
			});
			publish([root, child], { status: "completed" });
		});
		await complete;
		expect(parts).toEqual([child + " prt_12345678 assistant Answer"]);
		expect(tools).toEqual([child + " tool_call", child + " tool_call_update"]);
		expect(states).toContain(child + " Actual child running");
		expect(states).toContain(child + "  idle");
		socket.destroy();
	} finally {
		service.close();
		await rm(temp, { recursive: true, force: true });
	}
});
