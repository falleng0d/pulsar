import { describe, expect, test } from "bun:test";
import { processStart, processTable } from "../src/processes.ts";
import {
	parsePowershellTable,
	scopeToTree,
	splitWindowsCommandLine,
	windowsArgs,
	windowsProcesses,
	windowsProcessStart,
} from "../src/win-processes.ts";

describe("splitWindowsCommandLine", () => {
	test("follows CommandLineToArgvW", () => {
		expect(
			splitWindowsCommandLine(
				'"C:\\Program Files\\nodejs\\node.exe" cli.js "a b" c\\d',
			),
		).toEqual(["C:\\Program Files\\nodejs\\node.exe", "cli.js", "a b", "c\\d"]);
		// Backslashes before a quote: 2n give n and a toggle, 2n+1 give n and a quote.
		expect(splitWindowsCommandLine('x a\\\\"b c" d\\"e')).toEqual([
			"x",
			"a\\b c",
			'd"e',
		]);
		// The program name takes no escapes and ends at its closing quote.
		expect(splitWindowsCommandLine('"C:\\dir\\"tail')).toEqual([
			"C:\\dir\\",
			"tail",
		]);
		expect(splitWindowsCommandLine('x "say ""hi"""')).toEqual([
			"x",
			'say "hi"',
		]);
		expect(splitWindowsCommandLine("   ")).toEqual([]);
	});
});

describe("windowsArgs", () => {
	test("gives the program as its first word, with its basename the command", () => {
		expect(
			windowsArgs(
				"C:\\Users\\me\\.local\\bin\\claude.EXE --resume 5901f508-0308-4dab-91a3-d16818cb567e",
			),
		).toBe(
			"C:/Users/me/.local/bin/claude --resume 5901f508-0308-4dab-91a3-d16818cb567e",
		);
		expect(
			windowsArgs(
				'"C:\\Program Files\\OpenCode\\opencode.exe" serve --port 0 --service',
			),
		).toBe("C:/Program%20Files/OpenCode/opencode serve --port 0 --service");
		expect(windowsArgs('"node"   "C:\\x\\cli.js" mcp')).toBe(
			"node C:/x/cli.js mcp",
		);
		expect(windowsArgs("svchost.exe")).toBe("svchost");
	});
});

describe("parsePowershellTable", () => {
	test("reads tab-separated rows, with any tab in the command line still separating arguments", () => {
		const rows = parsePowershellTable(
			[
				"",
				"4\t0\t\t\tSystem",
				"120\t4\t13440807992825\tC:\\a\\b.exe\tC:\\a\\b.exe --x\ty",
				"junk",
			].join("\r\n"),
		);
		expect(rows).toEqual([
			{ pid: 4, ppid: 0, args: "System", exe: null, startMs: null },
			{
				pid: 120,
				ppid: 4,
				args: "C:/a/b --x y",
				exe: "C:\\a\\b.exe",
				startMs: 13440807992825,
			},
		]);
	});
});

describe("scopeToTree", () => {
	test("keeps the root and what it started; not its ancestors or anything beside them", () => {
		const row = (pid: number, ppid: number) => ({
			pid,
			ppid,
			args: String(pid),
			exe: null,
			startMs: null,
		});
		const rows = [
			row(1, 0), // the operator's OpenCode service, which ran the tests
			row(2, 1), // the test runner's shell
			row(3, 2), // the root (a test process)
			row(4, 3), // a daemon it started
			row(5, 4), // that daemon's child
			row(6, 1), // another agent of the same service
			row(7, 6), // its child
			row(8, 8), // a process naming itself as parent
		];
		expect(scopeToTree(rows, 3).map((r) => r.pid)).toEqual([3, 4, 5]);
		expect(scopeToTree(rows, 99)).toEqual([]);
	});
});

describe.skipIf(process.platform !== "win32")("on Windows", () => {
	test("under the tests, the table holds only this test's own tree", async () => {
		expect(process.env.PULSAR_TEST_PROCESS_ROOT).toBe(String(process.pid));
		const table = await processTable();
		expect(table.has(process.pid)).toBe(true);
		expect(table.has(process.ppid)).toBe(false);
		expect(table.has(4)).toBe(false);
	});

	test("the process table lists this process under its parent", async () => {
		const table = await processTable();
		const me = table.get(process.pid);
		expect(me).toBeDefined();
		expect(me!.ppid).toBe(process.ppid);
		expect(me!.args).not.toContain("\\");
		expect(me!.exe?.toLowerCase()).toBe(process.execPath.toLowerCase());
	});

	test("both backends agree, so a lock one wrote reads the same in the other", async () => {
		const [ffi, ps] = await Promise.all([
			windowsProcesses("user", "ffi"),
			windowsProcesses("user", "powershell"),
		]);
		const a = ffi?.find((r) => r.pid === process.pid);
		const b = ps?.find((r) => r.pid === process.pid);
		expect(a?.startMs).not.toBeNull();
		expect(a?.startMs).toBe(b!.startMs);
		expect(a?.ppid).toBe(b!.ppid);
		expect(await processStart(process.pid)).toBe(String(a!.startMs));
		expect(await windowsProcessStart(process.pid)).toBe(String(a!.startMs));
	}, 30_000);

	test("an unknown pid has no start time", async () => {
		expect(await processStart(0x7ffffff0)).toBeNull();
	}, 30_000);
});
