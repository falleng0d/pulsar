import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	acceptPipeClient,
	ipcEndpoint,
	pipeKeyPath,
	proveToPipeDaemon,
	readPipeKey,
} from "../src/ipc.ts";
import { socketPath } from "../src/paths.ts";
import { type Frame, readFrames, writeFrame } from "../src/rpc.ts";
import { operator, restoreEnv, startDaemon } from "./helpers.ts";

describe("ipcEndpoint", () => {
	test("is the socket path itself outside Windows", () => {
		expect(ipcEndpoint("/home/me/.local/state/pulsar/bus.sock", "linux")).toBe(
			"/home/me/.local/state/pulsar/bus.sock",
		);
	});

	test("names one pipe per socket path on Windows, ignoring case", () => {
		const a = ipcEndpoint("C:\\Users\\Me\\state\\bus.sock", "win32");
		expect(a).toMatch(/^\\\\\.\\pipe\\pulsar-[0-9a-f]{32}$/);
		expect(ipcEndpoint("c:\\users\\me\\STATE\\bus.sock", "win32")).toBe(a);
		expect(ipcEndpoint("C:\\Users\\Other\\state\\bus.sock", "win32")).not.toBe(
			a,
		);
	});

	test.if(process.platform === "win32")(
		"a deep state folder keeps bus.sock: a pipe name is a hash, of any path length",
		() => {
			const saved = process.env.PULSAR_HOME;
			process.env.PULSAR_HOME = join(tmpdir(), "deep".repeat(40));
			try {
				expect(socketPath()).toBe(join(process.env.PULSAR_HOME, "bus.sock"));
			} finally {
				restoreEnv("PULSAR_HOME", saved);
			}
		},
	);
});

describe("pipe handshake", () => {
	let server: Server | null = null;
	const open: Socket[] = [];
	afterEach(() => {
		for (const s of open.splice(0)) s.destroy();
		server?.close();
		server = null;
	});

	/** A connected socket pair over loopback TCP: the handshake is transport-agnostic. */
	async function pair(): Promise<[daemon: Socket, client: Socket]> {
		const accepted = new Promise<Socket>((resolve) => {
			server = createServer(resolve);
		});
		await new Promise<void>((resolve) =>
			server!.listen(0, "127.0.0.1", resolve),
		);
		const { port } = server!.address() as { port: number };
		const client = connect(port, "127.0.0.1");
		const daemon = await accepted;
		open.push(daemon, client);
		return [daemon, client];
	}

	test("both sides pass with the same key, and frames that follow are not lost", async () => {
		const key = randomBytes(32);
		const [daemon, client] = await pair();
		const proving = proveToPipeDaemon(client, key);
		expect(await acceptPipeClient(daemon, key)).toBe(true);
		// The daemon may push right after its proof, in the same chunk.
		writeFrame(daemon, { event: "hello", data: 1 });
		expect(await proving).toBe(true);
		await new Promise((r) => setTimeout(r, 20));
		const got = await new Promise<Frame>((resolve) =>
			readFrames(client, resolve),
		);
		expect(got).toEqual({ event: "hello", data: 1 });
	});

	test("a client without the key is refused", async () => {
		const [daemon, client] = await pair();
		const [accepted, proven] = await Promise.all([
			// The transport closes a connection that failed its handshake.
			acceptPipeClient(daemon, randomBytes(32)).then((ok) => {
				if (!ok) daemon.destroy();
				return ok;
			}),
			proveToPipeDaemon(client, randomBytes(32)),
		]);
		expect(accepted).toBe(false);
		expect(proven).toBe(false);
	});

	test("a client refuses a listener that cannot prove the key", async () => {
		const key = randomBytes(32);
		const [daemon, client] = await pair();
		const seen: string[] = [];
		daemon.on("data", (d) => seen.push(String(d)));
		// A squatter sends a well-formed challenge, then echoes garbage as its proof.
		daemon.write(
			`${JSON.stringify({ pulsar: "auth", nonce: "0".repeat(32) })}\n`,
		);
		const proving = proveToPipeDaemon(client, key);
		await new Promise((r) => setTimeout(r, 20));
		daemon.write(`${JSON.stringify({ proof: "f".repeat(64) })}\n`);
		expect(await proving).toBe(false);
		// The client sent only its answer: no key, no request.
		const sent = seen.join("");
		expect(sent).not.toContain(key.toString("hex"));
		expect(sent.trim().split("\n")).toHaveLength(1);
	});

	test("a silent client is dropped after the timeout", async () => {
		const [daemon] = await pair();
		const started = Date.now();
		expect(await acceptPipeClient(daemon, randomBytes(32), 50)).toBe(false);
		expect(Date.now() - started).toBeLessThan(1000);
	});
});

describe.skipIf(process.platform !== "win32")("Windows daemon", () => {
	test("serves its pipe only to clients holding the key", async () => {
		const { daemon, home, cleanup } = await startDaemon();
		try {
			const path = `${home}\\bus.sock`;
			expect(await readPipeKey(path)).not.toBeNull();
			expect(pipeKeyPath(path)).toBe(`${path}.key`);

			const op = await operator();
			expect(Array.isArray(await op.call("list", { selector: "*" }))).toBe(
				true,
			);
			op.close();

			// A raw connection that skips the handshake gets the challenge only.
			const raw = connect(ipcEndpoint(path));
			const received: string[] = [];
			raw.on("data", (d) => received.push(String(d)));
			await new Promise((r) => raw.once("connect", r));
			raw.write(`${JSON.stringify({ id: 1, method: "list", params: {} })}\n`);
			await new Promise((r) => setTimeout(r, 200));
			raw.destroy();
			const lines = received.join("").trim().split("\n");
			expect(lines).toHaveLength(1);
			expect(JSON.parse(lines[0]!).pulsar).toBe("auth");
		} finally {
			await daemon.stop();
			cleanup();
		}
	});
});
