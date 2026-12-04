import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliCommand, runCli } from "../src/setup/files.ts";
import { batchCommand, npmLauncherScript } from "../src/win-command.ts";

/** What npm's cmd-shim writes for a package's bin (abridged). */
const npmShim = (script: string) =>
	[
		"@ECHO off",
		"GOTO start",
		":find_dp0",
		"SET dp0=%~dp0",
		"EXIT /b",
		":start",
		"SETLOCAL",
		"CALL :find_dp0",
		"",
		'IF EXIST "%dp0%\\node.exe" (',
		'  SET "_prog=%dp0%\\node.exe"',
		") ELSE (",
		'  SET "_prog=node"',
		"  SET PATHEXT=%PATHEXT:;.JS;=;%",
		")",
		"",
		`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${script}" %*`,
		"",
	].join("\r\n");

describe("npm launchers", () => {
	test("name the script they run, and whether node runs it", () => {
		expect(
			npmLauncherScript(
				"C:\\npm\\tool.cmd",
				npmShim("node_modules\\tool\\cli.js"),
			),
		).toEqual({
			target: "C:\\npm\\node_modules\\tool\\cli.js",
			node: true,
		});
		expect(
			npmLauncherScript("C:\\npm\\tool.cmd", '@"%dp0%\\tool.exe" %*\r\n'),
		).toEqual({ target: "C:\\npm\\tool.exe", node: false });
		expect(npmLauncherScript("C:\\x\\run.bat", "@echo hi\r\n")).toBeNull();
	});

	test("any other batch file runs through cmd.exe, escaped for it", () => {
		expect(
			batchCommand("C:\\x\\run.bat", ["a b", "x&y"], { ComSpec: "cmd.exe" }),
		).toEqual({
			file: "cmd.exe",
			args: ["/d", "/s", "/c", '"C:\\x\\run.bat ^"a^ b^" ^"x^&y^""'],
			windowsVerbatimArguments: true,
		});
	});
});

describe.skipIf(process.platform !== "win32")(
	"setup's CLI calls on Windows",
	() => {
		const dir = mkdtempSync(join(tmpdir(), "pulsar-win-cli-"));
		afterAll(() => rmSync(dir, { recursive: true, force: true }));
		const env = { ...process.env, PATH: `${dir};${process.env.PATH ?? ""}` };
		const echo = "console.log(JSON.stringify(process.argv.slice(2)))";

		test("an npm launcher runs its script under node, arguments intact", () => {
			writeFileSync(join(dir, "echo-npm.js"), echo);
			writeFileSync(join(dir, "echo-npm.cmd"), npmShim("echo-npm.js"));
			const command = cliCommand("echo-npm", ["mcp", "add-json"], env);
			expect(command.args.at(0)).toBe(join(dir, "echo-npm.js"));
			const json = '{"command":"node","args":["a b","c\\"d"]}';
			expect(JSON.parse(runCli("echo-npm", ["mcp", json], env))).toEqual([
				"mcp",
				json,
			]);
		});

		test("another batch file runs through cmd.exe", () => {
			writeFileSync(join(dir, "echo-js.js"), echo);
			writeFileSync(
				join(dir, "echo-bat.cmd"),
				`@"${process.execPath}" "%~dp0echo-js.js" %*\r\n`,
			);
			expect(cliCommand("echo-bat", [], env).windowsVerbatimArguments).toBe(
				true,
			);
			expect(JSON.parse(runCli("echo-bat", ["install", "a b"], env))).toEqual([
				"install",
				"a b",
			]);
		});

		test("a failing command throws with what it said", () => {
			writeFileSync(
				join(dir, "fails.js"),
				"console.error('nope'); process.exit(3)",
			);
			writeFileSync(join(dir, "fails.cmd"), npmShim("fails.js"));
			expect(() => runCli("fails", [], env)).toThrow(/exit 3.*nope/);
		});
	},
);
