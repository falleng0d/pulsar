import { mkdir, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join } from "node:path";
import { bundledCliEntry } from "../client.ts";
import { exec } from "../exec.ts";
import { openNoFollow } from "../no-follow.ts";
import { acpTranscriptPath } from "./acp-transcript.ts";
import { KIMI_SESSION } from "./kimi-state.ts";

/** Only the stock Kimi invocations qualified against the KAP owner can switch.
 * A supplied ACP command or any already-opened session retains its owner. */
export async function newKimiKapOwner(
	command: readonly string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
) {
	const [binary, arg] = command;
	if (
		!binary ||
		stockName(binary) !== "kimi" ||
		command.length !== 2 ||
		arg !== "acp"
	)
		return false;
	// Resolved as every launch is: npm's kimi.cmd, a kimi.exe from PATHEXT.
	const r = await exec(binary, ["--version"], {
		cwd,
		env,
		timeoutMs: 3000,
		maxBuffer: 4096,
		lane: "user",
	});
	return r.ok && r.stdout.trim() === "2.8.1";
}

/** A command's name as typed: its basename, on Windows without a PATHEXT extension. */
function stockName(binary: string): string {
	const name = basename(binary.replace(/\\/g, "/"));
	return process.platform === "win32"
		? name.replace(/\.(exe|cmd|bat|com)$/i, "")
		: name;
}

/** Child shells may have a different global Pulsar version. Expose this
 * owner's executable in its private environment without changing any install. */
export async function kimiKapPath(
	directory: string,
	original: string | undefined,
) {
	const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
	const cli = await bundledCliEntry();
	await writeFile(
		join(directory, "pulsar"),
		`#!/bin/sh\nexec ${quote(process.execPath)} ${quote(cli)} "$@"\n`,
		{ flag: "wx", mode: 0o700 },
	);
	// cmd.exe and PowerShell find `pulsar` as `pulsar.cmd` (Git Bash uses the script above).
	if (process.platform === "win32")
		await writeFile(
			join(directory, "pulsar.cmd"),
			`@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`,
			{ flag: "wx" },
		);
	return original ? `${directory}${delimiter}${original}` : directory;
}

const path = (id: string) => `${acpTranscriptPath("kimi", id)}.kap`;
export async function markKimiKapOwner(id: string) {
	if (!KIMI_SESSION.test(id)) throw new Error("Invalid Kimi session owner");
	await mkdir(dirname(path(id)), { recursive: true, mode: 0o700 });
	await writeFile(path(id), id, { mode: 0o600, flag: "wx" });
}
export async function isKimiKapOwner(id: string) {
	if (!KIMI_SESSION.test(id)) return false;
	const fd = await openNoFollow(path(id)).catch((e: NodeJS.ErrnoException) => {
		if (e.code === "ENOENT") return null;
		throw e;
	});
	if (!fd) return false;
	try {
		const stat = await fd.stat();
		if (
			!stat.isFile() ||
			stat.size !== id.length ||
			(await fd.readFile("utf8")) !== id
		)
			throw new Error("Invalid saved Kimi transport owner");
		return true;
	} finally {
		await fd.close();
	}
}
