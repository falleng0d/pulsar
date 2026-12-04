import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pidAlive } from "../src/processes.ts";
import { removeTree, UNIX_FIXTURES, until } from "./helpers.ts";

test("a killed KAP bridge terminates its own private server", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pulsar-kap-crash-"));
	const binary = join(directory, UNIX_FIXTURES ? "kimi" : "kimi.cmd"),
		marker = join(directory, "stopped");
	const server = join(directory, "server.cjs");
	await writeFile(
		binary,
		UNIX_FIXTURES
			? `#!/bin/sh\nexec "${process.execPath}" "${server}" "$@"\n`
			: '@node "%dp0%\\server.cjs" %*\r\n',
	);
	if (UNIX_FIXTURES) await chmod(binary, 0o700);
	await writeFile(
		server,
		`
		const {writeFileSync}=require("node:fs");
		if (process.platform === "win32") setTimeout(() => process.exit(0), 12000);
		else process.once("SIGTERM",()=>{writeFileSync("stopped",String(process.pid));process.exit(0)});
		console.log(JSON.stringify({origin:"http://127.0.0.1:12345",token:"a-private-fixture-token",kimi_agent_protocol_version:"1.0.0"}));
		setInterval(()=>{},10000);
	`,
	);
	const moduleUrl = new URL(
		"../src/harnesses/kimi-kap-client.ts",
		import.meta.url,
	).href;
	const program = `import(${JSON.stringify(moduleUrl)}).then(async({KimiKapClient})=>{
		const c=await KimiKapClient.start(${JSON.stringify(binary)},process.cwd(),process.env);
		console.log(c.pid);await c.closed;
	});`;
	const bridge = spawn(process.execPath, ["-e", program], {
		cwd: directory,
		stdio: ["ignore", "pipe", "pipe"],
	});
	const closed = once(bridge, "close");
	let output = "";
	bridge.stdout.on("data", (data) => (output += data));
	try {
		await until(() => /^\d+\n$/.test(output), 6000);
		const pid = Number(output);
		assert.ok(pid > 1);
		if (!UNIX_FIXTURES) assert.ok(pidAlive(pid));
		bridge.kill("SIGKILL");
		await closed;
		if (UNIX_FIXTURES)
			await until(
				async () =>
					(await readFile(marker, "utf8").catch(() => "")) === output.trim(),
				6000,
			);
		else await until(() => !pidAlive(pid));
	} finally {
		bridge.kill();
		await closed;
		removeTree(directory);
	}
});
