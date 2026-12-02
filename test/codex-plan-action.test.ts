import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StaticIdentity } from "../src/http/identity.ts";
import type {
	AgentModes,
	ControlResult,
	SessionOptionsResponse,
	SessionVerifyResponse,
} from "../src/http/wire.ts";
import { PulsarService } from "../src/service/index.ts";
import { Store } from "../src/store.ts";
import { HttpTransport } from "../src/transport/http.ts";
import { registration } from "./helpers.ts";
import { SoftAuthenticator } from "./webauthn.ts";

test("the Codex action requires human proof, checks freshness and starts at most one verified turn", async () => {
	const home = mkdtempSync(join(tmpdir(), "pulsar-plan-action-"));
	const savedHome = process.env.CODEX_HOME;
	process.env.CODEX_HOME = home;
	const threadId = "01a2340a-1234-7000-8000-000000000001";
	const path = join(home, "sessions", "2026", "12", "01");
	mkdirSync(path, { recursive: true });
	const rollout = join(path, `rollout-test-${threadId}.jsonl`);
	const plan = "# Local test plan\n\nWrite a local test.";
	const event = (payload: unknown) =>
		JSON.stringify({ type: "event_msg", payload });
	const writePlan = (text: string) =>
		writeFileSync(
			rollout,
			[
				event({
					type: "task_started",
					turn_id: "planning",
					collaboration_mode_kind: "plan",
				}),
				event({
					type: "item_completed",
					turn_id: "planning",
					item: { type: "Plan", id: "plan", text },
				}),
				event({ type: "task_complete", turn_id: "planning" }),
			].join("\n"),
		);
	writePlan(plan);
	const store = new Store(join(home, "pulsar.db"));
	let state = "idle";
	let receipt = false;
	let firstClientId: string | undefined;
	const starts: Record<string, unknown>[] = [];
	const service = new PulsarService({
		store,
		scan: false,
		machine: "fixture",
		controls: {
			ports: {
				pane: async () => null,
				codexReady: async () => true,
				async codex(calls) {
					return calls.map(([method, unknownParams]) => {
						const params = unknownParams as Record<string, unknown>;
						expect(params.threadId).toBe(threadId);
						if (method === "thread/read")
							return {
								thread: {
									id: threadId,
									status: { type: state },
									model: "fixture-model",
									reasoningEffort: "high",
									canAcceptDirectInput: true,
								},
							};
						if (method === "thread/turns/list") {
							return params.itemsView === "full"
								? {
										data: [
											{
												id: "implementation",
												items: [
													{ type: "userMessage", clientId: firstClientId },
												],
											},
										],
									}
								: { data: [{ id: "planning", status: "completed" }] };
						}
						if (method === "turn/start") {
							starts.push(params);
							firstClientId = receipt
								? String(params.clientUserMessageId)
								: "other-client";
							return { turn: { id: "implementation", status: "inProgress" } };
						}
						throw new Error(`Unexpected RPC ${method}`);
					});
				},
			},
		},
	});
	const owner = "owner@example.com";
	const http = new HttpTransport(service, {
		identity: new StaticIdentity(owner, "phone"),
		owner,
		hosts: ["127.0.0.1"],
		port: 0,
		webRoot: null,
	});
	try {
		const agent = service.registry.upsert({
			...registration({ harness: "codex", sessionId: threadId }),
			registered: true,
			status: "idle",
			meta: {},
		});
		await http.listen();
		const base = `http://localhost:${http.port}`;
		const api = (path: string, body?: unknown, token?: string) =>
			fetch(`${base}/api/v1${path}`, {
				headers: {
					Origin: base,
					"X-Pulsar": "1",
					...(body === undefined ? {} : { "Content-Type": "application/json" }),
					...(token && { Authorization: `Bearer ${token}` }),
				},
				...(body === undefined
					? {}
					: { method: "POST", body: JSON.stringify(body) }),
			});
		const agentPath = `/agents/${encodeURIComponent(agent.id)}`;
		const actPath = `${agentPath}/controls/plan`;
		const modes = async () =>
			((await (await api(`${agentPath}/modes`)).json()) as AgentModes)
				.codexPlan;
		const view = await modes();
		expect(view).toMatchObject({ text: plan });
		const planId = view!.id;
		expect((await api(actPath, { planId })).status).toBe(401);
		expect(starts).toHaveLength(0);

		const key = new SoftAuthenticator({ origin: base, rpId: "localhost" });
		const passkeyRegistration = (await (
			await api("/passkeys/register/options", { label: "Fixture" })
		).json()) as { options: never };
		await api("/passkeys/register/verify", {
			response: key.register(passkeyRegistration.options),
		});
		const options = (await (
			await api("/session/options", { device: "Fixture" })
		).json()) as SessionOptionsResponse;
		const { token } = (await (
			await api("/session/verify", {
				requestId: options.requestId,
				assertion: key.assert(options.options as never),
			})
		).json()) as SessionVerifyResponse;
		const submit = async (id: string) => {
			const response = await api(actPath, { planId: id }, token);
			expect(response.status).toBe(200);
			return ((await response.json()) as ControlResult).result;
		};

		state = "active";
		expect(await modes()).toBeUndefined();
		expect(await submit(planId)).toBe("blocked");
		state = "idle";

		writePlan(`${plan}\nThen record its results.`);
		expect(await submit(planId)).toBe("blocked");
		expect(starts).toHaveLength(0);
		const revised = (await modes())!.id;
		expect(await submit(revised)).toBe("failed");
		expect(await submit(revised)).toBe("blocked");
		expect(starts).toHaveLength(1);

		receipt = true;
		writePlan(`${plan}\nThen clean up the output.`);
		const latest = (await modes())!.id;
		const outcomes = await Promise.all([submit(latest), submit(latest)]);
		expect(outcomes.toSorted()).toEqual(["blocked", "ok"]);
		expect(starts).toHaveLength(2);
		expect(starts.at(-1)).toMatchObject({
			threadId,
			collaborationMode: {
				mode: "default",
				settings: {
					model: "fixture-model",
					reasoning_effort: "high",
					developer_instructions: null,
				},
			},
		});
		expect(await modes()).toBeUndefined();
	} finally {
		await http.close();
		service.stop();
		store.close();
		if (savedHome === undefined) delete process.env.CODEX_HOME;
		else process.env.CODEX_HOME = savedHome;
		rmSync(home, { recursive: true, force: true });
	}
});
