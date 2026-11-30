/**
 * The Usage tab on the phone (usage/UsagePhone.tsx), on iOS and Android:
 * period and metric as segmented controls, machine and harness pickers as
 * list rows that open sheets, the chart card, totals, the breakdown and a
 * model's sheet. Readable from 320 to 430 px wide (web/mock/usage.ts).
 */
import type { Page } from "@playwright/test";
import type { UsageReport } from "../src/api/types.ts";
import { agentId, expect, test } from "./fixtures.ts";
import { contrastFailures } from "./ui-audit.ts";

const top = (page: Page) =>
	page.locator("ion-nav > .ion-page:not(.ion-page-hidden)").last();

async function openUsage(page: Page) {
	await page.goto("/");
	await page.getByTestId("tab-usage").click();
	await expect(page).toHaveURL(/#\/usage$/);
	await expect(top(page).getByTestId("usage-total")).toHaveText(/^\$[\d,.]+$/);
}

test("More shows the current session's model usage at 375px", async ({
	page,
	request,
}) => {
	await page.setViewportSize({ width: 375, height: 812 });
	const id = await agentId(request, "name=codex@apparish");
	await page.route(/\/api\/v1\/agents\/[^/]+\/usage$/, async (route) => {
		const source = await route.fetch();
		await route.fulfill({
			response: source,
			json: {
				...(await source.json()),
				cost: 3070.94,
				costSources: ["estimated"],
				period: {
					firstHour: Date.UTC(2026, 10, 9, 18),
					lastHour: Date.UTC(2026, 10, 30, 18),
				},
				byModel: [
					{
						model: "claude-opus-5-5",
						cost: 2637.73,
						records: 18973,
						totalTokens: 1234567890,
					},
					{
						model: "claude-haiku-5-5",
						cost: 0.09,
						records: 10,
						totalTokens: 455850,
					},
				],
			},
		});
	});
	await page.goto(`/#/a/${encodeURIComponent(id)}`);
	const more = top(page).getByRole("button", { name: "More", exact: true });
	await more.click();
	await page
		.getByRole("menuitem", { name: "Session usage", exact: true })
		.click();
	await expect(
		page.getByRole("dialog", { name: "Session usage by model" }),
	).toBeVisible();
	const sheet = page.getByTestId("session-usage-sheet");
	await expect(sheet).toBeVisible();
	await expect(sheet).toContainText("$3,070.94");
	await expect(sheet.getByRole("row", { name: /claude-opus/ })).toContainText(
		"$2,637.73",
	);
	await expect(
		sheet.getByRole("cell", { name: "1,234,567,890" }),
	).toBeVisible();
	await expect(sheet.getByRole("row", { name: /claude-haiku/ })).toContainText(
		"$0.09",
	);
	await expect(sheet).toContainText(/Nov.*9.*30/);
	const layout = await sheet.locator("table").evaluate((el) => ({
		right: el.getBoundingClientRect().right,
		left: el.getBoundingClientRect().left,
		body: document.documentElement.scrollWidth,
	}));
	expect(layout.left).toBeGreaterThanOrEqual(0);
	expect(layout.right).toBeLessThanOrEqual(375);
	expect(layout.body).toBe(375);
	await sheet.getByRole("button", { name: "Close" }).click();
	await expect(sheet).toHaveCount(0);
	await more.click();
	await page
		.getByRole("menuitem", { name: "Session usage", exact: true })
		.click();
	await expect(sheet).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(sheet).toHaveCount(0);
});

test.describe("usage tab", () => {
	test("period, metric, pickers, model sheet", async ({ page }) => {
		await openUsage(page);
		const p = top(page);
		await expect(p.getByLabel("By harness").locator("li")).toHaveCount(3);
		// No refresh control: the report is live.
		await expect(p.getByRole("button", { name: /refresh/i })).toHaveCount(0);

		await p
			.getByRole("radiogroup", { name: "Period" })
			.getByRole("radio", { name: "24h" })
			.click();
		await expect(p.getByRole("radio", { name: "24h" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await expect(p.getByRole("img", { name: "Hourly cost" })).toBeVisible();
		await p.getByRole("radio", { name: "Tokens" }).click();
		await expect(p.getByTestId("usage-total")).toHaveText(/^[\d.]+[KMBT]$/);
		expect(await contrastFailures(page, ".p-usage *")).toEqual([]);

		// The harness picker: a sheet of choices; the row shows the pick.
		await p.getByTestId("usage-harness").click();
		const sheet = page.getByTestId("actions");
		await sheet.getByRole("button", { name: "Codex" }).click();
		await expect(p.getByTestId("usage-harness")).toContainText("Codex");
		await expect(p.getByLabel("By harness").locator("li")).toHaveCount(1);
		await p.getByTestId("usage-harness").click();
		await sheet.getByRole("button", { name: "All harnesses" }).click();
		await expect(p.getByTestId("usage-harness")).toContainText("All");

		// A model's sheet.
		await p.getByRole("radio", { name: "Cost" }).click();
		// A local model's row says why it costs nothing.
		await expect(
			p
				.getByLabel("Breakdown", { exact: true })
				.locator('[data-model="qwen3.8:27b[local]"]'),
		).toContainText("Local · $0");
		await p
			.getByLabel("Breakdown", { exact: true })
			.locator('[data-model="claude-opus-5-5"]')
			.click();
		// The sheet (an IonModal): named for the model; its host holds the content.
		await expect(
			page.getByRole("dialog", { name: "claude-opus-5-5" }),
		).toBeVisible();
		const model = page.getByTestId("usage-sheet");
		await expect(model).toContainText("Per million tokens");
		await model.getByRole("button", { name: "Close" }).last().click();
		await expect(model).toHaveCount(0);

		await page.getByTestId("tab-agents").click();
		await expect(page).not.toHaveURL(/#\/usage/);
	});

	test("AA contrast in dark", async ({ page }) => {
		await page.emulateMedia({ colorScheme: "dark" });
		await openUsage(page);
		expect(await contrastFailures(page, ".p-usage *")).toEqual([]);
	});

	test("long names wrap above the bars on a narrow phone", async ({ page }) => {
		await page.setViewportSize({ width: 320, height: 700 });
		const model =
			"research/long-context-model-with-a-very-long-version-identifier";
		await page.route("**/api/v1/usage?*", async (route) => {
			const response = await route.fetch();
			const report: UsageReport = await response.json();
			report.limits = [
				{
					machine: "studio",
					harness: "codex",
					account: "codex",
					window: "weekly",
					label: "Weekly usage for the extended context window",
					usedPercent: 62,
					reached: false,
					resetsAt: null,
					at: Date.now(),
					plan: "pro",
				},
			];
			report.limits.push({
				...report.limits[0]!,
				window: "daily",
				label: "Daily",
				reached: true,
				usedPercent: 100,
			});
			report.rows[0]!.model = model;
			await route.fulfill({ response, json: report });
		});
		await openUsage(page);
		const p = top(page);
		for (const [row, name, bar] of [
			[
				p.getByTestId("limit-row").filter({ hasText: "extended context" }),
				".limits-name",
				".limits-bar",
			],
			[p.locator(`[data-model="${model}"]`), ".p-usage-model", ".usage-bar"],
		] as const) {
			const label = row.locator(name);
			await expect(label).toBeVisible();
			const lines = await label.evaluate((el) => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return [...range.getClientRects()].map((r) => ({
					bottom: r.bottom,
					right: r.right,
				}));
			});
			expect(new Set(lines.map((r) => r.bottom)).size).toBeGreaterThan(1);
			const track = (await row.locator(bar).boundingBox())!;
			expect(Math.max(...lines.map((r) => r.bottom))).toBeLessThanOrEqual(
				track.y,
			);
			expect(Math.max(...lines.map((r) => r.right))).toBeLessThanOrEqual(320);
		}
		const meters = await p.getByRole("meter").evaluateAll((bars) =>
			bars.map((bar) => ({
				track: bar.getBoundingClientRect().width,
				fill: bar.firstElementChild!.getBoundingClientRect().width,
				percent: Number(bar.getAttribute("aria-valuenow")),
			})),
		);
		expect(meters).toHaveLength(2);
		expect(meters[0]!.track).toBe(meters[1]!.track);
		for (const { track, fill, percent } of meters) {
			expect(Math.abs(fill - (track * percent) / 100)).toBeLessThan(1);
		}
		await p.getByRole("button", { name: new RegExp(model) }).click();
		const heading = page
			.getByTestId("usage-sheet")
			.getByRole("heading", { name: model });
		await expect(heading).toBeVisible();
		expect(
			await heading.evaluate((el) => el.scrollWidth <= el.clientWidth),
		).toBe(true);
	});

	for (const width of [320, 375, 430])
		test(`fits ${width} px: no sideways scroll, the chart fills its card`, async ({
			page,
		}) => {
			await page.setViewportSize({ width, height: 800 });
			await openUsage(page);
			const usage = top(page);
			const r = await usage.evaluate((el) => {
				const card = el
					.querySelector(".p-usage-chart")!
					.getBoundingClientRect();
				const chart = el
					.querySelector(".p-usage-chart .usage-chart")!
					.getBoundingClientRect();
				const overflow = [...el.querySelectorAll(".p-usage *")]
					.filter((e) => {
						const b = e.getBoundingClientRect();
						return b.width > 0 && (b.right > innerWidth + 0.5 || b.left < -0.5);
					})
					.map((e) => e.className || e.tagName)
					.slice(0, 5);
				const labels = [
					...el.querySelectorAll(".usage-chart-x span, .usage-chart-y span"),
				].map((s) => Number.parseFloat(getComputedStyle(s).fontSize));
				const segs = [...el.querySelectorAll('[role="radio"]')].map(
					(b) => b.getBoundingClientRect().height,
				);
				const tracks = [
					...el.querySelectorAll(".limits-bar, .usage-breakdown .usage-bar"),
				].map((bar) => bar.getBoundingClientRect());
				return {
					trackLefts: tracks.map((bar) => bar.left),
					trackRights: tracks.map((bar) => bar.right),
					card: card.width,
					chart: chart.width,
					overflow,
					minLabel: Math.min(...labels),
					minSeg: Math.min(...segs),
					scroll: document.scrollingElement!.scrollWidth - innerWidth,
				};
			});
			expect(r.overflow).toEqual([]);
			expect(r.scroll).toBeLessThanOrEqual(0);
			expect(r.chart).toBeGreaterThan(r.card * 0.85);
			expect(r.minLabel).toBeGreaterThanOrEqual(11);
			expect(r.minSeg).toBeGreaterThanOrEqual(44);
			expect(r.trackLefts.length).toBeGreaterThan(1);
			for (const edges of [r.trackLefts, r.trackRights]) {
				expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(1);
			}
			await usage.getByRole("radio", { name: /By day|By hour/ }).click();
			const timeTracks = await usage
				.locator(".limits-bar, .usage-breakdown .usage-bar")
				.evaluateAll((bars) =>
					bars.map((bar) => {
						const { left, right } = bar.getBoundingClientRect();
						return { left, right };
					}),
				);
			expect(timeTracks.length).toBeGreaterThan(1);
			for (const track of timeTracks) {
				expect(Math.abs(track.left - r.trackLefts[0]!)).toBeLessThanOrEqual(1);
				expect(Math.abs(track.right - r.trackRights[0]!)).toBeLessThanOrEqual(
					1,
				);
			}
		});
});
