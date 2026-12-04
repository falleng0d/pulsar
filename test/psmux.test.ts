import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	capture,
	isPane,
	killSession,
	newSession,
	paneOf,
	panePid,
	paneRoots,
	sendKeys,
} from "../src/tmux.ts";
import type { Agent } from "../src/types.ts";

/**
 * src/tmux.ts on Windows, where `tmux` is psmux: every session is its own
 * server and numbers its panes from %1, so Pulsar names a pane with its
 * session (`name:0.%1`). A private namespace (`-L`); skipped without psmux.
 */

const HAS_PSMUX = process.platform === "win32" && Boolean(Bun.which("tmux"));
const SOCKET = `pulsar-test-${process.pid}`;
const opts = { socket: SOCKET };
const dir = mkdtempSync(join(tmpdir(), "pulsar-psmux-"));

/** A pane program that appends each line it reads to `out`. */
const reader = (out: string) => [
	process.execPath,
	"-e",
	`const fs=require("fs");require("readline").createInterface({input:process.stdin}).on("line",(l)=>fs.appendFileSync(${JSON.stringify(out)},l+"\\n"));console.log("ready")`,
];

async function eventually(check: () => boolean, ms = 10_000) {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 100));
	}
}

const lines = (file: string) => {
	try {
		return readFileSync(file, "utf8").split("\n").slice(0, -1);
	} catch {
		return [];
	}
};

test("a pane id is tmux's own, or that id under its session and window", () => {
	expect(isPane("%12")).toBe(true);
	expect(isPane("pulsar-l1_a:0.%1")).toBe(true);
	// Nothing that could split a tmux command or name another target kind.
	for (const bad of ["a b:0.%1", "a:0.%1;x", "a:%1", "%", "12", "a:0.1"])
		expect(isPane(bad)).toBe(false);
});

afterAll(() => {
	if (HAS_PSMUX)
		try {
			execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" });
		} catch {}
	rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!HAS_PSMUX)("psmux", () => {
	test("two sessions' panes stay apart, by session, in every call", async () => {
		const outA = join(dir, "a.txt");
		const outB = join(dir, "b.txt");
		const a = await newSession("pa", dir, reader(outA), opts);
		const b = await newSession("pb", dir, reader(outB), opts);
		if (!a.ok || !b.ok) throw new Error("psmux did not start");
		// Both are %1 in their own server; the session tells them apart.
		expect(a.pane).toBe("pa:0.%1");
		expect(b.pane).toBe("pb:0.%1");
		expect(isPane(a.pane)).toBe(true);

		const pidA = await panePid(a.pane, opts);
		const pidB = await panePid(b.pane, opts);
		expect(pidA).toBeGreaterThan(0);
		expect(pidB).not.toBe(pidA);
		const roots = await paneRoots(opts);
		expect(roots.get(pidA!)).toBe(a.pane);
		expect(roots.get(pidB!)).toBe(b.pane);

		// The reader is listening once it printed "ready".
		const end = Date.now() + 10_000;
		while (!(await capture(a.pane, opts))?.includes("ready")) {
			if (Date.now() > end) throw new Error("the pane never got ready");
			await new Promise((r) => setTimeout(r, 100));
		}
		// Text goes in by a paste into the pane's own session, then Enter.
		expect(await sendKeys(a.pane, { text: "hello a" }, opts)).toEqual({
			ok: true,
		});
		expect(await sendKeys(a.pane, { keys: ["Enter"] }, opts)).toEqual({
			ok: true,
		});
		await eventually(() => lines(outA).length > 0);
		expect(lines(outA)).toEqual(["hello a"]);
		expect(lines(outB)).toEqual([]);

		// A pane whose root process changed is refused.
		expect(
			await sendKeys(a.pane, { keys: ["Enter"] }, { ...opts, rootPid: 1 }),
		).toMatchObject({ ok: false });

		expect(await killSession("pa", opts)).toEqual({ ok: true });
		expect(await killSession("pb", opts)).toEqual({ ok: true });
		expect(await panePid(a.pane, opts)).toBeNull();
	}, 60_000);

	test("a bare pane id names no pane for certain: found from the process tree instead", async () => {
		const agent = {
			id: "pi:s",
			harness: "pi",
			pid: null,
			meta: { tmux: "%1" },
		} as unknown as Agent;
		expect(await paneOf(agent, opts)).toBeNull();
	});
});
