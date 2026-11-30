import type { SubagentRow } from "../../src/http/wire.ts";
import { agentId, expect, ready, test } from "./fixtures.ts";

export function subagentAttentionTest(phone: boolean) {
	test("a child waiting on the user shows Needs you in the list and header", async ({
		page,
		request,
	}) => {
		const parent = await agentId(request, "name=apparish-auth");
		const child = `${parent}/sub:a1explore`;
		const row = (s: SubagentRow) =>
			s.id === child ? { ...s, needsYou: true } : s;
		await page.route("**/api/v1/agents/*/subagents", async (route) => {
			const response = await route.fetch();
			const list = await response.json();
			await route.fulfill({
				response,
				json: { ...list, items: list.items.map(row) },
			});
		});
		await page.route("**/api/v1/subagents/*", async (route) => {
			const response = await route.fetch();
			await route.fulfill({ response, json: row(await response.json()) });
		});
		await ready(page);
		await page.goto(`/#/a/${encodeURIComponent(parent)}`);
		if (!phone) {
			const project = page.locator('[data-node="m:studio/p:apparish"]');
			if ((await project.getAttribute("aria-expanded")) !== "true")
				await project.locator(".chev").click();
		}
		const toggle = phone
			? page.locator(`[data-subs-section="${parent}"] .p-sa-toggle`).last()
			: page.locator(`[data-subs="${parent}"]`);
		await toggle.click();
		const item = page.locator(`[data-subagent="${child}"]`).last();
		await expect(item).toContainText("Needs you");
		await item.click();
		const header = phone
			? page.locator(".p-sub-header").last()
			: page.locator(".sub-title");
		await expect(header).toContainText("Needs you");
	});
}
