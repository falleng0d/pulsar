import { readClaudeSession } from "../harnesses/claude-ident.ts";
import type { InterruptOutcome } from "../harnesses/types.ts";
import type { Agent } from "../types.ts";

interface Turn {
	prompt: string;
	pid: number;
	expires: number;
	requested: boolean;
	consumed: boolean;
}

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Only UserPromptSubmit establishes a turn. Late callbacks from a previous
 * prompt or a subagent cannot request or consume an operator's Stop. */
export class ClaudeTurnStops {
	private turns = new Map<string, Turn>();

	can(agent: Agent) {
		const turn = this.turns.get(agent.id);
		return (
			!!turn &&
			!turn.consumed &&
			turn.pid === agent.pid &&
			turn.expires > Date.now() &&
			agent.harness === "claude" &&
			!agent.meta.subagentOf &&
			agent.meta.acp !== "1" &&
			agent.status !== "idle" &&
			agent.status !== "gone"
		);
	}

	request(agent: Agent): InterruptOutcome {
		const turn = this.turns.get(agent.id);
		if (!turn || !this.can(agent))
			return { result: "not-running", via: "claude-hook" };
		turn.requested = true;
		return {
			result: "pending",
			via: "claude-hook",
			detail: "Stop requested at the next Claude tool boundary.",
		};
	}

	async observe(agent: Agent | undefined, input: Record<string, unknown>) {
		const { sessionId, pid, prompt, event } = input;
		if (
			agent?.harness !== "claude" ||
			agent.meta.acp === "1" ||
			agent.meta.subagentOf ||
			agent.status === "gone" ||
			agent.sessionId !== sessionId ||
			typeof pid !== "number" ||
			pid !== agent.pid ||
			typeof prompt !== "string" ||
			!UUID.test(prompt)
		)
			return false;
		const record = await readClaudeSession(pid);
		if (record?.pid !== pid || record.sessionId !== sessionId) return false;
		const turn = this.turns.get(agent.id);
		if (event === "UserPromptSubmit") {
			if (!turn || turn.prompt !== prompt || turn.pid !== pid) {
				if (this.turns.size >= 2000)
					this.turns.delete(this.turns.keys().next().value!);
				this.turns.set(agent.id, {
					pid,
					prompt,
					requested: false,
					consumed: false,
					expires: Date.now() + 24 * 60 * 60_000,
				});
			}
		} else if (turn?.pid === pid && turn.prompt === prompt) {
			if (event === "Stop" || event === "StopFailure")
				this.turns.delete(agent.id);
			else if (
				(event === "PreToolUse" || event === "PostToolUse") &&
				turn.expires > Date.now()
			) {
				turn.consumed = turn.requested;
				return turn.requested;
			}
		}
		return false;
	}
}
