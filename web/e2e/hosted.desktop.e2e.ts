import { expect, localhostBase, test, withPasskey } from "./fixtures.ts";
import { hostedFixture, inspectHosted, openHosted } from "./hosted.shared.ts";

test("older tasks use the original source and appear in search", async ({
	page,
}) => {
	await hostedFixture(page);
	await page.route("**/api/v1/hosted/cursor/older?*", async (route) => {
		const query = new URL(route.request().url()).searchParams;
		expect(query.get("machine")).toBe("remote");
		expect(query.get("cursor")).toBe("opaque+/=");
		await route.fulfill({
			json: {
				state: "ready",
				tasks: [
					{
						id: "bc-123",
						title: "Duplicate",
						status: "ACTIVE",
						url: null,
						context: null,
						updatedAt: 1,
					},
					{
						id: "bc-older",
						title: "Earlier experiment",
						status: "ARCHIVED",
						url: null,
						context: null,
						updatedAt: 1,
					},
				],
			},
		});
	});
	await page.goto(`${localhostBase()}/`);
	await openHosted(page);
	const cursor = page.getByRole("region", { name: "Cursor Cloud" });
	await cursor
		.getByRole("button", { name: "Load older tasks from Remote" })
		.click();
	await expect(cursor.getByText("Earlier experiment")).toBeVisible();
	await expect(cursor.getByText("Duplicate")).toHaveCount(0);
	await expect(
		cursor.getByRole("button", { name: "Load older tasks from Remote" }),
	).toHaveCount(0);
	await page
		.getByRole("searchbox", { name: "Search hosted tasks" })
		.fill("bc-older");
	await expect(cursor.getByText("Earlier experiment")).toBeVisible();
	await expect(cursor.getByText("Cursor background task")).toBeHidden();
});

test("hosted tasks show every observer and remote writes prove their exact target", async ({
	page,
	request,
	context,
}) => {
	const fixture = await hostedFixture(page);
	await page.goto(`${localhostBase()}/`);
	await withPasskey(page, request, context);
	await openHosted(page);
	await inspectHosted(page);
	await page.getByRole("searchbox", { name: "Search hosted tasks" }).fill("");
	const cursor = page.getByRole("region", { name: "Cursor Cloud" });
	await cursor.getByText("Cursor background task").click();
	await expect(cursor.getByText("Follow up", { exact: true })).toBeHidden();
	await cursor.getByRole("button", { name: "Load provider details" }).click();
	await expect(
		cursor.getByText(
			"Follow-up is available after an active task’s current run finishes.",
		),
	).toBeVisible();
	fixture.cursorStatus("FINISHED");
	await cursor.getByRole("button", { name: "Load provider details" }).click();
	await expect(cursor.getByText("Follow up", { exact: true })).toBeVisible();
	await page.getByLabel("Filter by provider").selectOption("copilot");
	const intents: unknown[] = [];
	await page.route("**/api/v1/hosted", async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		const payload = route.request().postDataJSON();
		intents.push(payload.params);
		const first = payload.params.action === "create";
		expect(payload).toMatchObject({
			machine: "remote",
			params: first
				? {
						provider: "copilot",
						action: "create",
						repo: "example/repo",
						prompt: "Synthetic task",
					}
				: { action: "receipt", nonce: expect.any(String) },
			assertion: expect.any(Object),
		});
		const verified = await route.fetch({
			url: `${localhostBase()}/api/v1/__mock/acting`,
			postData: JSON.stringify({ ...payload, op: "hosted.write" }),
		});
		expect(verified.ok()).toBe(true);
		await route.fulfill({
			json:
				intents.length === 1
					? { state: "unknown" }
					: intents.length === 2
						? { state: "not-found" }
						: { state: "accepted", id: "task-2" },
		});
	});
	const copilot = page.getByRole("region", { name: "GitHub Copilot" });
	await copilot.getByText("New hosted task", { exact: true }).click();
	await copilot.getByLabel("Run from machine").selectOption("remote");
	await copilot.getByLabel("GitHub repository").fill("example/repo");
	await copilot.getByLabel("Prompt", { exact: true }).fill("Synthetic task");
	await copilot.getByRole("button", { name: "Start task" }).click();
	await expect(
		copilot.getByText("The provider may have accepted", { exact: false }),
	).toBeVisible();
	await copilot.getByRole("button", { name: "Check receipt" }).click();
	await expect(
		copilot.getByText("No receipt exists", { exact: false }),
	).toBeVisible();
	await copilot
		.getByRole("button", { name: "Submit again on same machine" })
		.click();
	await expect(copilot.getByText("Task accepted · task-2.")).toBeVisible();
	expect(intents).toEqual([
		expect.objectContaining({ action: "create", nonce: expect.any(String) }),
		{ action: "receipt", nonce: (intents[0] as { nonce: string }).nonce },
		intents[0],
	]);
});

test("a hosted request with a lost response can be checked after reload", async ({
	page,
	request,
	context,
	errors,
}) => {
	await hostedFixture(page);
	await page.goto(`${localhostBase()}/`);
	await withPasskey(page, request, context);
	await openHosted(page);
	const intents: { action: string; nonce: string }[] = [];
	await page.route("**/api/v1/hosted", async (route) => {
		if (route.request().method() !== "POST") return route.fallback();
		const payload = route.request().postDataJSON();
		intents.push(payload.params);
		expect(payload).toMatchObject({
			machine: "remote",
			assertion: expect.any(Object),
		});
		const verified = await route.fetch({
			url: `${localhostBase()}/api/v1/__mock/acting`,
			postData: JSON.stringify({ ...payload, op: "hosted.write" }),
		});
		expect(verified.ok()).toBe(true);
		if (payload.params.action === "create") return route.abort();
		await route.fulfill({ json: { state: "accepted", id: "task-recovered" } });
	});
	await page.getByLabel("Filter by provider").selectOption("copilot");
	const copilot = page.getByRole("region", { name: "GitHub Copilot" });
	await copilot.getByText("New hosted task", { exact: true }).click();
	await copilot.getByLabel("Run from machine").selectOption("remote");
	await copilot.getByLabel("GitHub repository").fill("example/repo");
	await copilot
		.getByLabel("Prompt", { exact: true })
		.fill("Private task prompt");
	await copilot.getByRole("button", { name: "Start task" }).click();
	await expect(copilot.getByText(/^offline \(0\)$/i)).toBeVisible();
	await page.reload();
	await page.getByText("Recent requests", { exact: true }).click();
	await expect(page.getByText("Outcome unknown")).toBeVisible();
	await page.getByRole("button", { name: "Check request receipt" }).click();
	await expect(page.getByText("Task accepted · task-recovered")).toBeVisible();
	expect(intents.map(({ action, nonce }) => [action, nonce])).toEqual([
		["create", expect.any(String)],
		["receipt", intents[0]!.nonce],
	]);
	expect(
		await page.evaluate(() => localStorage.getItem("pulsar:hosted-requests")),
	).not.toContain("Private task prompt");
	const aborted = errors.indexOf("Failed to load resource: net::ERR_FAILED");
	if (aborted >= 0) errors.splice(aborted, 1);
});
