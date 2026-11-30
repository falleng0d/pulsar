import { devices } from "@playwright/test";
import { expect, test } from "../fixtures.ts";

for (const mobile of [false, true]) {
	test.describe(mobile ? "phone archive" : "desktop archive", () => {
		if (mobile) {
			const { defaultBrowserType: _, ...phone } = devices["Pixel 7"];
			test.use({
				...phone,
				viewport: { width: 360, height: 780 },
			});
		}
		test("Find and Files open on a saved conversation @real", async ({
			page,
			request,
		}) => {
			const port = Number(process.env.PULSAR_REAL_PORT ?? 47392);
			const fixture = `http://127.0.0.1:${process.env.PULSAR_REAL_CONTROL_PORT ?? port + 1}/archive-fixture`;
			const created = await request.post(fixture);
			expect(created.ok()).toBe(true);
			const { id, marker } = await created.json();
			const route = `/#/a/${encodeURIComponent(id)}`;
			await page.goto(route);
			await expect(page.getByText(marker, { exact: true })).toBeVisible();
			await page.goto("about:blank");
			expect((await request.delete(fixture)).ok()).toBe(true);
			await expect
				.poll(
					async () =>
						(
							await (
								await request.get(`/api/v1/agents/${encodeURIComponent(id)}`, {
									headers: { "X-Pulsar": "1" },
								})
							).json()
						).archived,
				)
				.toBe(true);
			await page.goto(route);
			const find = page.getByRole("button", {
				name: "Find in messages",
				exact: true,
			});
			const files = page.getByRole("button", { name: "Files", exact: true });
			await expect(files).toBeVisible();
			await find.click();
			const bar = page.getByRole("search", { name: "Find in messages" });
			await bar.getByRole("searchbox").fill("conversation after");
			await expect(bar).toContainText("1 of 1");
			await expect(page.locator("[data-find-current]")).toContainText(marker);
			await files.click();
			await expect(page).toHaveURL(/#\/file\//);
		});
	});
}
