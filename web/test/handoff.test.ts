import { expect, test } from "bun:test";
import type { TranscriptEvent } from "../src/api/types.ts";
import { handoffText } from "../src/features/handoff/model.ts";

test("a selected error-only turn includes its own request and excludes later turns", () => {
	const originalLocation = Object.getOwnPropertyDescriptor(
		globalThis,
		"location",
	);
	Object.defineProperty(globalThis, "location", {
		configurable: true,
		value: new URL("http://localhost/"),
	});
	try {
		const source = {
			id: "codex:source",
			name: "Release check",
			harness: "codex",
			machine: "studio",
			cwd: "/work/demo",
			machineId: "studio",
			needsYou: null,
		};
		const events: TranscriptEvent[] = [
			{
				id: "quota-request",
				ts: 1,
				role: "user",
				kind: "text",
				text: "Check the deployment quota.",
			},
			{
				id: "quota-failed",
				ts: 2,
				role: "system",
				kind: "system",
				subtype: "turn_error",
				text: "Hourly quota exhausted.",
			},
			{
				id: "other-request",
				ts: 3,
				role: "user",
				kind: "text",
				text: "A separate request.",
			},
			{
				id: "other-result",
				ts: 4,
				role: "assistant",
				kind: "text",
				text: "A separate result.",
			},
		];
		const body = handoffText(
			source,
			events,
			"quota-failed",
			undefined,
			undefined,
		);
		expect(body).toContain("event=quota-failed");
		expect(body).toContain("Check the deployment quota.");
		expect(body).toContain("Hourly quota exhausted.");
		expect(body).not.toContain("A separate");
	} finally {
		if (originalLocation)
			Object.defineProperty(globalThis, "location", originalLocation);
		else Reflect.deleteProperty(globalThis, "location");
	}
});
