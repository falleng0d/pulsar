import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpChildren } from "../src/harnesses/acp-children.ts";
import { KiloEvents } from "../src/harnesses/kilo-events.ts";
import { ipcEndpoint } from "../src/ipc.ts";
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
			} else tools.push(`${p} ${v.sessionUpdate}`);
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
		const bad = connect(ipcEndpoint(path));
		const badClosed = once(bad, "close");
		readFrames(bad, () => writeFrame(bad, { event: "prove", data: "wrong" }));
		await badClosed;
		const socket = connect(ipcEndpoint(path));
		readFrames(socket, (f) => {
			if (!("event" in f)) return;
			if (f.event === "challenge")
				writeFrame(socket, {
					event: "prove",
					data: createHmac("sha256", "fixture")
						.update(`kilo-events:${f.data}`)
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
		expect(parts).toEqual([`${child} prt_12345678 assistant Answer`]);
		expect(tools).toEqual([`${child} tool_call`, `${child} tool_call_update`]);
		expect(states).toContain(`${child} Actual child running`);
		expect(states).toContain(`${child}  idle`);
		socket.destroy();
	} finally {
		service.close();
		await rm(temp, { recursive: true, force: true });
	}
});

test("restored Kilo host pages exact descendants and suppresses saved native parts", async () => {
	const { startDaemon } = await import("./helpers.ts");
	const { daemon, cleanup } = await startDaemon();
	const { mkdir, writeFile } = await import("node:fs/promises");
	const { dirname } = await import("node:path");
	const { hash, indexFile, logFile } = await import(
		"../src/harnesses/acp-child-index.ts"
	);
	const { prepareKiloPlugin } = await import("../src/harnesses/kilo-plugin.ts");
	const root = "ses_aaaaaaaa",
		a = "ses_bbbbbbbb",
		b = "ses_cccccccc",
		foreign = "ses_dddddddd",
		otherRoot = "ses_eeeeeeee";
	const ids = [a, b],
		dir = await mkdtemp(join(tmpdir(), "pulsar-kilo-restore-")),
		key = "fixture",
		socketPath = join(dir, "ev");
	const receiver = new KiloEvents(socketPath, key),
		seen = new Map<string, string>(),
		emitted: string[] = [],
		resumed: string[] = [];
	const children = {
		announced: (id: string) => seen.has(id),
		ownedBy: (id: string, parent: string) => seen.get(id) === parent,
		update: (parent: string, event: { sessionId: string }) =>
			seen.set(event.sessionId, parent),
		recordNativeText: (
			id: string,
			k: string,
			_role: string,
			text: string,
			ts: number,
		) => emitted.push([id, k, text, ts].join(" ")),
	};
	try {
		const idx = indexFile("kilo", root);
		await mkdir(dirname(idx), { recursive: true });
		await writeFile(
			idx,
			JSON.stringify(ids.map((id) => ({ key: hash(id), sessionId: id }))),
		);
		await writeFile(
			logFile("kilo", root, hash(a)),
			`${JSON.stringify({ id: `acp:native:${hash("prt_aaaaaaaa")}` })}\n`,
		);
		await receiver.listen();
		const env: NodeJS.ProcessEnv = {};
		await prepareKiloPlugin(env, dir, "tool fixture", {
			path: socketPath,
			key,
		});
		const host = (await import(JSON.parse(env.KILO_CONFIG_CONTENT!).plugin[0]))
			.default;
		const complete = Promise.withResolvers<void>();
		receiver.onStatus = (_parent, id, state) => {
			if (state === "completed") {
				resumed.push(id);
				if (id === b) complete.resolve();
			}
		};
		await receiver.bind(root, children as unknown as AcpChildren, true);
		const row = (id: string, parentID: string) => ({ id, parentID, title: id });
		const message = (id: string, old: boolean) => {
			const tag = old ? "old" : "new",
				part = old ? "prt_aaaaaaaa" : "prt_bbbbbbbb",
				m = tag + id;
			return {
				info: {
					id: m,
					sessionID: id,
					role: "assistant",
					time: { created: old ? 100 : 200 },
				},
				parts: [
					{
						id: part,
						messageID: m,
						sessionID: id,
						type: "text",
						text: id + tag,
						time: { start: old ? 100 : 200, end: 201 },
					},
				],
			};
		};
		await host({
			client: {
				session: {
					get: async ({ path: { id } }: { path: { id: string } }) => ({
						data: row(id, id === foreign ? otherRoot : root),
					}),
					children: async ({ path: { id } }: { path: { id: string } }) => ({
						data:
							id === root
								? [row(a, root), row(foreign, root), row(b, root)]
								: [],
					}),
					status: async () => ({ data: {} }),
					messages: async ({
						path: { id },
						query: { before },
					}: {
						path: { id: string };
						query: { before?: string };
					}) => ({
						data: [message(id, !!before)],
						response: {
							headers: new Headers(
								before ? {} : { "X-Next-Cursor": "previous" },
							),
						},
					}),
				},
			},
		});
		await complete.promise;
		expect(resumed).toEqual(ids);
		expect(seen.has(foreign)).toBe(false);
		expect(emitted).toEqual([
			`${a} prt_bbbbbbbb ${a}new 200`,
			`${b} prt_aaaaaaaa ${b}old 100`,
			`${b} prt_bbbbbbbb ${b}new 200`,
		]);
	} finally {
		receiver.close();
		await daemon.stop();
		cleanup();
		await rm(dir, { recursive: true, force: true });
	}
});

test("a missing Pulsar event socket lets the native Kilo process exit normally", async () => {
	const { execFileSync } = await import("node:child_process");
	const { prepareKiloPlugin } = await import("../src/harnesses/kilo-plugin.ts");
	const dir = await mkdtemp(join(tmpdir(), "pulsar-kilo-offline-"));
	try {
		const env: NodeJS.ProcessEnv = {};
		await prepareKiloPlugin(env, dir, "test", {
			path: join(dir, "missing"),
			key: "events",
		});
		const url = JSON.parse(env.KILO_CONFIG_CONTENT!).plugin[0];
		execFileSync(
			"node",
			[
				"--input-type=module",
				"-e",
				"const host = (await import(process.argv[1])).default; await host({client:{}});",
				url,
			],
			{ timeout: 5000, stdio: "pipe" },
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
