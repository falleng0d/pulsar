import { agentId, expect, test } from "./fixtures.ts";

export function childChangesTest(phone: boolean) {
	test("child changes use its recorded edits and return a review to its own chat", async ({
		page,
		request,
	}) => {
		const list = await request.get(
			"/api/v1/agents?selector=harness=opencode%20machine=studio&limit=50",
			{ headers: { "X-Pulsar": "1" } },
		);
		const { items } = (await list.json()) as {
			items: { id: string; subagents?: { total: number } }[];
		};
		const parent = items.find((agent) => agent.subagents?.total)!.id;
		const child = `${parent}/sub:ses_mockkid`;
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
}
