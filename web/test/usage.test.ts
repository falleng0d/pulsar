import { describe, expect, test } from "bun:test";
import type { UsageReport, UsageRow } from "../src/api/types.ts";
import {
	buckets,
	byHarness,
	byModel,
	cacheHitRate,
	cacheSavings,
	compact,
	costByType,
	filterRows,
	money,
	percent,
	processed,
	series,
	totals,
	usageSourceLabel,
} from "../src/usage/model.ts";

const DAY = 86_400_000;
const FROM = Date.UTC(2026, 10, 13);

function row(p: Partial<UsageRow>): UsageRow {
	return {
		machine: "m1",
		harness: "claude",
		model: "claude-opus-5-5",
		t: FROM,
		input: 0,
		cacheRead: 0,
		cacheWrite5m: 0,
		cacheWrite1h: 0,
		output: 0,
		records: 1,
		cost: 0,
		...p,
	};
}

const report: UsageReport = {
	period: "7d",
	from: FROM,
	to: FROM + 6 * DAY + 3_600_000,
	bucket: "day",
	rows: [
		row({ input: 1e6, cost: 4 }),
		row({ t: FROM + 2 * DAY, cacheRead: 1e6, cost: 0.2 }),
		row({
			machine: "m2",
			harness: "codex",
			model: "gpt-6",
			input: 500,
			cost: null,
			records: 3,
		}),
	],
	sessions: [
		{ machine: "m1", harness: "claude", count: 2 },
		{ machine: "m2", harness: "codex", count: 1 },
	],
	machines: [
		{ id: "m1", name: "studio", error: null },
		{ id: "m2", name: "mini", error: null },
	],
	prices: [
		{
			model: "claude-opus-5-5",
			input: 4,
			output: 20,
			cacheRead: 0.2,
			cacheWrite5m: 5,
			cacheWrite1h: 8,
			source: "default",
		},
	],
	scannedAt: 1,
	scanning: false,
};

describe("usage model", () => {
	test("old reports still label API estimates, local inference and unknown cost", () => {
		const rows = [
			row({ cost: 4 }),
			row({
				model: "llama|local",
				cost: 0,
				tokenSource: "local",
				costSource: "local",
			}),
			row({ model: "unknown", cost: null }),
		];
		expect(usageSourceLabel("cost", rows)).toBe(
			"API estimate · Local inference · Cost unavailable",
		);
		expect(usageSourceLabel("tokens", rows)).toBe(
			"reported tokens · local tokens",
		);
		expect(
			usageSourceLabel("cost", [row({ cost: 0.5, costSource: "reported" })]),
		).toBe("Agent-reported cost");
	});

	test("totals leave unpriced responses out of the cost and say which", () => {
		const all = { machine: null, harness: null };
		const t = totals(report, report.rows, all);
		expect(t.cost).toBeCloseTo(4.2, 6);
		expect(t.unpricedRecords).toBe(3);
		expect(t.unpricedModels).toEqual(["gpt-6"]);
		expect(t.sessions).toBe(3);
		const codex = { machine: null, harness: "codex" };
		expect(totals(report, filterRows(report.rows, codex), codex).sessions).toBe(
			1,
		);
		const m1 = { machine: "m1", harness: null };
		expect(filterRows(report.rows, m1)).toHaveLength(2);
	});

	test("cost and cache savings by type include default long-context pricing", () => {
		const model = "claude-haiku-5-5";
		const counts = {
			input: 60_000,
			cacheRead: 50_000,
			output: 1000,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		};
		const rows = [row({ ...counts, model, longContext: counts, cost: 0.035 })];
		const rate = {
			model,
			input: 0.1,
			output: 0.5,
			cacheRead: 0.01,
			cacheWrite5m: 0.125,
			cacheWrite1h: 0.2,
		};
		const standard = [{ ...rate, source: "default" as const }];
		const custom = [{ ...rate, source: "custom" as const }];
		const parts = costByType(rows, standard);
		expect(Object.values(parts).reduce((a, b) => a + b)).toBeCloseTo(0.035);
		expect(cacheSavings(rows, standard)).toBeCloseTo(0.0225);
		expect(cacheSavings(rows, custom)).toBeCloseTo(0.0045);
	});

	test("shares per harness and model follow the metric", () => {
		const cost = byHarness(report.rows, "cost");
		expect(cost[0]!.key).toBe("claude");
		expect(cost[0]!.share).toBe(1);
		const tokens = byModel(report.rows, "tokens");
		expect(tokens.map((g) => g.key)).toEqual(["claude-opus-5-5", "gpt-6"]);
	});

	test("the chart has every bucket, empty ones at zero", () => {
		expect(buckets(report)).toHaveLength(7);
		const s = series(report, report.rows, "cost");
		const claude = s.series.find((x) => x.key === "claude")!;
		expect(claude.points).toEqual([4, 0, 0.2, 0, 0, 0, 0]);
	});

	test("cache numbers", () => {
		const usage = {
			input: 1,
			cacheRead: 3,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
			cacheWriteUnspecified: 2,
			output: 9,
			records: 1,
		};
		expect(cacheHitRate(usage)).toBe(0.5);
		expect(processed(usage)).toBe(15);
		expect(
			totals(report, [row(usage), row(usage)], { machine: null, harness: null })
				.tokens.cacheWriteUnspecified,
		).toBe(4);
		expect(cacheSavings(report.rows, report.prices)).toBeCloseTo(3.8, 6);
		expect(
			cacheHitRate({
				input: 1,
				cacheRead: 3,
				cacheWrite5m: 0,
				cacheWrite1h: 0,
				output: 9,
				records: 1,
			}),
		).toBe(0.75);
	});

	test("formatting", () => {
		expect(money(0)).toBe("$0");
		expect(money(0.004)).toBe("<$0.01");
		expect(money(12.345)).toBe("$12.35");
		expect(money(12345.6)).toBe("$12,346");
		expect(compact(950)).toBe("950");
		expect(compact(1500)).toBe("1.5K");
		expect(compact(2_000_000)).toBe("2M");
		expect(compact(326_464_571)).toBe("326M");
		expect(percent(0.004)).toBe("<1%");
		expect(percent(0.5)).toBe("50%");
	});
});
