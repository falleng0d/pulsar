import { expect, test } from "bun:test";
import { cleanSubagentList } from "../src/federation/subagents.ts";
import { hash } from "../src/harnesses/acp-child-index.ts";
import { parentMessageRecipient } from "../src/harnesses/parent-message.ts";
import { forParentBody } from "../src/service/subagents.ts";

test("managed Claude parent receives the exact provider ID without granting attachment forwarding", () => {
	const root = "claude:composed-parent";
	const target = "a47914b49fa0609eb";
	const sibling = "a02484b49fa0609eb";
	const key = hash(target);
	const make = (recipient: string) =>
		cleanSubagentList(
			{
				items: [
					{
						id: `${root}/sub:${key}`,
						name: "Review code",
						state: "idle",
						parentMessageRecipient: recipient,
						canForwardAttachments: true,
					},
				],
			},
			"node",
			root,
		).items[0]!;
	expect(make(target).parentMessageRecipient).toBe(target);
	expect(make(target).canForwardAttachments).toBeUndefined();
	expect(make(sibling).parentMessageRecipient).toBeUndefined();
	expect(parentMessageRecipient(root, target, target)).toBeUndefined();
	expect(forParentBody(make(target), "Check the earlier result")).toContain(
		`Use SendMessage with the target Claude agent ID "${target}" as \`to\``,
	);
	expect(
		forParentBody(make(sibling), "Check the earlier result"),
	).not.toContain(sibling);
});
