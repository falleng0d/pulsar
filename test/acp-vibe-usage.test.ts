import { expect, test } from "bun:test";
import { VibeAcpUsage } from "../src/usage/acp-vibe.ts";

function cumulative(
	input: number,
	output: number,
	cached: number,
	lastTurn: number,
) {
	return {
		update: {
			promptTokens: input,
			completionTokens: output,
			cachedTokens: cached,
			totalTokens: input + output,
			lastTurnTotalTokens: lastTurn,
		},
		usage: {
			inputTokens: input,
			outputTokens: output,
			cachedReadTokens: cached,
			totalTokens: input + output,
		},
	};
}
const fresh = cumulative(0, 0, 0, 0);
const first = cumulative(23, 4, 5, 27);
const second = cumulative(58, 12, 12, 43);
const resumed = cumulative(102, 23, 21, 55);

function finish(
	tally: VibeAcpUsage,
	value: typeof first,
	id = "input",
	stats?: unknown,
) {
	tally.userMessage(id);
	tally.observe(value.update);
	return tally.finish(value.usage, "end_turn", stats);
}

test("Vibe accepts fresh and reopened baselines, and separates cached input", () => {
	const running = new VibeAcpUsage();
	running.observe(fresh.update);
	running.begin();
	expect(finish(running, first)).toEqual({
		inputTokens: 18,
		outputTokens: 4,
		cachedReadTokens: 5,
		totalTokens: 27,
	});
	running.begin();
	expect(finish(running, second)).toEqual({
		inputTokens: 28,
		outputTokens: 8,
		cachedReadTokens: 7,
		totalTokens: 43,
	});

	const reopened = new VibeAcpUsage();
	reopened.observe({ ...second.update, lastTurnTotalTokens: 0 });
	reopened.begin();
	expect(finish(reopened, resumed)).toEqual({
		inputTokens: 35,
		outputTokens: 11,
		cachedReadTokens: 9,
		totalTokens: 55,
	});
});

test("missing, reset and detached baselines never charge prior history", () => {
	const tally = new VibeAcpUsage();
	tally.begin();
	expect(finish(tally, first)).toBeNull();
	tally.begin();
	expect(finish(tally, second)?.totalTokens).toBe(43);
	tally.begin();
	expect(finish(tally, first)).toBeNull();
	tally.userMessage("detached");
	tally.begin();
	expect(finish(tally, second)).toBeNull();
	tally.invalidate();
	tally.observe(second.update);
	tally.begin();
	expect(finish(tally, resumed)?.totalTokens).toBe(55);
});

test("overlapping inputs, wrong final readings and failed prompts are excluded", () => {
	const tally = new VibeAcpUsage();
	tally.observe(fresh.update);
	tally.begin();
	tally.userMessage("our-prompt");
	tally.userMessage("another-input");
	expect(finish(tally, first, "our-prompt")).toBeNull();
	tally.observe(first.update);
	tally.begin();
	tally.userMessage("ours");
	tally.observe({ ...second.update, lastTurnTotalTokens: 40 });
	expect(tally.finish(second.usage, "end_turn")).toBeNull();
	tally.begin();
	tally.userMessage("cancelled");
	tally.observe(resumed.update);
	expect(tally.finish(resumed.usage, "cancelled")).toBeNull();
	tally.begin();
	tally.userMessage("transport-failure");
	expect(tally.finish(null)).toBeNull();
	tally.begin();
	expect(finish(tally, resumed)).toBeNull();
});

test("a steered turn is withheld while an explicit refusal preserves usage", () => {
	const tally = new VibeAcpUsage();
	tally.observe(fresh.update);
	tally.begin();
	tally.expectSteer("missing");
	expect(finish(tally, first)).toBeNull();
	tally.begin();
	tally.expectSteer("refused")();
	expect(finish(tally, second)?.totalTokens).toBe(43);
});

const firstStep = [23, 4, 5, 23, 4, 5];
const secondStep = [58, 12, 12, 35, 8, 7];

test("Vibe reconciles distinct native model steps into one steered turn", () => {
	const tally = new VibeAcpUsage();
	tally.observe(fresh.update);
	tally.begin();
	tally.expectSteer("first");
	tally.expectSteer("second");
	tally.userMessage("initial");
	tally.userMessage("first");
	tally.userMessage("first");
	tally.userMessage("second");
	expect(
		finish(tally, second, "initial", [firstStep, firstStep, secondStep]),
	).toEqual({
		inputTokens: 46,
		cachedReadTokens: 12,
		outputTokens: 12,
		totalTokens: 70,
	});
	tally.begin();
	expect(finish(tally, resumed)?.totalTokens).toBe(55);
});

test.each([
	{ reason: "no samples", stats: undefined },
	{ reason: "missing first response", stats: [secondStep] },
	{ reason: "missing last response", stats: [firstStep] },
	{ reason: "wrong delta", stats: [firstStep, [58, 12, 12, 35, 13, 7]] },
])("Vibe excludes a steered turn with $reason", ({ stats }) => {
	const tally = new VibeAcpUsage();
	tally.observe(fresh.update);
	tally.begin();
	tally.userMessage("original");
	tally.expectSteer("exact");
	tally.userMessage("exact");
	expect(finish(tally, second, "original", stats)).toBeNull();
});

test("an unrelated input invalidates the matched native stats", () => {
	const tally = new VibeAcpUsage();
	tally.observe(fresh.update);
	tally.begin();
	tally.expectSteer("steer");
	tally.userMessage("steer");
	tally.userMessage("detached");
	expect(finish(tally, second, "next", [firstStep, secondStep])).toBeNull();
});
