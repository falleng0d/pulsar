import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	appendFile,
	mkdir,
	mkdtemp,
	realpath,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QwenSteeringInput } from "../src/harnesses/acp-qwen-steering.ts";

const session = "01234567-1234-4321-8123-456789abcdef";
const text = "Urgent with its unique Pulsar envelope";
const content = [
	{ type: "text" as const, text },
	{ type: "image" as const, mimeType: "image/png", data: "cGl4ZWw=" },
];
let cwd: string, file: string;
let input: QwenSteeringInput | undefined;
function row(over: Record<string, unknown> = {}) {
	return `${JSON.stringify({
		type: "user",
		provenance: "real_user",
		subtype: "mid_turn_user_message",
		cwd,
		sessionId: session,
		systemPayload: { displayText: text },
		message: {
			role: "user",
			parts: [
				{ text },
				{ inlineData: { mimeType: "image/png", data: "cGl4ZWw=" } },
			],
		},
		...over,
	})}\n`;
}

beforeEach(async () => {
	cwd = await realpath(await mkdtemp(join(tmpdir(), "pulsar-qwen-")));
	const dir = join(
		cwd,
		".qwen",
		"projects",
		cwd.replace(/[^a-zA-Z0-9]/g, "-"),
		"chats",
	);
	await mkdir(dir, { recursive: true });
	file = join(dir, `${session}.jsonl`);
	await writeFile(file, row());
	input = await QwenSteeringInput.prepare(cwd, session, text, content, {
		HOME: cwd,
	});
});
afterEach(async () => {
	await input?.close();
	await rm(cwd, { recursive: true, force: true });
});

test("only the signalled session's user-input drain takes this message, exactly once", async () => {
	for (const p of [
		{ sessionId: "child", userInputOnly: true },
		{ sessionId: session },
		{ sessionId: session, userInputOnly: true, promptId: "background" },
	])
		expect(input?.drain(p)).toEqual({ items: [] });
	const p = { sessionId: session, userInputOnly: true };
	expect(input?.drain(p)).toEqual({ items: [{ content, displayText: text }] });
	expect(input?.drain(p)).toEqual({ items: [] });
	await appendFile(
		file,
		row({ sessionId: "other" }) +
			row({ cwd: "/different" }) +
			row({ message: { role: "user", parts: [{ text }] } }),
	);
	await input?.finish();
	expect(await input?.result).toBe("unconfirmed");
});
test("a new, complete native user record proves the text and original image", async () => {
	input?.drain({ sessionId: session, userInputOnly: true });
	const entry = row();
	await appendFile(file, entry.slice(0, 100));
	await appendFile(file, entry.slice(100));
	expect(await input?.result).toBe("recorded");
});
test("an undrained turn releases ownership, and later drain requests return empty", async () => {
	await input?.finish();
	expect(await input?.result).toBe("unclaimed");
	expect(input?.drain({ sessionId: session, userInputOnly: true })).toEqual({
		items: [],
	});
});
