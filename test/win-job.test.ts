import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { pidAlive } from "../src/processes.ts";
import { until } from "./helpers.ts";

/**
 * A child Pulsar owns (an ACP provider) ends with the process that owns it
 * on Windows, however that process ends: TerminateProcess runs no handler,
 * so without a kill-on-close job the provider would be left running.
 */
const OWNER = String.raw`
const { spawn } = require("node:child_process");
const { ownChild, preloadJobs } = require(process.argv[1]);
preloadJobs().then(() => {
	const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], { stdio: "ignore", windowsHide: true });
	ownChild(child);
	console.log(child.pid);
	setInterval(() => {}, 1e6);
});
`;

describe.skipIf(process.platform !== "win32")(
	"owned children on Windows",
	() => {
		test("end when their owner is ended outright", async () => {
			const owner = spawn(
				process.execPath,
				["-e", OWNER, "--", require.resolve("../src/win-job.ts")],
				{ stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
			);
			const pid = Number(
				await new Promise<string>((got) =>
					owner.stdout!.once("data", (d) => got(String(d).trim())),
				),
			);
			expect(pidAlive(pid)).toBe(true);
			// TerminateProcess: no exit handler of the owner runs.
			owner.kill("SIGKILL");
			await until(() => !pidAlive(pid), 5000);
			expect(pidAlive(pid)).toBe(false);
		}, 15_000);
	},
);
