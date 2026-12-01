import { expect, test } from "bun:test";
import type { AgentRow, Approval, AttentionItem } from "../src/api/types.ts";
import {
	attentionAction,
	attentionTarget,
	groupAttention,
	nextAttention,
} from "../src/approval/attention.ts";

const agent = { id: "summary" } as AgentRow;
const request = (
	requestId: string,
	kind: Approval["kind"],
	overrides?: Partial<Approval>,
): AttentionItem => ({
	id: requestId,
	kind: "approval",
	agent,
	title: requestId,
	createdAt: 100,
	approval: {
		requestId,
		kind,
		agentId: "actual",
		machine: "studio",
		tool: "Fixture",
		input: {},
		inputHash: "",
		cwd: null,
		branch: null,
		createdAt: 100,
		expiresAt: 300,
		state: "pending",
		sessionRules: null,
		...overrides,
	},
});

test("Needs You uses the actual prompt type, action, and target", () => {
	const question = request("question", "question");
	const plan = request("plan", "plan");
	const permission = request("permission", undefined);
	const terminal = request("terminal", "question", { readOnly: true });
	expect(
		groupAttention([question, plan, terminal, permission]).map(
			({ label, items }) => [label, attentionAction(items[0]!)],
		),
	).toEqual([
		["Permissions", "Review permission"],
		["Plans", "Review plan"],
		["Questions", "Answer"],
		["In the terminal", "View terminal"],
	]);
	expect(attentionTarget(question)).toBe("actual");
});

test("Next request skips the current, answered, expired, and read-only prompts", () => {
	const skipped = [
		request("current", "question"),
		request("answered", "plan", { state: "answered-locally" }),
		request("expired", "permission", { expiresAt: 150 }),
		request("terminal", "question", { readOnly: true }),
	];
	const pending = request("pending", "permission");
	const asked: AttentionItem = {
		id: "asked",
		kind: "asked",
		agent,
		title: "Manual question",
		createdAt: 150,
	};
	expect(nextAttention(skipped, "current", 200)).toBeUndefined();
	expect(nextAttention([...skipped, pending, asked], "current", 200)).toBe(
		pending,
	);
	expect(nextAttention([...skipped, asked], "current", 200)).toBe(asked);
});
