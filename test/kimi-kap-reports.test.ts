import { expect, test } from "bun:test";
import { kimiKapUsage } from "../src/harnesses/kimi-kap-reports.ts";

test("Kimi usage paginates backward and uses each settled turn total once", async () => {
	const root = "session_06c1e6c4-61c9-421f-a0a9-9843d51978ca";
	const usage = { input_other: 20, output: 4, input_cache_read: 5 };
	const slots: Array<string | null> = [];
	const client = {
		async request<T>(method: string, path: string): Promise<T> {
			expect(method).toBe("GET");
			expect(path).toStartWith(`/api/v1/sessions/${root}/agents/main/turns?`);
			const before = new URL(path, "http://127.0.0.1").searchParams.get(
				"before_ordinal",
			);
			slots.push(before);
			const turn = (ordinal: number, extras = {}) => ({
				ordinal,
				kind: "agent",
				status: "ended",
				usage,
				steps: [{ usage }],
				...extras,
			});
			const result =
				before === null
					? { turns: [turn(1), turn(2, { status: "running" })], has_more: true }
					: { turns: [turn(0), turn(1)], has_more: false };
			return result as T;
		},
	};
	const report = await kimiKapUsage(client, root, "main");
	expect(slots).toEqual([null, "1"]);
	expect(report).toContain("2 of 2 settled turns");
	expect(report).toContain("Uncached input: 40");
	expect(report).toContain("Cache reads: 10");
	expect(report).toContain("Output: 8");
	await expect(kimiKapUsage(client, root, "../agent-1")).rejects.toThrow(
		"Invalid Kimi agent ID",
	);
});
