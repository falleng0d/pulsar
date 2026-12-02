import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	ANTIGRAVITY_HOOK_TIMEOUT_SECONDS,
	antigravityHookCommand,
	antigravityHookPath,
	ANTIGRAVITY_HOOK_EVENTS as EVENTS,
	ANTIGRAVITY_HOOK_GROUP as GROUP,
	ANTIGRAVITY_HOOK_MARKER as MARKER,
} from "../harnesses/antigravity-hook-config.ts";
import type { HarnessDriver } from "../harnesses/types.ts";
import { updateNamedHook } from "./actions.ts";

const wakeRule = `---
trigger: always_on
---

When working in an interactive Antigravity CLI conversation, use your shell
tool once per conversation to register for Pulsar messages on the first turn
that loads this rule. Run the following command under the normal shell tool
permission policy, then continue the user's task.

    if [ -n "$ANTIGRAVITY_LS_ADDRESS" ]; then pulsar ls >/dev/null; fi
`;

/** Antigravity loads global hooks from config/hooks.json, separate from MCP. */
export function withAntigravityWake(
	setup: NonNullable<HarnessDriver["setup"]>,
): NonNullable<HarnessDriver["setup"]> {
	return {
		...setup,
		plan(ctx) {
			const file = antigravityHookPath();
			const rule = join(dirname(file), "rules", "pulsar-wake.md");
			const hook = {
				type: "command" as const,
				command: antigravityHookCommand(ctx.node, ctx.cli),
				timeout: ANTIGRAVITY_HOOK_TIMEOUT_SECONDS,
			};
			return [
				...setup.plan(ctx),
				...[...EVENTS, "PostInvocation", "Stop"].map((event) => ({
					client: "antigravity",
					describe: `add a ${event} hook in ~/.gemini/config/hooks.json for native message wake`,
					apply: () => updateNamedHook(file, GROUP, event, MARKER, hook),
					undo: {
						type: "hook" as const,
						file,
						group: GROUP,
						event,
						marker: MARKER,
					},
				})),
				{
					client: "antigravity",
					describe: "install automatic native wake registration",
					apply: () => {
						mkdirSync(dirname(rule), { recursive: true });
						try {
							writeFileSync(rule, wakeRule, { flag: "wx" });
						} catch (err) {
							if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
							if (readFileSync(rule, "utf8") !== wakeRule)
								throw new Error(`Preserved existing rule at ${rule}`);
						}
					},
					undo: { type: "owned-text" as const, path: rule, content: wakeRule },
				},
			];
		},
	};
}
