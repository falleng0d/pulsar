import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codexRpc, controlNeedsProxy } from "../src/harnesses/codex-rpc.ts";
import { restoreEnv } from "./helpers.ts";

test("only Node on Windows needs Codex's proxy to reach its socket", () => {
	expect(controlNeedsProxy("win32", false)).toBe(true);
	expect(controlNeedsProxy("win32", true)).toBe(false);
	expect(controlNeedsProxy("linux", false)).toBe(false);
	expect(controlNeedsProxy("darwin", false)).toBe(false);
});

/**
 * On Windows, Codex's control socket is a native AF_UNIX socket that Node
 * can't open; Pulsar talks to it through `codex app-server proxy --sock`,
 * which carries the same WebSocket bytes over stdio. The fake proxy here
 * answers the upgrade and each JSON-RPC call with the method it got and the
 * arguments it was started with.
 */
const FAKE_PROXY = String.raw`
let buf = Buffer.alloc(0);
let upgraded = false;
const send = (o) => {
	const data = Buffer.from(JSON.stringify(o));
	const head = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 0xff]);
	process.stdout.write(Buffer.concat([head, data]));
};
process.stdin.on("data", (chunk) => {
	buf = Buffer.concat([buf, chunk]);
	if (!upgraded) {
		const end = buf.indexOf("\r\n\r\n");
		if (end < 0) return;
		upgraded = true;
		buf = buf.subarray(end + 4);
		process.stdout.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
	}
	for (;;) {
		if (buf.length < 2) return;
		let n = buf[1] & 0x7f, off = 2;
		if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); off = 4; }
		if (buf.length < off + 4 + n) return;
		const mask = buf.subarray(off, off + 4);
		const body = Buffer.from(buf.subarray(off + 4, off + 4 + n).map((b, i) => b ^ mask[i % 4]));
		buf = buf.subarray(off + 4 + n);
		const msg = JSON.parse(body.toString());
		if ("id" in msg) send({ jsonrpc: "2.0", id: msg.id, result: { method: msg.method, argv: process.argv.slice(2) } });
	}
});
`;

describe.skipIf(process.platform !== "win32")(
	"Codex's control socket on Windows",
	() => {
		const dir = mkdtempSync(join(tmpdir(), "pulsar-codex-proxy-"));
		const savedPath = process.env.PATH;
		afterAll(() => {
			restoreEnv("PATH", savedPath);
			rmSync(dir, { recursive: true, force: true });
		});

		test("goes through `codex app-server proxy --sock`, one session per call list", async () => {
			writeFileSync(join(dir, "fake-codex.js"), FAKE_PROXY);
			// npm's launcher form: Pulsar runs the script under node directly.
			writeFileSync(
				join(dir, "codex.cmd"),
				'@"%_prog%" "%dp0%\\fake-codex.js" %*\r\n'.replace(
					"%_prog%",
					process.execPath,
				),
			);
			process.env.PATH = `${dir};${savedPath ?? ""}`;
			const socket = join(dir, "app-server-control.sock");
			const [list, read] = (await codexRpc(
				[
					["thread/list", { limit: 1 }],
					["thread/read", { threadId: "t" }],
				],
				{ socket, timeoutMs: 15_000, proxy: true },
			)) as Array<{ method: string; argv: string[] }>;
			expect(list).toEqual({
				method: "thread/list",
				argv: ["app-server", "proxy", "--sock", socket],
			});
			expect(read?.method).toBe("thread/read");
		}, 30_000);

		test("a proxy that can't start is a failed call, not a hang", async () => {
			process.env.PATH = join(dir, "nothing-here");
			await codexRpc([["thread/list", {}]], {
				socket: join(dir, "x.sock"),
				timeoutMs: 5000,
				proxy: true,
			}).then(
				() => {
					throw new Error("expected a failure");
				},
				(error: Error) => expect(error.message).toBeTruthy(),
			);
		}, 15_000);
	},
);
