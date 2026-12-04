import { afterAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileHolders } from "../src/open-files.ts";
import { foreignDiscoveryPids } from "../src/service/discovery-scope.ts";
import {
	expandWindowsVariables,
	parseRegPath,
	windowsUserPath,
} from "../src/win-command.ts";
import {
	lsofFields,
	windowsFileHolders,
	windowsOpenFiles,
	windowsPipeServers,
} from "../src/win-files.ts";
import { trimDirectory, windowsProcessCwd } from "../src/win-processes.ts";

describe("lsofFields", () => {
	test("writes the -F pfn form lsof parsers read", () => {
		expect(
			lsofFields(
				new Map([
					[
						12,
						[
							{ fd: "cwd", path: "C:\\work" },
							{ fd: "1", path: "C:\\log\\out.log" },
						],
					],
					[13, []],
				]),
			),
		).toBe("p12\nfcwd\nnC:\\work\nf1\nnC:\\log\\out.log\np13\n");
		expect(lsofFields(new Map())).toBe("");
	});
});

describe("working folder text", () => {
	test("drops the trailing backslash Windows keeps, except on a drive root", () => {
		expect(trimDirectory("C:\\Projects\\pulsar\\")).toBe(
			"C:\\Projects\\pulsar",
		);
		expect(trimDirectory("C:\\")).toBe("C:\\");
		expect(trimDirectory("\\\\server\\share\\dir\\")).toBe(
			"\\\\server\\share\\dir",
		);
	});
});

describe("the PATH a new terminal gets", () => {
	test("reads reg query's Path line", () => {
		const out = [
			"",
			"HKEY_CURRENT_USER\\Environment",
			"    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\tools",
			"",
		].join("\r\n");
		expect(parseRegPath(out)).toBe("%USERPROFILE%\\bin;C:\\tools");
		expect(parseRegPath("    Path    REG_SZ    C:\\a")).toBe("C:\\a");
		expect(parseRegPath("ERROR: The system was unable to find")).toBeNull();
	});

	test("expands %VARIABLES% without regard to case, and keeps unknown ones", () => {
		expect(
			expandWindowsVariables("%userprofile%\\bin;%NOPE%;%SystemRoot%", {
				USERPROFILE: "C:\\Users\\me",
				SystemRoot: "C:\\Windows",
			}),
		).toBe("C:\\Users\\me\\bin;%NOPE%;C:\\Windows");
	});
});

describe.skipIf(process.platform !== "win32")("on Windows", () => {
	const dir = mkdtempSync(join(tmpdir(), "pulsar-win-files-"));
	const children: ChildProcess[] = [];
	afterAll(async () => {
		// A running child holds its working folder: let it go before removing it.
		await Promise.all(
			children.map(
				(c) =>
					new Promise<void>((gone) => {
						if (c.exitCode !== null || c.signalCode !== null) return gone();
						c.once("exit", () => gone());
						c.kill();
					}),
			),
		);
		rmSync(dir, { recursive: true, force: true });
	});

	/** A process in `cwd` that holds `file` open until killed. */
	async function holder(file: string, cwd: string): Promise<number> {
		const child = spawn(
			process.execPath,
			[
				"-e",
				`require("fs").openSync(${JSON.stringify(file)}, "r"); console.log("ready"); setInterval(() => {}, 1e6)`,
			],
			{ cwd, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
		);
		children.push(child);
		await new Promise<void>((ready) =>
			child.stdout!.once("data", () => ready()),
		);
		return child.pid!;
	}

	test("a process's working folder, its open files, and a file's holders", async () => {
		const file = join(dir, "held.jsonl");
		writeFileSync(file, "{}\n");
		const pid = await holder(file, dir);
		const real = realpathSync.native(dir);

		expect(await windowsProcessCwd(pid)).toBe(real);
		expect(await windowsProcessCwd(0x7ffffff0)).toBeNull();

		const open = await windowsOpenFiles([pid]);
		const files = open?.get(pid) ?? [];
		expect(files[0]).toEqual({ fd: "cwd", path: real });
		expect(files.map((f) => f.path)).toContain(realpathSync.native(file));
		// The working folder's own handle is reported once, as "cwd".
		expect(files.filter((f) => f.path === real)).toHaveLength(1);

		const holders = await windowsFileHolders([file, join(dir, "gone.txt")]);
		expect(holders?.get(file)).toContain(pid);
		expect(holders?.get(join(dir, "gone.txt"))).toEqual([]);
		expect(await fileHolders(file)).toContain(pid);
	}, 30_000);

	test("a process under another daemon's pipe server is that daemon's, not ours", async () => {
		const name = `pulsar-${randomBytes(16).toString("hex")}`;
		// The stand-in daemon serves its pipe and starts a "harness" below it.
		const host = spawn(
			process.execPath,
			[
				"-e",
				`const {spawn}=require("child_process");require("net").createServer(s=>s.destroy()).listen(${JSON.stringify(`\\\\.\\pipe\\${name}`)},()=>{const c=spawn(process.execPath,["-e","setInterval(()=>{},1e6)"],{stdio:"ignore"});console.log(c.pid)});setInterval(()=>{},1e6)`,
			],
			{ stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
		);
		children.push(host);
		const harness = Number(
			await new Promise<string>((got) =>
				host.stdout!.once("data", (d) => got(String(d).trim())),
			),
		);
		try {
			expect((await windowsPipeServers([name]))?.get(name)).toBe(host.pid);
			const ours = join(dir, "bus.sock");
			const foreign = await foreignDiscoveryPids([harness, process.pid], ours);
			expect(foreign.has(harness)).toBe(true);
			expect(foreign.has(process.pid)).toBe(false);
		} finally {
			process.kill(harness);
		}
	}, 30_000);

	test("the registry PATH holds the system folder", async () => {
		const path = (await windowsUserPath())?.toLowerCase() ?? "";
		expect(path).toContain(
			(process.env.SystemRoot ?? "C:\\Windows").toLowerCase(),
		);
		expect(path).not.toContain("%systemroot%");
	});
});
