import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	onPath,
	ownsShim,
	pathAdvice,
	pathHint,
	removeShim,
	shimPath,
	shimScript,
	shimTarget,
	writeShim,
} from "../src/setup/shim.ts";

const WINDOWS = process.platform === "win32";

const dirs: string[] = [];
const tmp = () => {
	const d = mkdtempSync(join(tmpdir(), "pulsar-shim-"));
	dirs.push(d);
	return d;
};
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** Runs the shim as a terminal would: a batch file through cmd.exe on Windows. */
function runShim(path: string, args: string[]): string {
	if (!WINDOWS) return execFileSync(path, args, { encoding: "utf8" });
	const line = [path, ...args].map((a) => `"${a}"`).join(" ");
	// cmd.exe takes the /c line as written: Node's own quoting would break it.
	return spawnSync(
		process.env.ComSpec ?? "cmd.exe",
		["/d", "/s", "/c", `"${line}"`],
		{
			encoding: "utf8",
			windowsVerbatimArguments: true,
		},
	).stdout;
}

describe("the pulsar command (shim)", () => {
	test("runs the stable copy with the given node, and round-trips odd paths", () => {
		const home = tmp();
		const cli = join(home, "it's here", "cli.js");
		mkdirSync(join(home, "it's here"));
		writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)))");
		writeShim(process.execPath, cli, home);
		const path = shimPath(home);
		expect(path.endsWith(WINDOWS ? "pulsar.cmd" : "pulsar")).toBe(true);
		// Windows has no execute bit: a .cmd file runs by its extension.
		if (!WINDOWS) expect(statSync(path).mode & 0o111).toBeTruthy();
		expect(shimTarget(path)).toEqual({ node: process.execPath, cli });
		const out = runShim(path, ["ls", "a b"]);
		expect(JSON.parse(out)).toEqual(["ls", "a b"]);
		// Idempotent, and removable.
		writeShim(process.execPath, cli, home);
		removeShim(path);
		expect(() => statSync(path)).toThrow();
	});

	test("never overwrites or removes a pulsar command it didn't write", () => {
		const home = tmp();
		const path = shimPath(home);
		mkdirSync(join(home, ".local", "bin"), { recursive: true });
		writeFileSync(path, "#!/bin/sh\necho mine\n");
		expect(ownsShim(path)).toBe(false);
		expect(() => writeShim(process.execPath, "/x/cli.js", home)).toThrow(
			/not Pulsar's/,
		);
		removeShim(path);
		expect(readFileSync(path, "utf8")).toContain("echo mine");
		expect(shimScript("/n", "/c", "linux")).toContain("exec '/n' '/c' \"$@\"");
		expect(shimScript("C:\\n\\node.exe", "C:\\c\\cli.js", "win32")).toBe(
			'@echo off\r\nrem # pulsar shim: written by `pulsar setup`\r\n"C:\\n\\node.exe" "C:\\c\\cli.js" %*\r\n',
		);
		expect(shimPath("/h", "win32").endsWith("pulsar.cmd")).toBe(true);
	});

	test("PATH check and the line to add per shell", () => {
		if (WINDOWS) {
			// Either slash, any case, a trailing backslash, a quoted entry.
			expect(
				onPath("C:\\h\\.local\\bin", 'C:\\Windows;"c:/H/.local/bin/"'),
			).toBe(true);
			expect(onPath("C:\\h\\.local\\bin", "C:\\Windows;C:\\tools")).toBe(false);
		} else {
			expect(onPath("/h/.local/bin", "/usr/bin:/h/.local/bin/")).toBe(true);
			expect(onPath("/h/.local/bin", "/usr/bin:/bin")).toBe(false);
		}
		expect(pathHint("/bin/zsh", "darwin")).toEqual({
			command: `echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc`,
			file: "~/.zshrc",
		});
		expect(pathHint("/bin/bash", "darwin").file).toBe("~/.bash_profile");
		expect(pathHint("/usr/bin/bash", "linux").file).toBe("~/.bashrc");
		expect(pathHint("/usr/bin/fish", "linux").command).toBe(
			"fish_add_path ~/.local/bin",
		);
		expect(pathHint("", "linux").file).toBe("~/.profile");
		// Windows: the user PATH in the registry, never setx (it cuts at 1024).
		const win = pathHint("", "win32");
		expect(win.file).toBe("your user PATH");
		expect(win.command).toContain("SetEnvironmentVariable('Path'");
		expect(win.command).not.toContain("setx");
	});

	test.skipIf(WINDOWS)(
		"a ~/.profile that adds ~/.local/bin at login: just log in again",
		() => {
			const home = tmp();
			expect(pathAdvice(home)).toContain("export PATH");
			writeFileSync(
				join(home, ".profile"),
				'if [ -d "$HOME/.local/bin" ] ; then\n    PATH="$HOME/.local/bin:$PATH"\nfi\n',
			);
			expect(pathAdvice(home)).toContain("new login shell");
		},
	);

	test.if(WINDOWS)("Windows: no login profile, the user PATH instead", () => {
		const home = tmp();
		writeFileSync(join(home, ".profile"), 'PATH="$HOME/.local/bin:$PATH"\n');
		expect(pathAdvice(home)).toContain("SetEnvironmentVariable");
	});
});
