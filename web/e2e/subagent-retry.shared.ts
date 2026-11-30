import { agentId, expect, test } from "./fixtures.ts";

export function subagentRetryTest() {
	test("Retry restores a subagent after its detail and transcript reads fail", async ({
		page,
		request,
		errors,
	}) => {
		const parent = await agentId(request, "name=apparish-auth");
		const child = encodeURIComponent(`${parent}/sub:a1explore`);
		const detail = `**/api/v1/subagents/${child}`;
		const transcript = `**/api/v1/agents/${child}/transcript*`;
		await page.route(detail, (route) =>
			route.fulfill({
				status: 502,
				json: {
					error: { code: "failed", message: "Child details unavailable" },
				},
			}),
		);
		await page.route(transcript, (route) =>
			route.fulfill({
				status: 503,
				json: {
					error: { code: "unreachable", message: "Session machine offline" },
				},
			}),
		);
		await page.goto(`/#/s/${child}`);
		const view = page.locator("[data-subagent-page]");
		const alert = view
			.getByRole("alert")
			.filter({ hasText: "Child details unavailable" });
		await expect(alert).toBeVisible();
		await page.unroute(detail);
		await alert.getByRole("button", { name: "Retry" }).click();
		const offline = view
			.getByRole("status")
			.filter({ hasText: "is unreachable" });
		await expect(offline).toBeVisible();
		await page.unroute(transcript);
		await offline.getByRole("button", { name: "Retry" }).click();
		await expect(view.locator("[data-msg-id]").first()).toBeVisible();
		await expect(offline).toHaveCount(0);
		await page.goto("about:blank");
		const injected =
			/Failed to load resource: the server responded with a status of (502|503)\b/;
		for (let i = errors.length - 1; i >= 0; i--) {
			if (injected.test(errors[i]!)) errors.splice(i, 1);
		}
	});
}
