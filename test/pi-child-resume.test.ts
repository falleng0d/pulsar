import { expect, test } from "bun:test";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cleanSubagentList } from "../src/federation/subagents.ts";
import { forParentBody } from "../src/service/subagents.ts";
import {
	agentClient,
	registration,
	restoreEnv,
	startDaemon,
} from "./helpers.ts";

test("a finished pi child resumes only by explicit delivery to its verified parent", async () => {
	const previous = process.env.PI_CODING_AGENT_DIR;
	const { daemon, home, cleanup } = await startDaemon();
	process.env.PI_CODING_AGENT_DIR = home;
	const rootId = crypto.randomUUID();
	const children = ["12345678-1234-412", "12345678-1234-413"].map((key) => ({
		key,
		id: crypto.randomUUID(),
	}));
	const folder = join(home, "sessions", "--example--");
	await mkdir(folder, { recursive: true });
	const path = (id: string) => join(folder, `native_${id}.jsonl`);
	const lines = (rows: unknown[]) =>
		`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;
	await writeFile(
		path(rootId),
		lines([
			{ type: "session", id: rootId, cwd: home },
			...children.map((c) => ({
				type: "custom",
				customType: "subagents:record",
				data: {
					id: c.key,
					type: "reviewer",
					status: "completed",
					startedAt: Date.now() - 2000,
					completedAt: Date.now(),
					sessionFile: path(c.id),
				},
			})),
		]),
	);
	for (const c of children)
		await writeFile(
			path(c.id),
			lines([
				{ type: "session", id: c.id, cwd: home, parentSession: path(rootId) },
			]),
		);
	const parent = await agentClient(
		registration({
			harness: "pi",
			pid: process.pid,
			sessionId: null,
			resumeKey: `pi:${rootId}`,
			sessionFile: path(rootId),
			role: "extension",
		}),
	);
	try {
		const user = { kind: "human", login: "op", node: "test" } as const;
		const chosen = children[1]!;
		const list = await daemon.service.subagents.list(parent.agent.id);
		const child = list.items.find((row) => row.id.endsWith(chosen.key))!;
		expect(child.piResumeSessionId).toBe(chosen.id);
		expect(child.canForwardAttachments).toBe(true);
		const savedScope = await daemon.service.subagents.attachmentForwardScope(
			parent.agent.id,
			child.id,
			chosen.id,
		);
		expect(savedScope).toBeTruthy();
		const body = 'Read this exactly:\n"resume":"sibling"';
		const message = { ids: [child.id], body };
		await expect(daemon.service.app.send(user, message)).rejects.toMatchObject({
			code: "subagent_unreachable",
		});
		const send = () =>
			daemon.service.app.send(user, {
				...message,
				viaParent: true,
				clientId: "resume-pi-spec",
			});
		const [sent, retry] = await Promise.all([send(), send()]);
		if (sent.dryRun || retry.dryRun) throw Error("Expected delivery");
		expect(sent.message.id).toBe(retry.message.id);
		expect(sent.message.body).toContain(chosen.id);
		expect(JSON.parse(sent.message.body.split("\n\n")[1]!)).toMatchObject({
			resume: chosen.key,
			prompt: body,
		});
		expect(sent.receipts.map((r) => r.agentId)).toEqual([parent.agent.id]);
		const peer = cleanSubagentList(list, "remote", parent.agent.id).items.find(
			(i) => i.id.endsWith(chosen.key),
		)!;
		expect(forParentBody(peer, body)).toBe(sent.message.body);
		expect(
			forParentBody({ ...peer, piResumeSessionId: "malformed" }, body),
		).not.toContain("native Agent tool");
		// A new journal binding for this same plugin key invalidates the old SDK destination.
		const rebound = crypto.randomUUID();
		await writeFile(
			path(rebound),
			lines([
				{
					type: "session",
					id: rebound,
					cwd: home,
					parentSession: path(rootId),
				},
			]),
		);

		await appendFile(
			path(rootId),
			lines([
				{
					type: "custom",
					customType: "subagents:record",
					data: {
						id: chosen.key,
						type: "reviewer",
						status: "completed",
						startedAt: Date.now() - 1000,
						completedAt: Date.now(),
						sessionFile: path(rebound),
					},
				},
			]),
		);
		expect(
			await daemon.service.subagents.attachmentForwardScope(
				parent.agent.id,
				child.id,
				chosen.id,
			),
		).toBeUndefined();
		expect(
			await daemon.service.subagents.attachmentForwardScope(
				parent.agent.id,
				child.id,
				rebound,
			),
		).not.toBe(savedScope);
	} finally {
		parent.client.close();
		restoreEnv("PI_CODING_AGENT_DIR", previous);
		await daemon.stop();
		cleanup();
	}
});
