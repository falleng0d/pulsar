import {
	addAuthenticator,
	agentId,
	expect,
	localhostBase,
	resetPasskeys,
	test,
} from "./fixtures.ts";

export function subagentStopTest(phone: boolean) {
	test("child Stop confirms the exact target, waits for proof and reports its receipt", async ({
		page,
		request,
		context,
		errors,
	}) => {
		const parent = await agentId(request, "name=apparish-auth");
		const id = `${parent}/sub:a1explore`;
		await resetPasskeys(request);
		await page.route("**/api/v1/subagents/*", async (route) => {
			const response = await route.fetch();
			await route.fulfill({
				response,
				json: { ...(await response.json()), canStop: true },
			});
		});
		const received: string[] = [];
		const held = Promise.withResolvers<void>();
		await page.route("**/api/v1/agents/*/stop", async (route) => {
			expect(route.request().headers().authorization).toMatch(/^Bearer /);
			received.push(
				decodeURIComponent(
					new URL(route.request().url()).pathname.split("/").at(-2)!,
				),
			);
			if (received.length === 1) {
				await held.promise;
				await route.fulfill({
					json: {
						agentId: id,
						result: "pending",
						via: "extension",
						detail: "Awaiting child cancellation.",
					},
				});
			} else
				await route.fulfill({
					status: 503,
					json: { error: "unavailable", message: "Provider is offline" },
				});
		});
		const hash = `#/s/${encodeURIComponent(id)}`;
		await page.goto(`${localhostBase()}/${hash}`);
		await addAuthenticator(page, context);
		const stop = page.getByRole("button", {
			name: "Stop Find other refresh callers",
			exact: true,
		});
		const confirm = page.getByRole("button", {
			name: phone ? "Stop Turn" : "Stop this turn",
			exact: true,
		});
		await stop.click();
		await expect(confirm).toBeVisible();
		await page
			.getByRole("button", { name: "Cancel", exact: true })
			.last()
			.click();
		await expect(confirm).toBeHidden();
		await stop.click();
		await page.evaluate((parent) => {
			location.hash = `#/a/${encodeURIComponent(parent)}`;
		}, parent);
		await expect(confirm).toBeHidden();
		await page.evaluate((hash) => {
			location.hash = hash;
		}, hash);
		await stop.click();
		await confirm.click();
		const proof = page.getByRole("dialog", { name: "Prove Human" });
		await expect(proof).toBeVisible();
		await proof
			.getByRole("button", { name: /close|cancel/i })
			.first()
			.click();
		await expect(proof).toBeHidden();
		await expect(stop).toBeEnabled();
		expect(received).toEqual([]);
		await stop.click();
		await confirm.click();
		await proof.getByRole("button", { name: /^Prove with/ }).click();
		await expect(proof).toBeHidden();
		try {
			await expect.poll(() => received).toEqual([id]);
			await expect(page.locator(".sub-stop:visible")).toBeDisabled();
		} finally {
			held.resolve();
		}
		await expect(
			page.getByText(
				"Find other refresh callers: Awaiting child cancellation.",
				{ exact: true },
			),
		).toBeVisible();
		await stop.click();
		await confirm.click();
		await expect(
			page.getByText(/Couldn.t stop Find other refresh callers/).last(),
		).toContainText("Couldn't stop Find other refresh callers");
		expect(received).toEqual([id, id]);
		expect(errors).toEqual([expect.stringContaining("503")]);
		errors.splice(0, 1);
		await page.route("**/api/v1/hello", async (route) => {
			const res = await route.fetch();
			const hello = await res.json();
			await route.fulfill({
				response: res,
				json: {
					...hello,
					features: hello.features.filter((f: string) => f !== "stop"),
				},
			});
		});
		await page.reload();
		await expect(page.locator("[data-subagent-page]").last()).toContainText(
			"List every caller of refresh().",
		);
		await expect(stop).toHaveCount(0);
	});
}
