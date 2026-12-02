import { copies, recordCopies } from "./files.shared.ts";
import { agentId, expect, test } from "./fixtures.ts";

export function subagentTranscriptTests() {
	test("a nested task opens only the child started in this chat", async ({
		page,
		request,
	}) => {
		const root = await agentId(request, "name=apparish-auth");
		const parent = `${root}/sub:a2fix`;
		const nested = `${root}/sub:a3nested`;
		const callId = "child-local-call";
		await page.route(
			`**/api/v1/agents/${encodeURIComponent(root)}/subagents*`,
			async (route) => {
				const response = await route.fetch();
				const list = await response.json();
				for (const row of list.items) {
					if (row.id === nested || row.id === `${root}/sub:a1explore`)
						row.callId = callId;
				}
				if (
					new URL(route.request().url()).searchParams.get("includeOlder") !==
					"1"
				)
					list.items = list.items.filter(
						(row: { id: string }) => row.id !== nested,
					);
				await route.fulfill({ response, json: list });
			},
		);
		await page.route(
			`**/api/v1/agents/${encodeURIComponent(parent)}/transcript*`,
			(route) =>
				route.fulfill({
					json: {
						available: true,
						cursor: null,
						events: [
							{
								id: "child-task",
								ts: 1,
								role: "assistant",
								kind: "tool_call",
								text: "",
								tool: {
									name: "Task",
									callId,
									input: { description: "Inspect compiler flags" },
									done: true,
								},
							},
						],
					},
				}),
		);
		await page.goto(`/#/s/${encodeURIComponent(parent)}`);
		const card = page.locator(
			`[data-subagent-page="${parent}"]:visible .ds-task[data-call-id="${callId}"]`,
		);
		await card.locator(".ds-tool-head").click();
		await expect(card.locator("[data-subagent-link]")).toHaveAttribute(
			"data-subagent-link",
			nested,
		);
		await card.locator("[data-subagent-link]").click();
		await expect(
			page.locator(`[data-subagent-page="${nested}"]:visible`),
		).toContainText("--rerun-each");
	});
	test("a Codex spawn result opens the exact nested child with its original output", async ({
		page,
		request,
	}) => {
		const root = await agentId(request, "name=apparish-auth");
		const owner = `${root}/sub:a2fix`,
			child = `${root}/sub:a3nested`;
		const key = "/root/review/worker",
			output = JSON.stringify({ task_name: key });
		await page.route(
			`**/api/v1/agents/${encodeURIComponent(root)}/subagents*`,
			async (route) => {
				const response = await route.fetch(),
					list = await response.json();
				for (const row of list.items) {
					row.name = "worker";
					row.codexTaskAddress = key;
				}
				await route.fulfill({ response, json: list });
			},
		);
		await page.route(
			`**/api/v1/agents/${encodeURIComponent(owner)}/transcript*`,
			(route) =>
				route.fulfill({
					json: {
						available: true,
						cursor: null,
						events: [
							{
								id: "call",
								ts: 1,
								role: "tool",
								kind: "tool_call",
								text: "",
								tool: {
									name: "spawn_agent",
									callId: "spawn",
									input: { task_name: "worker", message: "Review outputs" },
								},
							},
							{
								id: "result",
								ts: 2,
								role: "tool",
								kind: "tool_result",
								text: output,
								tool: {
									name: "spawn_agent",
									callId: "spawn",
									detail: { spawnedChildKey: key },
								},
							},
						],
					},
				}),
		);
		await page.goto(`/#/s/${encodeURIComponent(owner)}`);
		const card = page.locator(
			`[data-subagent-page="${owner}"]:visible [data-tool="spawn_agent"]`,
		);
		await card.locator(".ds-tool-head").click();
		await expect(card).toContainText("worker");
		const link = card.locator("[data-subagent-link]");
		await expect(link).toHaveAttribute("data-subagent-link", child);
		await link.click();
		await expect(
			page.locator(`[data-subagent-page="${child}"]:visible`),
		).toContainText("--rerun-each");
	});
	test("copy a child reply preserves its original markdown", async ({
		page,
		request,
		isMobile,
	}) => {
		await recordCopies(page);
		const parent = await agentId(request, "name=apparish-auth");
		const child = encodeURIComponent(`${parent}/sub:a3nested`);
		await page.goto(`/#/s/${child}`);
		const turn = page
			.locator(".ds-turn--assistant")
			.filter({ hasText: "--rerun-each" })
			.last();
		await expect(turn).toBeVisible();
		if (isMobile) {
			await turn.evaluate((target) => {
				const event = new Event("touchstart", { bubbles: true });
				Object.defineProperty(event, "touches", {
					value: [{ clientX: 20, clientY: 20 }],
				});
				target.dispatchEvent(event);
			});
			const copy = page
				.getByTestId("actions")
				.getByRole("button", { name: "Copy", exact: true });
			await expect(copy).toBeVisible();
			await turn.dispatchEvent("touchend");
			await copy.click();
		} else {
			await turn.hover();
			await expect(
				turn.getByRole("button", { name: "Copy message", exact: true }),
			).toBeVisible();
			await turn.click({ button: "right" });
			await page
				.getByRole("menuitem", { name: "Copy message", exact: true })
				.click();
		}
		await expect
			.poll(() => copies(page))
			.toContain("`--rerun-each` and `--timeout`.");
	});
	test("a child with two delivery routes keeps drafts and sends separate", async ({
		page,
		request,
	}) => {
		const parent = await agentId(request, "name=apparish-auth");
		const id = `${parent}/sub:a1explore`;
		const child = encodeURIComponent(id);
		const path = `/api/v1/subagents/${child}`;
		const res = await request.get(path, { headers: { "X-Pulsar": "1" } });
		const row = await res.json();
		await page.route(`**${path}`, (r) =>
			r.fulfill({
				json: {
					...row,
					parentMessageRecipient: "provider-child",
					messaging: { mode: "direct", note: "Goes to the child inbox." },
				},
			}),
		);
		await page.goto(`/#/s/${child}`);
		const chat = page.locator(`[data-subagent-page="${id}"]:visible`);
		const route = chat.getByRole("combobox", { name: "Message route" });
		const input = chat.locator(".composer-input:visible");
		await expect(route).toHaveValue("direct");
		await input.fill("Private draft");
		await route.selectOption("parent");
		await expect(input).toHaveValue("");
		await input.fill("Forwarded draft");
		await route.selectOption("direct");
		await expect(input).toHaveValue("Private draft");
		await route.selectOption("parent");
		await expect(input).toHaveValue("Forwarded draft");
		const sent = page.waitForRequest(
			(r) => r.url().endsWith("/api/v1/send") && r.method() === "POST",
		);
		await input.press("ControlOrMeta+Enter");
		expect((await sent).postDataJSON()).toMatchObject({
			ids: [id],
			viaParent: true,
			body: "Forwarded draft",
		});
	});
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
	test("Find reveals an older match in the selected child transcript", async ({
		page,
		request,
	}) => {
		const parent = await agentId(request, "name=apparish-auth");
		const child = `${parent}/sub:a1explore`;
		const cursors: Array<string | null> = [];
		await page.route("**/api/v1/search/messages?**", async (route) => {
			const params = new URL(route.request().url()).searchParams;
			expect(params.get("agent")).toBe(child);
			const cursor = params.get("cursor");
			cursors.push(cursor);
			if (!cursor)
				return route.fulfill({
					json: {
						q: params.get("q"),
						hits: [],
						agents: [],
						nextCursor: "older",
					},
				});
			await route.continue();
		});
		const transcript = `**/api/v1/agents/${encodeURIComponent(child)}/transcript*`;
		await page.route(transcript, async (route) => {
			const res = await route.fetch();
			const body = await res.json();
			const last = body.events.at(-1);
			for (let i = 0; i < 320; i++) {
				body.events.push({
					id: `later-${i}`,
					ts: last.ts + i + 1,
					role: "user",
					kind: "text",
					text: `Later message ${i}`,
				});
			}
			await route.fulfill({ response: res, json: body });
		});
		await page.goto(`/#/s/${encodeURIComponent(child)}`);
		const view = page.locator("[data-subagent-page]");
		await expect(
			view.getByText("Later message 319", { exact: true }),
		).toBeAttached();
		await expect(
			view.getByText("List every caller of refresh().", { exact: true }),
		).toHaveCount(0);
		await page.getByRole("button", { name: "Find in messages" }).click();
		await view.getByRole("searchbox").fill("every caller");
		await expect(view.locator("[data-find-current]")).toContainText(
			"List every caller of refresh()",
		);
		await expect(view.locator("[data-find-current]")).toBeInViewport();
		expect(cursors).toEqual([null, "older"]);
		await view.getByRole("button", { name: "Close find" }).click();
		await page.goto("about:blank");
	});
}
