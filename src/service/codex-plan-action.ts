import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { canonicalJson, sha256hex } from "../canonical.ts";
import {
	type CodexPlan,
	CodexPlanReview,
} from "../harnesses/codex-plan-review.ts";
import { CodexRpcError } from "../harnesses/codex-rpc.ts";
import type { AgentModes, ControlResult } from "../http/wire.ts";
import type { Store } from "../store.ts";
import { type Agent, isFolderGuess } from "../types.ts";

const VIA = "codex-app-server";
const IMPLEMENT = "Implement the latest proposed plan in this thread.";
type Plan = NonNullable<AgentModes["codexPlan"]>;

interface PlanPorts {
	readPlan(threadId: string): Promise<CodexPlan | null>;
	codexReady(): Promise<boolean>;
	codex(calls: Array<[string, unknown]>): Promise<unknown[]>;
}

interface CodexTurn {
	id?: string;
	status?: string;
	items?: Array<{ type?: string; clientId?: string }>;
}

interface CodexThread {
	id?: string;
	parentThreadId?: string | null;
	canAcceptDirectInput?: boolean;
	status?: { type?: string };
	model?: string | null;
	reasoningEffort?: string | null;
}

/** Explicit implementation of an existing plan through the daemon's turn API. */
export class CodexPlanAction {
	private readonly ports: PlanPorts;
	private readonly store: Pick<Store, "metaGet" | "metaSetOnce" | "metaDelete">;
	private readonly native: Pick<CodexPlanReview, "pending">;

	constructor(
		ports: PlanPorts,
		store: Pick<Store, "metaGet" | "metaSetOnce" | "metaDelete">,
		native: Pick<CodexPlanReview, "pending"> = new CodexPlanReview(
			ports.readPlan,
		),
	) {
		this.ports = ports;
		this.store = store;
		this.native = native;
	}

	async read(agent: Agent): Promise<Plan | undefined> {
		const current = await this.current(agent).catch(() => null);
		return current?.display;
	}

	async implement(agent: Agent, planId: string): Promise<ControlResult> {
		const done = (
			result: ControlResult["result"],
			detail?: string,
		): ControlResult => ({
			agentId: agent.id,
			result,
			via: VIA,
			...(detail && { detail }),
		});
		const current = await this.current(agent).catch(() => null);
		if (!current || current.display.id !== planId)
			return done(
				"blocked",
				"This plan is no longer available for implementation.",
			);

		const { threadId, plan, model, reasoningEffort } = current;
		const latest = await this.ports.readPlan(threadId).catch(() => null);
		if (!latest || digest(threadId, latest) !== planId)
			return done("blocked", "The Codex plan changed. Review its latest plan.");

		const claim = claimKey(planId);
		const clientId = randomUUID();
		// Keep the claim across restarts and lost replies. A replay must not start
		// another implementation if we do not know whether Codex took the first.
		if (!this.store.metaSetOnce(claim, clientId))
			return done(
				"blocked",
				"A request to implement this plan is already in progress.",
			);

		try {
			const [result] = (await this.ports.codex([
				[
					"turn/start",
					{
						threadId,
						clientUserMessageId: clientId,
						input: [{ type: "text", text: IMPLEMENT, text_elements: [] }],
						collaborationMode: {
							mode: "default",
							settings: {
								model,
								reasoning_effort: reasoningEffort,
								developer_instructions: null,
							},
						},
					},
				],
			])) as [{ turn?: CodexTurn } | undefined];
			const turn = result?.turn;
			if (
				turn?.id &&
				turn.id !== plan.turnId &&
				turn.status === "inProgress" &&
				(await this.confirm(threadId, turn.id, clientId))
			) {
				return done("ok");
			}
		} catch (error) {
			// Method/parameter rejection happens before the server accepts input.
			if (
				error instanceof CodexRpcError &&
				[-32601, -32602].includes(error.code)
			) {
				this.store.metaDelete(claim);
				return done("failed", error.message);
			}
		}
		return done(
			"failed",
			"Codex did not confirm a new implementation turn. Check the thread before submitting again.",
		);
	}

	private async current(agent: Agent) {
		const threadId = agent.sessionId;
		if (
			agent.harness !== "codex" ||
			!threadId ||
			agent.status === "gone" ||
			agent.status === "busy" ||
			agent.meta.acp === "1" ||
			agent.meta.subagentOf ||
			isFolderGuess(agent)
		)
			return null;
		const plan = await this.ports.readPlan(threadId);
		if (!plan || plan.text.length > 200_000) return null;
		const id = digest(threadId, plan);
		if (
			this.store.metaGet(claimKey(id)) ||
			!(await this.ports.codexReady()) ||
			(await this.native.pending(agent, plan))
		)
			return null;
		const [read, turns] = (await this.ports.codex([
			["thread/read", { threadId, includeTurns: false }],
			["thread/turns/list", { threadId, limit: 1 }],
		])) as [
			{ thread?: CodexThread } | undefined,
			{ data?: CodexTurn[] } | undefined,
		];
		const thread = read?.thread;
		const latest = turns?.data?.[0];
		if (
			thread?.id !== threadId ||
			thread.status?.type !== "idle" ||
			thread.parentThreadId ||
			thread.canAcceptDirectInput !== true ||
			latest?.id !== plan.turnId ||
			latest.status !== "completed" ||
			typeof thread.model !== "string" ||
			!thread.model ||
			(thread.reasoningEffort !== null &&
				typeof thread.reasoningEffort !== "string")
		)
			return null;
		return {
			threadId,
			plan,
			display: { id, text: plan.text },
			model: thread.model,
			reasoningEffort: thread.reasoningEffort,
		};
	}

	private async confirm(
		threadId: string,
		turnId: string,
		clientId: string,
	): Promise<boolean> {
		// turn/start can also steer a different client’s active turn. Match the
		// first user message so a steer is never reported as a new turn.
		for (const pause of [0, 40, 80, 160, 320, 500]) {
			if (pause) await delay(pause);
			const [result] = (await this.ports.codex([
				[
					"thread/turns/list",
					{
						threadId,
						limit: 1,
						itemsView: "full",
					},
				],
			])) as [{ data?: CodexTurn[] } | undefined];
			const latest = result?.data?.[0];
			if (latest?.id === turnId) {
				const first = latest.items?.find((item) => item.type === "userMessage");
				if (first) return first.clientId === clientId;
			}
		}
		return false;
	}
}

function digest(threadId: string, plan: CodexPlan): string {
	return sha256hex(
		canonicalJson([threadId, plan.turnId, plan.itemId, plan.text]),
	);
}

function claimKey(planId: string): string {
	return `codex.plan-launch.${planId}`;
}
