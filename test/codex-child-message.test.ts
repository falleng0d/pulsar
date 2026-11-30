import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
	codexChildRecipient,
	codexParentMessage,
} from "../src/harnesses/codex-child-message.ts";

test("Codex parent forwarding binds the exact managed root, child session and public row key", () => {
	const root = randomUUID(),
		child = randomUUID(),
		sibling = randomUUID(),
		parent = `codex:${root}`;
	const composite = `${root}:subagent:${child}`,
		hash = (v: string) => createHash("sha256").update(v).digest("hex"),
		key = hash(composite);
	expect(codexChildRecipient(parent, key, composite)).toBe(child);
	expect(codexChildRecipient("peer/" + parent, key, child)).toBe(child);
	for (const [parentId, k, id] of [
		[parent, key, sibling],
		[parent, key, `${sibling}:subagent:${child}`],
		[parent, child, child],
		[parent, hash(child), child],
		[parent, key, `${root}:subagent:${child}/x`],
		[parent, hash(`${root}:subagent:${root}`), root],
		["claude:" + root, key, child],
		["codex:" + sibling, key, child],
	])
		expect(codexChildRecipient(parentId!, k!, id)).toBeUndefined();
	expect(codexParentMessage(child)).toContain(
		`followup_task tool with target "${child}"`,
	);
});
