import { expect, test } from "bun:test";
import type {
	AgentContext,
	CreateElicitationRequest,
} from "@agentclientprotocol/sdk";
import { elicitationQuestions } from "../src/harnesses/acp-questions.ts";
import { kimiKapQuestion } from "../src/harnesses/kimi-kap-questions.ts";

const request = {
	questions: [
		{
			id: "q_0",
			question: "Choose a color?",
			allow_other: true,
			options: [
				{ id: "red", label: "Red" },
				{ id: "blue", label: "Blue" },
			],
		},
		{
			id: "q_1",
			question: "Choose a material?",
			multi_select: true,
			allow_other: true,
			options: [
				{ id: "paper", label: "Paper" },
				{ id: "steel", label: "Steel" },
			],
		},
		{
			id: "q_2",
			question: "Choose a size?",
			options: [
				{ id: "short", label: "Short" },
				{ id: "long", label: "Long" },
			],
		},
	],
};
const signal = new AbortController().signal;

test("Kimi questions round trip through the ACP form with exact selected IDs", async () => {
	const client = {
		async request(method: string, params: CreateElicitationRequest) {
			expect(method).toBe("elicitation/create");
			expect(params).toMatchObject({ sessionId: "owned-child" });
			const form = elicitationQuestions(params);
			const content = form?.answer({
				choice_0: ["Blue"],
				choice_1: ["Paper", "Steel"],
				other_1: ["Glass"],
				choice_2: ["Skip this field"],
			});
			return { action: "accept", content };
		},
	} as unknown as Pick<AgentContext, "request">;
	expect(await kimiKapQuestion(request, "owned-child", client, signal)).toEqual(
		{
			answers: {
				q_0: { kind: "single", option_id: "blue" },
				q_1: {
					kind: "multi_with_other",
					option_ids: ["paper", "steel"],
					other_text: "Glass",
				},
				q_2: { kind: "skipped" },
			},
		},
	);
});

test("Kimi questions decline unknown or conflicting choices and cancelled prompts", async () => {
	for (const response of [
		{ action: "decline" },
		{ action: "accept", content: { choice_0: "sibling-id" } },
		{ action: "accept", content: { choice_0: "blue", other_0: "green" } },
		{ action: "accept", content: { choice_1: ["paper", "paper"] } },
	]) {
		const client = { request: async () => response } as unknown as Pick<
			AgentContext,
			"request"
		>;
		expect(
			await kimiKapQuestion(request, "owned-child", client, signal),
		).toEqual({ dismissed: true });
	}
	const unused = {
		request() {
			throw new Error("must not send");
		},
	} as unknown as Pick<AgentContext, "request">;
	expect(
		await kimiKapQuestion(request, "owned-child", unused, AbortSignal.abort()),
	).toEqual({ dismissed: true });
});
