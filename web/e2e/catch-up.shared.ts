import { expect, test } from "./fixtures.ts";

export function catchUpTest(phone: boolean) {
	test("marking a result read removes it on another device", async ({
		browser,
		page,
	}) => {
		if (phone) await page.setViewportSize({ width: 320, height: 680 });
		await page.goto("/#/catch-up");
		const results = page.getByRole("heading", { name: "Unread results" });
		await expect(results).toBeVisible();
		const first = page
			.locator(".catch-up li")
			.filter({ has: page.getByRole("button", { name: "Mark read" }) })
			.first();
		const id = await first.getAttribute("data-conversation");
		if (!id) throw new Error("Missing conversation ID");
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth,
			),
		).toBe(true);
		const other = await browser.newContext();
		try {
			const second = await other.newPage();
			await second.goto(page.url());
			const same = second.locator(
				`li[data-conversation=${JSON.stringify(id)}]`,
			);
			await expect(same.first()).toBeVisible();
			await first.getByRole("button", { name: "Mark read" }).click();
			await expect(same).toHaveCount(0, { timeout: 12000 });
		} finally {
			await other.close();
		}
	});
}
