import { expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startDaemon, UNIX_FIXTURES } from "./helpers.ts";

test.each(["kimi", "kilo"])(
	"managed %s never shares an unscoped root identity",
	async (harness) => {
		const { home, daemon, cleanup } = await startDaemon();
		const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
		const identity = join(home, "old-bridge.json");
		const provider = join(home, UNIX_FIXTURES ? harness : `${harness}.cmd`);
		const fixture = join(home, "provider.ts");
		try {
			await writeFile(
				identity,
				JSON.stringify({
					pid: process.pid,
					harness,
					sessionId: "session_fixture",
					meta: { acp: "1" },
				}),
			);
			await writeFile(
				provider,
				UNIX_FIXTURES
					? `#!/bin/sh\nexec "${process.execPath}" "${fixture}"\n`
					: `@"${process.execPath}" "${fixture}"\r\n`,
			);
			if (UNIX_FIXTURES) await chmod(provider, 0o700);
			await writeFile(
				fixture,
				`
import {createInterface} from "node:readline";
import {writeFileSync} from "node:fs";
const cli=${JSON.stringify(cli)};
const shell = Bun.spawnSync([process.execPath,cli,"list","--json"]);
writeFileSync(${JSON.stringify(join(home, "shell"))},shell.stderr);
for await(const line of createInterface({input:process.stdin})){
 const m=JSON.parse(line);
 if(m.method==="initialize") console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result:{protocolVersion:1,agentCapabilities:{}}}));
 if(m.method==="session/new"){
  writeFileSync(${JSON.stringify(join(home, "mcp"))},JSON.stringify(m.params.mcpServers));
  process.exit(0);
 }
}
`,
			);
			const env: NodeJS.ProcessEnv = {
				...process.env,
				PATH: UNIX_FIXTURES ? `${home}${delimiter}${process.env.PATH}` : home,
				PULSAR_ACP_IDENTITY: identity,
				KILO_PURE: "1",
			};
			// Bun.spawn can forward both "path" and "PATH" on Windows.
			if (!UNIX_FIXTURES)
				for (const key of Object.keys(env))
					if (key !== "PATH" && key.toUpperCase() === "PATH") delete env[key];
			const bridge = Bun.spawn([process.execPath, cli, "acp", harness], {
				cwd: home,
				env,
				stdin: "pipe",
				stdout: "ignore",
				stderr: "pipe",
			});
			await bridge.exited;
			const output = await new Response(bridge.stderr).text();
			expect(await Bun.file(join(home, "shell")).exists(), output).toBeTrue();
			expect(await Bun.file(join(home, "shell")).text()).toContain(
				"did not identify the conversation",
			);
			expect(await Bun.file(join(home, "mcp")).json()).toEqual([]);
			const stale = Bun.spawn([process.execPath, cli, "list", "--json"], {
				cwd: home,
				env,
				stdout: "ignore",
				stderr: "pipe",
			});
			expect(await stale.exited).not.toBe(0);
			expect(await new Response(stale.stderr).text()).toContain(
				"did not identify the invoking conversation",
			);
		} finally {
			await daemon.stop();
			cleanup();
		}
	},
);
