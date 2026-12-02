import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { piChildMessaging } from "../src/extension-pi-children.ts";
import {
	agentClient,
	registration,
	restoreEnv,
	startDaemon,
	until,
} from "./helpers.ts";

const parentId = "11111111-1111-4111-8111-111111111111";
const targetId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const foreignId = "44444444-4444-4444-8444-444444444444";
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNgAAIAAAUAAen63NgAAAAASUVORK5CYII=",
	"base64",
);
const rec = (data: unknown) => `${JSON.stringify(data)}\n`;
const row = (id: string, text: string, image = false) =>
	rec({
		type: "message",
		id,
		timestamp: new Date().toISOString(),
		message: {
			role: "user",
			content: [
				{ type: "text", text },
				...(image
					? [
							{
								type: "image",
								mimeType: "image/png",
								data: png.toString("base64"),
							},
						]
					: []),
			],
		},
	});

test("native pi uploads and transcripts use only the exact first-level SDK session", async () => {
	const previous = process.env.PI_CODING_AGENT_DIR;
	const { daemon, home, cleanup } = await startDaemon();
	process.env.PI_CODING_AGENT_DIR = home;
	const root = join(home, "sessions", "--work--");
	await mkdir(root, { recursive: true });
	const path = (id: string) => join(root, `native_${id}.jsonl`);
	const rootFile = path(parentId);
	const member = (id: string, parentSession: string) =>
		rec({ type: "session", id, parentSession, cwd: home });
	const savedRecord = (id: string, sid: string) =>
		rec({
			type: "custom",
			customType: "subagents:record",
			data: {
				id,
				type: "reviewer",
				status: "completed",
				startedAt: Date.now() - 1000,
				completedAt: Date.now(),
				sessionFile: path(sid),
			},
		});
	await writeFile(
		rootFile,
		rec({ type: "session", id: parentId, cwd: home }) +
			row("parent", "Parent only"),
	);
	await writeFile(
		path(targetId),
		member(targetId, rootFile) + row("initial", "Existing child text"),
	);
	await writeFile(
		path(otherId),
		member(otherId, path(foreignId)) + row("other", "Other parent only"),
	);
	await writeFile(
		path(foreignId),
		rec({ type: "session", id: foreignId, cwd: home }),
	);
	const parent = await agentClient(
		registration({
			harness: "pi",
			sessionId: null,
			pid: process.pid,
			role: "extension",
			resumeKey: `pi:${parentId}`,
		}),
	);
	const target = `${parent.agent.id}/sub:target`;
	const sibling = `${parent.agent.id}/sub:sibling`;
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
	const images: string[] = [];
	const session = (id: string, image: boolean) => ({
		sessionManager: { getSessionId: () => id, getSessionFile: () => path(id) },
		model: { input: image ? ["text", "image"] : ["text"] },
		async steer(text: string, blocks: { data: string }[]) {
			if (id !== targetId) throw new Error("Wrong child");
			images.push(...blocks.map((x) => x.data));
			await appendFile(path(id), row("upload", text, true));
		},
	});
	const targetSession = session(targetId, true);
	const siblingSession = session(otherId, false);
	const slot = Symbol.for("pi-subagents:manager");
	const previousSlot = Object.getOwnPropertyDescriptor(globalThis, slot);
	Object.defineProperty(globalThis, slot, {
		configurable: true,
		value: {
			getRecord(key: string) {
				return {
					id: key,
					status: "running",
					session: key === "target" ? targetSession : siblingSession,
				};
			},
		},
	});
	const svc = daemon.service;
	let off = () => {};
	try {
		adapter.connected();
		for (const key of ["target", "sibling"])
			bus.emit("subagents:started", { id: key, type: key });
		await until(async () =>
			(await svc.subagents.list(parent.agent.id)).items.some(
				(x) => x.id === target && x.hasTranscript,
			),
		);
		expect(
			(await svc.transcripts.page(target)).events.map((e) => e.text),
		).toEqual(["Existing child text"]);
		expect((await svc.transcripts.page(sibling)).available).toBe(false);
		const liveText: string[] = [];
		off = svc.transcripts.subscribe(target, (batch) => {
			for (const event of batch) liveText.push(event.text);
		});
		await svc.transcripts.ready(target);
		const human = {
			kind: "human",
			login: "fixture@example.test",
			node: "phone",
			verified: true,
		} as const;
		const upload = (await svc.acting.run(
			human,
			"attachments.upload",
			{ agent: target },
			{
				nonce: "pi-child-image-test-01",
				files: [
					{
						name: "fixture.png",
						type: "image/png",
						size: png.length,
						sha256: createHash("sha256").update(png).digest("hex"),
					},
				],
			},
		)) as { upload: string };
		const saved = (
			await svc.attachments.write(human.login, target, upload.upload, 0, 0, png)
		).file!;
		expect(saved.imageDelivery).toBe("inline");
		await expect(
			svc.app.send(human, { ids: [sibling], imageRefs: [saved.imageRef!] }),
		).rejects.toMatchObject({ code: "bad_request" });
		const sent = await svc.app.send(human, {
			ids: [target],
			body: "New image",
			imageRefs: [saved.imageRef!],
			priority: "urgent",
		});
		if (sent.dryRun) throw Error("expected send");
		await until(
			() => svc.store.receipt(sent.message.id, target)?.state === "delivered",
		);
		expect(images).toEqual([png.toString("base64")]);
		await until(
			() => liveText.some((text) => text.includes("New image")),
			4000,
		);
		const page = await svc.transcripts.page(target);
		const image = page.events.flatMap((e) => e.images ?? [])[0]!;
		expect((await svc.transcripts.image(target, image.id)).data).toEqual(png);
		await expect(
			svc.transcripts.image(sibling, image.id),
		).rejects.toMatchObject({ code: "not_found" });
		await appendFile(
			rootFile,
			savedRecord("target", targetId) + savedRecord("sibling", otherId),
		);
		bus.emit("subagents:completed", { id: "target", status: "completed" });
		await until(async () =>
			(await svc.subagents.list(parent.agent.id)).items.some(
				(x) => x.id === target && x.state === "done",
			),
		);
		parent.client.close();
		// A new PID resumes the same native root. Only its verified saved task reappears.
		const resumed = await agentClient(
			registration({
				harness: "pi",
				sessionId: null,
				pid: process.pid + 1,
				role: "extension",
				resumeKey: `pi:${parentId}`,
			}),
		);
		try {
			const results = await svc.subagents.list(resumed.agent.id);
			expect(results.items.map((x) => x.id)).toEqual([
				`${resumed.agent.id}/sub:target`,
			]);
			expect(
				(await svc.transcripts.page(results.items[0]!.id)).events.some((e) =>
					e.text.includes("New image"),
				),
			).toBe(true);
		} finally {
			resumed.client.close();
		}
	} finally {
		off();
		adapter.close();
		parent.client.close();
		if (previousSlot) Object.defineProperty(globalThis, slot, previousSlot);
		else Reflect.deleteProperty(globalThis, slot);
		restoreEnv("PI_CODING_AGENT_DIR", previous);
		await daemon.stop();
		cleanup();
	}
});
