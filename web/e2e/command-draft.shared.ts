import { agentId, expect, test } from "./fixtures.ts";

export function commandDraftTest() {
	test("an interrupted command drafts a retry without sending or replacing text", async ({
		page,
		request,
	}) => {
		const id = await agentId(request, "name=apparish-auth");
		// Only the four scripted commands belong to this transcript.
		await page.route("**/api/v1/events**", (route) =>
			route.fulfill({ contentType: "text/event-stream", body: "" }),
		);
		const at = Date.now();
		const tool = (
			id: string,
			kind: "tool_call" | "tool_result",
			input?: object,
			interrupted?: boolean,
		) => ({
			id: `${id}-${kind}`,
			ts: at,
			role: kind === "tool_call" ? "assistant" : "tool",
			kind,
			text: "",
			tool: {
				name: "Bash",
				callId: id,
				input,
				...(interrupted ? { detail: { interrupted: true } } : {}),
			},
		});
		await page.route(
			`**/agents/${encodeURIComponent(id)}/transcript*`,
			(route) =>
				route.fulfill({
					json: {
						available: true,
						cursor: null,
						events: [
							{
								id: "prompt",
								ts: at - 1,
								role: "user",
								kind: "text",
								text: "Review changes",
							},
							tool("stopped", "tool_call", {
								command: "printf 'Keep exact spaces  \\n'",
								cwd: "/repo",
							}),
							tool("stopped", "tool_result", undefined, true),
							tool("argv", "tool_call", {
								command: ["printf", "%s", "one argument", ""],
							}),
							tool("argv", "tool_result", undefined, true),
							tool("finished", "tool_call", { command: "printf complete" }),
							tool("finished", "tool_result"),
							tool("orphan", "tool_result", undefined, true),
						],
					},
				}),
		);
		let writes = 0;
		page.on("request", (req) => {
			if (
				req.method() === "POST" &&
				/\/(send|command)$/.test(new URL(req.url()).pathname)
			)
				writes++;
		});
		await page.goto(`/#/a/${encodeURIComponent(id)}`);
		const prompt = page
			.getByRole("textbox", { name: "Message", exact: true })
			.last();
		await prompt.fill("Existing text");
		const tools = page.locator('[data-tool="Bash"]');
		await expect(tools).toHaveCount(4);
		for (const card of await tools.all()) {
			const header = card.locator(".ds-tool-head");
			if ((await header.getAttribute("aria-expanded")) !== "true")
				await header.click();
		}
		const retry = tools.getByRole("button", {
			name: "Draft retry",
			exact: true,
		});
		await expect(retry).toHaveCount(2);
		await retry.first().click();
		await expect(prompt).toHaveValue(
			"Existing text\n\nRetry the interrupted command in /repo:\n\n    printf 'Keep exact spaces  \\n'",
		);
		await retry.last().click();
		await expect(prompt).toHaveValue(
			/with these arguments:\n\n {4}\["printf","%s","one argument",""\]$/,
		);
		expect(writes).toBe(0);
	});

	test("a terminal prompt relabels the composer action while leaving its draft editable", async ({
		page,
		request,
	}) => {
		const id = await agentId(request, "name=omp@apparish");

		const change = async (body: object) => {
			const response = await request.post("/api/v1/__mock/realtime", {
				headers: { "X-Pulsar": "1" },
				data: body,
			});
			expect(response.ok()).toBe(true);
		};
		try {
			await page.goto(`/#/a/${encodeURIComponent(id)}`);
			const prompt = page
				.getByRole("textbox", { name: "Message", exact: true })
				.last();
			await prompt.fill("This can wait");
			const queue = page.getByRole("button", {
				name: "Queue message",
				exact: true,
			});
			await change({ action: "terminal", id });
			await expect(queue).toBeEnabled();
			await expect(prompt).toHaveValue("This can wait");
			await change({ action: "status", id, status: "idle" });
			await expect(
				page.getByRole("button", { name: "Send", exact: true }),
			).toBeEnabled();
			await expect(prompt).toHaveValue("This can wait");
		} finally {
			await change({ action: "restore" });
		}
	});
	test("live permission attention uses the queue action", async ({
		page,
		request,
	}) => {
		const id = await agentId(request, "name=apparish-auth");
		await page.goto(`/#/a/${encodeURIComponent(id)}`);
		await page
			.getByRole("textbox", { name: "Message", exact: true })
			.last()
			.fill("Queue this update");
		await expect(
			page.getByRole("button", { name: "Queue message", exact: true }),
		).toBeEnabled();
	});
}
