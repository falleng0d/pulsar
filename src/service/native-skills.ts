import { isAbsolute, normalize } from "node:path";
import { readClaudeSession } from "../harnesses/claude-ident.ts";
import { CODEX_THREAD_ID } from "../harnesses/codex-ident.ts";
import type { CommandEntry, ControlResult } from "../http/wire.ts";
import { lazyCrypto } from "../lazy.ts";
import type { Agent } from "../types.ts";
import type { VerifiedUser } from "./acting.ts";
import type { InvokeSkill } from "./antigravity-controls.ts";
import type { Listed } from "./catalog.ts";

type Rpc = (calls: Array<[string, unknown]>) => Promise<unknown[]>;
type Skill = { name: string; path: string };
type Result = Omit<ControlResult, "agentId">;
const object = (v: unknown) => (v ?? {}) as Record<string, unknown>;

function exactRoot(agent: Agent) {
	return (
		!!agent.sessionId &&
		agent.id === `${agent.harness}:${agent.sessionId}` &&
		agent.status !== "gone" &&
		!agent.meta.subagentOf &&
		agent.meta.acp !== "1"
	);
}

/** Exact loaded root and its provider-selected skill paths. Never load a thread to inspect it. */
export async function codexSkillTarget(
	agent: Agent,
	rpc: Rpc,
	forceReload: boolean,
) {
	if (
		!exactRoot(agent) ||
		!CODEX_THREAD_ID.test(agent.sessionId!) ||
		!agent.cwd
	)
		return null;
	const [record, list] = await rpc([
		["thread/read", { threadId: agent.sessionId, includeTurns: false }],
		["skills/list", { cwds: [agent.cwd], forceReload }],
	]).catch(() => []);
	const thread = object(object(record).thread);
	const status = object(thread.status).type;
	if (
		thread.id !== agent.sessionId ||
		thread.parentThreadId ||
		thread.cwd !== agent.cwd ||
		(status !== "idle" && status !== "active")
	)
		return null;
	const rows = object(list).data;
	const match = Array.isArray(rows)
		? rows.find((row) => row?.cwd === agent.cwd)
		: null;
	if (!Array.isArray(match?.skills)) return null;
	const skills = new Map<string, Skill>();
	const ambiguous = new Set<string>();
	for (const v of match.skills) {
		if (
			v?.enabled !== true ||
			typeof v.name !== "string" ||
			typeof v.path !== "string" ||
			!isAbsolute(v.path)
		)
			continue;
		const previous = skills.get(v.name);
		if (previous && normalize(previous.path) !== normalize(v.path))
			ambiguous.add(v.name);
		else skills.set(v.name, { name: v.name, path: v.path });
	}
	for (const key of ambiguous) skills.delete(key);
	return { skills, status };
}

export async function nativeSkillNames(agent: Agent, listed: Listed, rpc: Rpc) {
	if (agent.harness === "codex")
		return new Set((await codexSkillTarget(agent, rpc, false))?.skills.keys());
	if (!exactRoot(agent) || !agent.pid) return new Set<string>();
	const session = await readClaudeSession(agent.pid);
	if (
		session?.pid !== agent.pid ||
		session.sessionId !== agent.sessionId ||
		!session.messagingSocketPath
	)
		return new Set<string>();
	return new Set(
		listed.commands
			.filter((c) => c.skill && !listed.claudeUserOnly?.has(c.name))
			.map((c) => c.name),
	);
}

export async function invokeNativeSkill(
	agent: Agent,
	entry: CommandEntry,
	args: string,
	listed: Listed,
	rpc: Rpc,
	invoke: InvokeSkill | undefined,
	user?: VerifiedUser,
): Promise<Result> {
	const via = agent.harness === "codex" ? "codex-app-server" : "inbox";
	if (!user?.verified || !entry.skill)
		return {
			result: "blocked",
			via,
			detail: "Prove Human to invoke a skill in this session.",
		};
	if (agent.harness === "claude") {
		if (
			!invoke ||
			!(await nativeSkillNames(agent, listed, rpc)).has(entry.name)
		)
			return {
				result: "unsupported",
				via,
				detail: "This Claude session cannot receive this skill request.",
			};
		return invoke(
			agent,
			`Use the Skill tool to invoke the installed ${JSON.stringify(entry.name)} skill${args ? ` with arguments ${JSON.stringify(args)}` : ""}. If the tool or skill is unavailable or denied, report that.`,
			user,
		);
	}
	const target = await codexSkillTarget(agent, rpc, true);
	const skill = target?.skills.get(entry.name);
	if (!skill || !target)
		return {
			result: "unsupported",
			via,
			detail: "Codex did not confirm this enabled skill for the loaded thread.",
		};
	const input = [
		{
			type: "text",
			text: `$${skill.name}${args ? ` ${args}` : ""}`,
			text_elements: [],
		},
		{ type: "skill", ...skill },
	];

	try {
		const [response] = await rpc([
			[
				"thread/queue/add",
				{
					threadId: agent.sessionId,
					input,
					clientUserMessageId: lazyCrypto().randomUUID(),
				},
			],
		]);
		const receipt = object(object(response).queuedSubmission).id;
		if (typeof receipt === "string" && receipt)
			return {
				result: "ok",
				via,
				detail: "Codex accepted the skill for this conversation’s next turn.",
			};
	} catch {}
	return {
		result: "failed",
		via,
		detail:
			"Codex did not confirm the skill request. Check the conversation before retrying.",
	};
}
