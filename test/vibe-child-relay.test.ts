import { expect, test } from "bun:test";
import { cleanSubagentList } from "../src/federation/subagents.ts";
import { hash } from "../src/harnesses/acp-child-index.ts";
import { forParentBody } from "../src/service/subagents.ts";

test("equal display names use the Vibe owner's child ID and reserved path across the mesh", () => {
	const root = "mistral-vibe:private-root",
		alpha = `child-${"a".repeat(24)}`,
		beta = `child-${"b".repeat(24)}`;
	function source(id: string, path: string) {
		return {
			harness: "mistral-vibe",
			name: "Review",
			id: `${root}/sub:${hash(id)}`,
			parentId: root,
			state: "idle",
			parentMessageRecipient: id,
			parentMessagePath: path,
			messaging: { mode: "parent" },
		};
	}
	const a = source(alpha, "/root/alpha"),
		b = source(beta, "/root/beta");
	const rows = (items: unknown[]) =>
		cleanSubagentList({ items }, "home", root).items;
	const [first, second] = rows([a, b]);
	const text = 'Check "exact"\nlines';
	for (const [r, path] of [
		[first, "/root/alpha"],
		[second, "/root/beta"],
	] as const) {
		expect(r?.name).toBe("Review");
		expect(JSON.parse(forParentBody(r!, text).split("\n\n")[1]!)).toEqual({
			agent_path: path,
			message: text,
		});
		expect(r?.canStop).toBe(false);
	}
	for (const bad of [
		{ ...a, parentMessageRecipient: beta },
		{ ...a, parentMessagePath: "/root/../alpha" },
		{ ...a, parentMessagePath: "/root/.." },
		{ ...a, parentSubId: `${root}/sub:${hash(beta)}` },
		{ ...a, archived: true },
		{ ...a, parentMessagePath: undefined },
	]) {
		const [r] = rows([bad]);
		expect(r?.parentMessageRecipient).toBeUndefined();
		expect(r?.parentMessagePath).toBeUndefined();
	}
});
