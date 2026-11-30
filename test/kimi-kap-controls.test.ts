import { expect, test } from "bun:test";
import { KimiKapControls } from "../src/harnesses/kimi-kap-controls.ts";

const root = "session_06c1e6c4-61c9-421f-a0a9-9843d51978ca";

test("KAP controls advertise and verify the exact provider profile before sending a prompt", async () => {
	const agent = {
		model: "model-a",
		thinking: "low",
		permission_mode: "manual",
		plan_mode: false,
		status: "idle",
		compacting: false,
	};
	const profileWrites: unknown[] = [];
	let profileMatches = true;
	let ignoreWrites = false;
	const client = {
		async request<T>(method: string, path: string, body?: unknown): Promise<T> {
			let result: unknown;
			if (method === "POST" && path === `/api/v1/sessions/${root}/profile`) {
				const patch = (body as { agent_config?: object })?.agent_config;
				if (patch) {
					profileWrites.push(patch);
					if (!ignoreWrites) Object.assign(agent, patch);
				}
				result = {
					agent: { ...agent },
					session: { id: profileMatches ? root : "foreign" },
				};
			} else if (path === "/api/v1/models") {
				result = {
					items: [
						{
							model: "model-a",
							display_name: "A",
							support_efforts: ["low", "high"],
						},
						{
							model: "model-b",
							display_name: "B",
							support_efforts: ["low", "high"],
						},
						{ model: "duplicate", provider: "a" },
						{ model: "duplicate", provider: "b" },
					],
				};
			} else if (path === `/api/v1/sessions/${root}/skills`) {
				result = {
					skills: [
						{
							name: "exact",
							path: "/private/skill.md",
							description: "Qualified skill",
						},
						{ name: "terminal-only", scopes: ["tui"] },
						{ name: "server-only", scopes: ["web"] },
					],
				};
			} else throw new Error(`unexpected request ${method} ${path}`);
			return result as T;
		},
	};
	const controls = new KimiKapControls(client);
	const catalog = await controls.catalog(root, "main");
	expect(catalog.configOptions).toMatchObject([
		{ id: "mode", category: "mode", currentValue: "default" },
		{
			id: "model",
			category: "model",
			currentValue: "model-a",
			options: [{ value: "model-a" }, { value: "model-b" }],
		},
		{ id: "thinking", category: "thought_level", currentValue: "low" },
	]);
	expect(JSON.stringify(catalog)).not.toContain("/private/");
	expect(
		catalog.availableCommands.some((c) => c.name.includes("terminal-only")),
	).toBe(false);
	expect(
		catalog.availableCommands.some((c) => c.name === "skill:server-only"),
	).toBe(true);
	expect(await controls.catalog(root, "agent-0")).toEqual({
		configOptions: [],
		availableCommands: [
			expect.objectContaining({ name: "usage" }),
			expect.objectContaining({ name: "tasks" }),
		],
	});
	expect(
		await controls.command(
			root,
			"main",
			"/skill:exact check previous\nkeep both lines",
		),
	).toEqual({
		kind: "skill",
		skill: { name: "exact", args: "check previous\nkeep both lines" },
	});
	await expect(
		controls.command(root, "agent-0", "/skill:exact"),
	).rejects.toThrow();
	await expect(
		controls.command(root, "main", "/skill:terminal-only"),
	).rejects.toThrow();
	await expect(
		controls.set(root, "main", "model", "duplicate"),
	).rejects.toThrow();
	await controls.set(root, "main", "model", "model-b");
	await controls.set(root, "main", "thinking", "high");
	await controls.set(root, "main", "mode", "plan");
	await controls.set(root, "main", "mode", "auto");
	expect(profileWrites).toEqual([
		{ model: "model-b" },
		{ thinking: "high" },
		{ plan_mode: true },
		{ plan_mode: false, permission_mode: "auto" },
	]);
	agent.status = "running";
	await expect(controls.set(root, "main", "mode", "default")).rejects.toThrow(
		"idle",
	);
	expect(profileWrites).toHaveLength(4);
	agent.status = "idle";
	ignoreWrites = true;
	await expect(controls.set(root, "main", "mode", "default")).rejects.toThrow(
		"confirm",
	);
	profileMatches = false;
	await expect(controls.catalog(root, "main")).rejects.toThrow(
		"exact session profile",
	);
});
