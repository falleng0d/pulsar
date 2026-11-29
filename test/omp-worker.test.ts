import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DaemonClient } from "../src/client.ts";
import { PROTOCOL_VERSION } from "../src/types.ts";
import { registration, startDaemon } from "./helpers.ts";

test.skipIf(process.platform === "win32")(
	"shared OMP MCP workers cannot create a phantom session on reconnect",
	async () => {
		const { home, daemon, cleanup } = await startDaemon();
		const client = new DaemonClient();
		const binary = join(home, "omp");
		symlinkSync("/bin/sh", binary);
		writeFileSync(join(home, "__omp_worker_daemon"), "echo ready\nread line\n");
		const worker = spawn(binary, ["__omp_worker_daemon"], {
			cwd: home,
			stdio: "pipe",
		});
		try {
			await once(worker.stdout, "data");
			await client.connect(false);
			await expect(
				client.call("hello", {
					protocol: PROTOCOL_VERSION,
					registration: registration({
						pid: worker.pid!,
						sessionId: null,
						harness: "omp",
						role: "mcp",
					}),
				}),
			).rejects.toThrow("OMP worker has no session identity");
			expect(
				daemon.service.registry.get(`omp:pid:${worker.pid}`),
			).toBeUndefined();
			const missingPid = 2_000_000_000;
			const reconnect = new DaemonClient();
			try {
				await reconnect.connect(false);
				await expect(
					reconnect.call("hello", {
						protocol: PROTOCOL_VERSION,
						registration: registration({
							pid: missingPid,
							sessionId: null,
							harness: "omp",
							role: "mcp",
						}),
					}),
				).rejects.toThrow("Cannot verify the OMP process");
				expect(
					daemon.service.registry.get(`omp:pid:${missingPid}`),
				).toBeUndefined();
			} finally {
				reconnect.close();
			}
		} finally {
			worker.stdin.end();
			client.close();
			await daemon.stop();
			cleanup();
		}
	},
	15_000,
);
