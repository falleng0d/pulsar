import { agentId, expect, test } from "./fixtures.ts";

export function broadcastResultsTest(phone = false) {
	test("a saved broadcast pages recipients and follows up only with the selected subset after reload", async ({
		page,
		request,
	}) => {
		if (phone) await page.setViewportSize({ width: 320, height: 680 });
		const target = await agentId(request, "name=apparish-auth");
		const second = await agentId(request, "name=codex@apparish");
		let sent = 0;
		const cursors: (string | null)[] = [];
		page.on("request", (req) => {
			if (req.method() === "POST" && req.url().endsWith("/send")) sent++;
		});
		await page.route("**/messages/report-one/receipts*", (route) => {
			const cursor = new URL(route.request().url()).searchParams.get("cursor");
			cursors.push(cursor);
			const row = cursor
				? {
						agentId: second,
						agentName: "Billing",
						machine: "laptop",
						state: "held",
					}
				: {
						agentId: target,
						agentName: "Auth",
						machine: "studio",
						state: "read",
					};
			return route.fulfill({
				json: {
					message: { id: "report-one", body: "Review the migration" },
					total: 2,
					totals: { read: 1, held: 1 },
					items: [row],
					replies: [],
					nextCursor: cursor ? null : "page-two",
				},
			});
		});
		await page.goto("/#/broadcast-results/report-one");
		await expect(
			page.getByText("Review the migration", { exact: true }),
		).toBeVisible();
		await expect(page.getByRole("checkbox", { name: /Billing/ })).toHaveCount(
			0,
		);
		await page.getByRole("button", { name: "Load more recipients" }).click();
		const billing = page.getByRole("checkbox", { name: /Billing/ });
		await billing.check();
		expect(cursors).toContain("page-two");
		await expect(
			page.getByRole("button", { name: "Load more recipients" }),
		).toHaveCount(0);
		await page.reload();
		await expect(
			page.getByRole("button", { name: "Write follow-up to 1" }),
		).toBeVisible();
		await page.getByRole("button", { name: "Load more recipients" }).click();
		await expect(billing).toBeChecked();
		await expect(
			page.getByRole("checkbox", { name: /Auth/ }),
		).not.toBeChecked();
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth <= window.innerWidth,
			),
		).toBe(true);
		await page.getByRole("button", { name: "Write follow-up to 1" }).click();
		await expect(
			phone
				? page.getByTestId("ids-page")
				: page.getByRole("heading", { name: "Message 1 selected agent" }),
		).toBeVisible();
		const ids = new URLSearchParams(new URL(page.url()).hash.split("?")[1]).get(
			"ids",
		);
		expect(ids).toBe(second);
		expect(sent).toBe(0);
	});

	test("the actual Broadcast results link opens the sent broadcast on this device", async ({
		page,
	}) => {
		await page.goto("/#/broadcast?s=name%3Dapparish-auth");
		const field = page.getByLabel("Broadcast message");
		const message = "Check the receipt report link";
		await field.fill(message);
		await page.getByRole("button", { name: /^Send to 1/ }).click();
		const link = page.getByRole("link", {
			name: "View recipients and follow up",
		});
		await expect(link).toHaveAttribute("href", /#\/broadcast-results\/.+/);
		await link.click();
		await expect(page.getByText(message, { exact: true })).toBeVisible();
		await expect(
			page.getByRole("heading", { name: /Recipients.*1/ }),
		).toBeVisible();
		await expect(
			page.getByRole("checkbox", { name: /apparish-auth/i }),
		).toBeVisible();
		await page.reload();
		await expect(page.getByText(message, { exact: true })).toBeVisible();
		if (phone) {
			await page
				.getByRole("button", { name: "Back", exact: true })
				.last()
				.click();
			await expect(
				page.getByRole("button", { name: "Broadcast…", exact: true }),
			).toBeVisible();
		} else {
			await page.goBack();
			await expect(link).toBeVisible();
		}
	});
}
