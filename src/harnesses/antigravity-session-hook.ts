import { DaemonClient } from "../client.ts";
import { startNativeWake } from "../native-wake.ts";
import { PROTOCOL_VERSION } from "../types.ts";
import {
	ANTIGRAVITY_HOOK_TIMEOUT_SECONDS,
	antigravityHookConfig,
} from "./antigravity-hook-config.ts";
import {
	antigravityBinding,
	antigravityParent,
	validHookSession,
} from "./antigravity-wake.ts";

type HookOutput = {
	injectSteps?: Array<{ userMessage: string }>;
	terminationBehavior?: "force_continue";
};
type HookMessage = { id: string; text: string };

/** Antigravity reads one JSON object from stdout before it invokes the model. */
export async function antigravitySessionHook(
	raw: string,
	write: (result: HookOutput) => Promise<void>,
) {
	const client = new DaemonClient();
	const deadline = Date.now() + (ANTIGRAVITY_HOOK_TIMEOUT_SECONDS - 2) * 1000;
	const remaining = () => Math.max(1, deadline - Date.now());
	let messages: HookMessage[] = [];
	let afterInvocation = false;
	try {
		const input = JSON.parse(raw);
		const start = input.hookEventName === "SessionStart";
		afterInvocation = input.hookEventName === "PostInvocation";
		if (
			(start || afterInvocation || input.hookEventName === "PreInvocation") &&
			typeof input.conversationId === "string" &&
			validHookSession(input.conversationId)
		) {
			await client.connect(false);
			const parent = await antigravityParent();
			const probe =
				parent !== null && !process.env.ANTIGRAVITY_LS_ADDRESS && !start
					? await client.call<{ nativeHookIdle?: boolean }>(
							"hello",
							{
								protocol: PROTOCOL_VERSION,
								nativeHookIdle: {
									pid: parent,
									sessionId: input.conversationId,
								},
							},
							remaining(),
						)
					: null;
			const binding = probe?.nativeHookIdle
				? null
				: await antigravityBinding(input.conversationId, parent);
			if (binding) {
				await startNativeWake("antigravity", binding.sessionId, binding);
				const { agent } = await client.call<{ agent: { id: string } }>(
					"hello",
					{
						protocol: PROTOCOL_VERSION,
						registration: {
							harness: "antigravity",
							role: "cli",
							pid: binding.pid,
							sessionId: binding.sessionId,
							...(binding.rootSessionId
								? { meta: { nativeRootSessionId: binding.rootSessionId } }
								: {}),
							cwd: binding.cwd,
							project: null,
							branch: null,
							tags: [],
						},
					},
					remaining(),
				);
				const expected = binding.rootSessionId
					? `antigravity:${binding.rootSessionId}/sub:${binding.sessionId}`
					: `antigravity:${binding.sessionId}`;
				if (agent.id === expected) {
					const config = await antigravityHookConfig();
					({ messages } = await client.call<{ messages: HookMessage[] }>(
						"native.hook.collect",
						{
							pid: binding.pid,
							sessionId: binding.sessionId,
							first: start || (!afterInvocation && input.invocationNum === 0),
							hookRevision: config?.installed ? config.revision : undefined,
						},
						remaining(),
					));
				}
			}
		}
	} catch {
		// A missing daemon or an unidentified session must never block the host.
	}
	try {
		await write(
			messages.length
				? {
						injectSteps: messages.map(({ text }) => ({ userMessage: text })),
						...(afterInvocation && {
							terminationBehavior: "force_continue" as const,
						}),
					}
				: {},
		);
		await Promise.allSettled(
			messages.map(({ id }) =>
				client.call("ack", { messageId: id, via: "native-hook" }, 500),
			),
		);
	} finally {
		client.close();
	}
}
