import { expect, test } from "bun:test";
import { recordNames } from "../src/harnesses/claude.ts";

test("Claude's session record names its pane: exactly on tmux, by its bare id under psmux", () => {
	expect(recordNames("%17", "%17", "linux")).toBe(true);
	expect(recordNames("%17", "%18", "linux")).toBe(false);
	expect(recordNames(null, "%17", "darwin")).toBe(false);
	// psmux numbers each session's panes from %1; Pulsar keeps the session.
	expect(recordNames("%17", "work:3.%17", "win32")).toBe(true);
	expect(recordNames("%1", "work:3.%17", "win32")).toBe(false);
	expect(recordNames(null, "work:3.%17", "win32")).toBe(true);
});
