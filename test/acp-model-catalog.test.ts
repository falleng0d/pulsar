import { expect, test } from "bun:test";
import { AcpSessionControls } from "../src/harnesses/acp-controls.ts";

test("large ACP model catalogs allow exact selection beyond the menu and keep the current model visible", () => {
	const controls = new AcpSessionControls();
	const options = Array.from({ length: 5000 }, (_, i) => ({
		value: `model-${i}`,
		name: `Provider model ${i}`,
	}));
	controls.install({
		configOptions: [
			{
				id: "model",
				category: "model",
				name: "Model",
				type: "select",
				currentValue: "model-4999",
				options,
			},
		],
	});
	const choices = controls.commandChoices("model");
	expect(choices.some(({ value }) => value === "model-179")).toBe(true);
	expect(choices.some(({ value }) => value === "model-4999")).toBe(true);
	expect(choices.some(({ value }) => value === "model-4998")).toBe(false);
	expect(controls.hasChoice("model", "model-4998")).toBe(true);
	expect(controls.hasChoice("model", "unknown")).toBe(false);
});

test("a provider can withdraw the current model and selector", () => {
	const controls = new AcpSessionControls();
	controls.install({
		configOptions: [
			{
				id: "model",
				name: "Model",
				category: "model",
				type: "select",
				currentValue: "local",
				options: [{ value: "local", name: "Local" }],
			},
		],
	});
	expect(controls.model).toBe("local");
	controls.update({ sessionUpdate: "config_option_update", configOptions: [] });
	expect(controls.model).toBeNull();
	expect(controls.commandChoices("model")).toEqual([]);
});

test("commands with required input stay out of one-tap Run even without a hint", () => {
	const controls = new AcpSessionControls();
	controls.update({
		sessionUpdate: "available_commands_update",
		availableCommands: [
			{ name: "review", description: "Review a change", input: { hint: "" } },
			{ name: "status", description: "Show status", input: null },
		],
	});
	const [review, status] = controls.catalog();
	expect(review?.args).toBe("<input>");
	expect(status?.args).toBeUndefined();
});

for (const protocol of ["config", "legacy"] as const) {
	test(`large ${protocol} ACP mode catalogs retain the active mode and allow switching beyond the wire limit`, async () => {
		const controls = new AcpSessionControls();
		const options = Array.from({ length: 5000 }, (_, i) => ({
			value: `mode-${i}`,
			name: `Provider mode ${i}`,
		}));
		const config = (currentValue: string) => ({
			id: "agent-mode",
			category: "mode" as const,
			type: "select" as const,
			name: "Mode",
			currentValue,
			options,
		});
		controls.install(
			protocol === "config"
				? { configOptions: [config("mode-4999")] }
				: {
						modes: {
							currentModeId: "mode-4999",
							availableModes: options.map(({ value, name }) => ({
								id: value,
								name,
							})),
						},
					},
		);
		const choices = controls.modeChoices();
		expect(Buffer.byteLength(JSON.stringify(choices))).toBeLessThanOrEqual(
			128 * 1024 + 1,
		);
		expect(choices.some(({ id }) => id === "mode-4999")).toBe(true);
		expect(choices.some(({ id }) => id === "mode-4998")).toBe(false);
		const calls: unknown[] = [];
		const agent = {
			request: async (...args: unknown[]) => {
				calls.push(args.slice(0, 2));
				return { configOptions: [config("mode-4998")] };
			},
		} as unknown as Parameters<typeof controls.select>[0];
		expect(await controls.select(agent, "thread", "mode-4998")).toEqual({
			result: "ok",
			mode: "mode-4998",
		});
		expect(calls).toEqual([
			protocol === "config"
				? [
						"session/set_config_option",
						{ sessionId: "thread", configId: "agent-mode", value: "mode-4998" },
					]
				: ["session/set_mode", { sessionId: "thread", modeId: "mode-4998" }],
		]);
		expect(controls.modeChoices().some(({ id }) => id === "mode-4998")).toBe(
			true,
		);
	});
}

test("ACP and native extension catalogs keep short entries past 500 within the socket budget", async () => {
	const { answerControl } = await import("../src/extension-controls.ts");
	const { Catalogs } = await import("../src/service/catalog.ts");
	const { agentRecord } = await import("./subagent-fixtures.ts");
	const commands = Array.from({ length: 6000 }, (_, i) => ({
		name: `skill:fixture-${i}`,
		description: i < 1000 ? "Short" : "🎵".repeat(145),
		source: "skill",
	}));
	const controls = new AcpSessionControls();
	controls.update({
		sessionUpdate: "available_commands_update",
		availableCommands: commands,
	});
	const advertised = controls.catalog();
	expect(advertised.some((item) => item.name === "skill:fixture-999")).toBe(
		true,
	);
	expect(Buffer.byteLength(JSON.stringify(advertised))).toBeLessThanOrEqual(
		512 * 1024 + 1,
	);
	for (const harness of ["pi", "omp"]) {
		const host = {
			pi: { getCommands: () => commands },
			ctx: undefined,
			harness,
		};
		const response = await answerControl({ kind: "commands" }, host);
		expect(
			Buffer.byteLength(JSON.stringify(response.commands)),
		).toBeLessThanOrEqual(512 * 1024 + 1);
		const catalogs = new Catalogs({
			version: async () => null,
			extension: async () => response,
			opencode: async () => ({ ok: true, body: [] }),
		});
		const catalog = await catalogs.list(agentRecord({ harness, cwd: null }));
		const entry = catalog.commands.find(
			(item) => item.name === "skill:fixture-999",
		);
		expect(entry?.skill).toBe(true);
		expect(!!entry?.terminalOnly).toBe(harness === "omp");
	}
});

test("ACP legacy thinking aliases do not appear as session modes", () => {
	const controls = new AcpSessionControls();
	const availableModes = [
		{ id: "off", name: "Thinking: off" },
		{ id: "high", name: "Thinking: high" },
	];
	const thinking = {
		id: "thinking",
		name: "Thinking",
		type: "select" as const,
		category: "thought_level" as const,
		currentValue: "off",
		options: availableModes
			.map(({ id, name }) => ({ value: id, name }))
			.reverse(),
	};
	controls.install({
		modes: { currentModeId: "off", availableModes },
		configOptions: [thinking],
	});
	expect(controls.modeChoices()).toEqual([]);
	expect(controls.commandChoices("effort").map(({ value }) => value)).toEqual([
		"high",
		"off",
	]);
	controls.update({
		sessionUpdate: "current_mode_update",
		currentModeId: "high",
	});
	controls.update({ sessionUpdate: "config_option_update", configOptions: [] });
	expect(controls.modeChoices()).toEqual([]);

	const distinct = new AcpSessionControls();
	distinct.install({
		modes: {
			currentModeId: "off",
			availableModes: [
				{ id: "off", name: "Permission checks off" },
				{ id: "high", name: "High scrutiny" },
			],
		},
		configOptions: [thinking],
	});
	expect(distinct.modeChoices().map(({ label }) => label)).toEqual([
		"Permission checks off",
		"High scrutiny",
	]);
	expect(distinct.current("effort")).toBe("off");
});
