import type { APIRequestContext } from "@playwright/test";
import { agentId, expect, test } from "./fixtures.ts";

async function openCodeChild(request: APIRequestContext) {
	const list = await request.get(
		"/api/v1/agents?selector=harness=opencode%20machine=studio&limit=50",
		{ headers: { "X-Pulsar": "1" } },
	);
	const { items } = (await list.json()) as {
		items: { id: string; subagents?: { total: number } }[];
	};
	const parent = items.find((agent) => agent.subagents?.total)!.id;
	return `${parent}/sub:ses_mockkid`;
}

export function childChangesTest(phone: boolean) {
	test("child changes use its recorded edits and return a review to its own chat", async ({
		page,
		request,
	}) => {
		const child = await openCodeChild(request);
		const address = encodeURIComponent(child),
			file = "src/auth/refresh.ts";
		const chat = `/#/s/${address}`;
		await page.addInitScript(() => {
			localStorage.setItem("pulsar.changes.open", "0");
			localStorage.setItem("pulsar.changes.mode", "base");
		});
		const requests: string[] = [];
		page.on("request", (req) => {
			if (
				req.url().includes("/changes?") ||
				req.url().includes("/changes/file?")
			)
				requests.push(req.url());
		});
		await page.goto(chat);
		const open = page.getByRole("button", { name: /^Changes/ }).last();
		await expect(open).toBeVisible();
		await open.click();
		const panel = phone
			? page.locator(".cv-phone:visible")
			: page.getByRole("complementary", { name: "Changes" });
		await expect(
			panel.getByRole("radiogroup", { name: "Compare" }),
		).toHaveCount(0);
		await expect(panel.getByRole("button", { name: /refresh.ts/ })).toHaveCount(
			1,
		);
		if (phone) await panel.getByRole("button", { name: /refresh.ts/ }).click();
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return childResult;",
		);
		await expect(
			page.getByRole("button", { name: /^Commit|^Push|^Create pull request/ }),
		).toHaveCount(0);
		await page.getByRole("button", { name: "Review new line 1" }).click();
		await page.getByRole("button", { name: "Add to chat" }).click();
		const draft = page.locator(
			`[data-subagent-page="${child}"] .composer-input:visible`,
		);
		await expect(draft).toHaveValue(
			/src\/auth\/refresh\.ts \(Recorded edit 1, after, excerpt line 1\)/,
		);
		await expect(draft).toHaveValue(/return childResult;/);
		// A direct link uses the same child and ignores the parent's saved comparison mode.
		await page.goto(`/#/changes/${address}?f=${encodeURIComponent(file)}`);
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return childResult;",
		);
		expect(
			requests.some((url) => url.includes(`/agents/${address}/changes/file?`)),
		).toBe(true);
		expect(
			requests
				.filter((url) => url.includes(`/agents/${address}/changes`))
				.every((url) => new URL(url).searchParams.get("mode") === "worktree"),
		).toBe(true);
		await page.goto(`/#/file/${address}?path=${encodeURIComponent(file)}`);
		await page.getByRole("button", { name: "Open in Changes" }).click();
		await expect(page).toHaveURL(/#\/changes\//);
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return childResult;",
		);
		const clean = `${await agentId(request, "name=apparish-auth")}/sub:a1explore`;
		const cleanSummary = page.waitForResponse((r) =>
			r
				.url()
				.includes(`/agents/${encodeURIComponent(clean)}/changes?mode=worktree`),
		);
		await page.goto(`/#/s/${encodeURIComponent(clean)}`);
		await cleanSummary;
		await expect(page.locator(`[data-subagent-page="${clean}"]`)).toBeVisible();
		await expect(page.getByRole("button", { name: /^Changes/ })).toHaveCount(0);
		await expect(page.locator(".cv-panel")).toHaveCount(0);
	});
	test("earlier child edits keep the selected history window across file opens, reloads and reviews", async ({
		page,
		request,
		errors,
	}) => {
		const child = await openCodeChild(request),
			address = encodeURIComponent(child);
		const path = "src/auth/refresh.ts",
			older = "first+page",
			oldest = "second/page";
		await page.addInitScript(() =>
			localStorage.setItem("pulsar.changes.open", "0"),
		);
		const fileRequests: string[] = [];
		await page.route(
			(url) =>
				decodeURIComponent(url.pathname).startsWith(
					`/api/v1/agents/${child}/changes`,
				),
			async (route) => {
				const url = new URL(route.request().url());
				const cursor = url.searchParams.get("cursor");
				if (cursor === "expired")
					return route.fulfill({
						status: 400,
						json: { error: { code: "bad_cursor", message: "expired" } },
					});
				const response = await route.fetch();
				const data = await response.json();
				if (url.pathname.endsWith("/file")) {
					fileRequests.push(cursor ?? "latest");
					return route.fulfill({
						response,
						json: {
							...data,
							cursor: cursor ?? undefined,
							patch: data.patch.replace(
								"return childResult;",
								`return ${cursor === older ? "firstWindow" : "secondWindow"};`,
							),
						},
					});
				}
				const json = cursor
					? {
							...data,
							cursor,
							nextCursor: cursor === older ? oldest : undefined,
						}
					: {
							...data,
							files: [],
							total: 0,
							hasChanges: false,
							changesHistoryIncomplete: true,
							nextCursor: older,
						};
				await route.fulfill({ response, json });
			},
		);
		await page.goto(`/#/s/${address}`);
		await page.getByRole("button", { name: /^Changes/ }).click();
		await expect(
			page
				.getByText("No recorded edits in this part of the history.", {
					exact: true,
				})
				.last(),
		).toBeVisible();
		const earlier = page
			.getByRole("button", { name: "Earlier edits", exact: true })
			.filter({ visible: true })
			.last();
		await earlier.click();
		const choose = page
			.locator(".cv-file:visible")
			.filter({ hasText: "refresh.ts" })
			.last();
		await choose.click();
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return firstWindow;",
		);
		await expect(page).toHaveURL(/cursor=first%2Bpage/);
		await page.reload();
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return firstWindow;",
		);
		await page.getByRole("button", { name: "Review new line 1" }).click();
		await page.getByRole("button", { name: "Add to chat" }).click();
		await expect(
			page.locator(`[data-subagent-page="${child}"] .composer-input:visible`),
		).toHaveValue(/return firstWindow;/);
		await page.goto(
			`/#/changes/${address}?cursor=${encodeURIComponent(older)}`,
		);
		await earlier.click();
		await choose.click();
		await expect(page.locator(".cv-diff:visible")).toContainText(
			"return secondWindow;",
		);
		expect(fileRequests).toContain(older);
		expect(fileRequests).toContain(oldest);
		expect(fileRequests).not.toContain("latest");
		await page.goto(
			`/#/changes/${address}?f=${encodeURIComponent(path)}&cursor=expired`,
		);
		await expect(
			page.getByText(/This edit history link has expired/).last(),
		).toBeVisible();
		await expect(page.locator(".cv-diff:visible")).toHaveCount(0);
		await page
			.getByRole("button", { name: "Latest edits", exact: true })
			.last()
			.click();
		await expect(earlier).toBeVisible();
		await expect(page).not.toHaveURL(/cursor=/);
		for (let i = errors.length - 1; i >= 0; i--)
			if (/Failed to load resource.*400/.test(errors[i]!)) errors.splice(i, 1);
	});
}
