import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvokeSkill } from "../src/service/antigravity-controls.ts";
import { Controls } from "../src/service/controls.ts";
import type { Agent } from "../src/types.ts";

const user = {
	kind: "human",
	login: "fixture",
	node: "phone",
	verified: true,
} as const;
const sid = "01234567-89ab-cdef-0123-456789abcdef";
const fixtureAgent = (harness: string, cwd: string) =>
	({
		id: `${harness}:${sid}`,
		harness,
		sessionId: sid,
		pid: 32045,
		status: "idle",
		registered: true,
		cwd,
		meta: {},
	}) as Agent;
const writeSkill = async (file: string, name: string, flags = "") => {
	await mkdir(file, { recursive: true });
	await writeFile(
		join(file, "SKILL.md"),
		`---\nname: ${name}\ndescription: fixture\n${flags}---\nInstructions.`,
	);
};

test("Claude outside tmux requests only model-invocable skills from the verified session", async () => {
	const home = await mkdtemp(join(tmpdir(), "pulsar-skill-"));
	const prev = process.env.CLAUDE_CONFIG_DIR;
	process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
	try {
		const cwd = join(home, "work");
		await mkdir(cwd);
		const agent = fixtureAgent("claude", cwd);
		const conf = join(home, ".claude");
		await mkdir(join(conf, "sessions"), { recursive: true });
		const rec = join(conf, "sessions", `${agent.pid}.json`);
		await writeFile(
			rec,
			JSON.stringify({
				pid: agent.pid,
				sessionId: sid,
				messagingSocketPath: "fixture",
			}),
		);
		for (const [name, flags] of [
			["working", ""],
			["manual", "disable-model-invocation: true\n"],
			["hidden", "user-invocable: false\n"],
			["disabled", ""],
			["useronly", ""],
		] as const)
			await writeSkill(join(conf, "skills", name), name, flags);
		await writeFile(
			join(conf, "settings.json"),
			JSON.stringify({
				skillOverrides: { disabled: "off", useronly: "user-invocable-only" },
			}),
		);
		const messages: string[] = [];
		const invoke: InvokeSkill = async (target, body, who) => {
			expect(who).toBe(user);
			expect(target).toBe(agent);
			messages.push(body);
			return { result: "ok", via: "inbox" };
		};
		const controls = new Controls({
			lookup: () => agent,
			sessions: { extensionFor: () => undefined },
			invokeSkill: invoke,
			ports: { pane: async () => null },
			catalog: { home: () => home, version: async () => null },
		});
		const catalog = await controls.commands(agent.id);
		expect(catalog.runnable).toBe(true);
		expect(
			catalog.commands.filter((c) => !c.terminalOnly).map((c) => c.name),
		).toEqual(["working"]);
		expect(
			catalog.commands.some(
				(c) => c.name === "disabled" || c.name === "hidden",
			),
		).toBe(false);
		for (const name of ["manual", "disabled", "hidden", "useronly", "unknown"])
			expect((await controls.run(agent, `/${name}`, user)).result).toBe(
				"unsupported",
			);
		expect((await controls.run(agent, "/working")).result).toBe("blocked");
		expect((await controls.run(agent, "/working alpha", user)).result).toBe(
			"ok",
		);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain('arguments "alpha"');
		await writeFile(
			rec,
			JSON.stringify({
				pid: agent.pid,
				sessionId: "wrong",
				messagingSocketPath: "fixture",
			}),
		);
		expect((await controls.run(agent, "/working", user)).result).toBe(
			"unsupported",
		);
	} finally {
		if (prev === undefined) delete process.env.CLAUDE_CONFIG_DIR;
		else process.env.CLAUDE_CONFIG_DIR = prev;
		await rm(home, { recursive: true, force: true });
	}
});

test("Codex outside tmux sends the provider-listed typed skill to the exact loaded thread", async () => {
	const home = await mkdtemp(join(tmpdir(), "pulsar-skill-"));
	try {
		const agent = fixtureAgent("codex", home);
		for (const name of ["working", "disabled", "ambiguous"])
			await writeSkill(join(home, ".codex", "skills", name), name);
		let status = "idle",
			actualId = sid;
		const mutations: Array<[string, unknown]> = [];
		const path = join(home, ".codex", "skills", "working", "SKILL.md");
		const controls = new Controls({
			lookup: () => agent,
			sessions: { extensionFor: () => undefined },
			ports: {
				pane: async () => null,
				codex: async (calls) =>
					calls.map(([method, p]) => {
						if (method === "thread/read")
							return {
								thread: { id: actualId, cwd: home, status: { type: status } },
							};
						if (method === "skills/list")
							return {
								data: [
									{
										cwd: home,
										skills: [
											{ name: "working", path, enabled: true },
											{ name: "disabled", path, enabled: false },
											{ name: "ambiguous", path, enabled: true },
											{ name: "ambiguous", path: `${path}2`, enabled: true },
										],
									},
								],
							};
						mutations.push([method, p]);
						return method === "turn/start"
							? { turn: { id: "turn" } }
							: { queuedSubmission: { id: "queue" } };
					}),
			},
			catalog: { home: () => home, version: async () => null },
		});
		const catalog = await controls.commands(agent.id);
		expect(
			catalog.commands.filter((c) => !c.terminalOnly).map((c) => c.name),
		).toEqual(["working"]);
		expect(
			(await controls.run(agent, "/working --selector test", user)).result,
		).toBe("ok");
		status = "active";
		expect((await controls.run(agent, "/working", user)).result).toBe("ok");
		expect(mutations.map(([m]) => m)).toEqual([
			"thread/queue/add",
			"thread/queue/add",
		]);
		expect(mutations[0]?.[1]).toMatchObject({
			threadId: sid,
			input: [
				{ type: "text", text: "$working --selector test" },
				{ type: "skill", name: "working", path },
			],
		});
		status = "notLoaded";
		expect((await controls.run(agent, "/working", user)).result).toBe(
			"unsupported",
		);
		status = "idle";
		actualId = "wrong";
		expect((await controls.run(agent, "/working", user)).result).toBe(
			"unsupported",
		);
		expect(mutations).toHaveLength(2);
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
