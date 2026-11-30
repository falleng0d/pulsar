import { realpath } from "node:fs/promises";
import { exec } from "../exec.ts";
import type { Agent } from "../types.ts";
import { headAsync, tailAsync } from "../util.ts";
import {
	ANTIGRAVITY_SESSION_ID,
	antigravityConversations,
	antigravityFiles,
} from "./antigravity-ident.ts";

const source = /^I\d{4} \d{2}:\d{2}:\d{2}\.\d+\s+\d+ ([\w.]+):\d+\] (.*)$/;
export function antigravityModeFromLog(
	tail: string,
	session: string,
	pid: number,
) {
	let mode: string | null = null;
	let active: string | null = null;
	let ownsLog = false;
	for (const line of tail.split("\n").slice(0, -1)) {
		const match = source.exec(line);
		if (!match) continue;
		const [, file, text] = match;
		if (
			file === "server.go" &&
			text?.startsWith("Starting language server process with pid ")
		) {
			if (
				ownsLog ||
				text !== `Starting language server process with pid ${pid}`
			)
				return null;
			ownsLog = true;
		}
		if (
			file === "server.go" &&
			text?.startsWith("Starting conversation update stream for ")
		) {
			const id = text.slice("Starting conversation update stream for ".length);
			if (active && active !== id) mode = null;
			active = id;
		}
		if (file !== "manager.go") continue;
		if (text === "auto mode is unavailable, falling back to default")
			mode = "default";
		else if (text?.startsWith("SetCycleMode called: ")) {
			const value = text.slice("SetCycleMode called: ".length);
			mode = ["accept-edits", "plan", ""].includes(value)
				? value || "default"
				: null;
		}
	}
	return ownsLog && active === session ? mode : null;
}

/** Native launch flags and settings are preferences; this is the running CLI's own record. */
export async function recordedAntigravityMode(
	agent: Agent,
): Promise<string | null> {
	const { pid, sessionId } = agent;
	if (
		!pid ||
		!sessionId ||
		!ANTIGRAVITY_SESSION_ID.test(sessionId) ||
		agent.meta.acp === "1" ||
		agent.meta.subagentOf ||
		agent.status === "gone"
	)
		return null;
	const directory = await realpath(antigravityConversations()).catch(
		() => null,
	);
	if (!directory) return null;
	const opts = { lane: "user" as const, timeoutMs: 3000 };
	const fds = await exec(
		"lsof",
		["-n", "-P", "-w", "-Ffn", "-p", String(pid)],
		opts,
	);
	if (!fds.ok) return null;
	const { presence, log } = antigravityFiles(fds.stdout, directory);
	if (presence.length !== 1 || presence[0] !== sessionId || !log) return null;
	// Log names have second precision. Two sessions launched together can share a file.
	const owners = await exec("lsof", ["-n", "-P", "-w", "-t", log], opts);
	if (!owners.ok || owners.stdout.trim() !== String(pid)) return null;
	const [head, tail] = await Promise.all([
		headAsync(log, 512),
		tailAsync(log, 512 * 1024),
	]).catch(() => ["", ""]);
	const startup = head?.split("\n")[0] ?? "";
	if (!startup.endsWith(`] Starting language server process with pid ${pid}`))
		return null;
	const text = tail?.startsWith(startup)
		? tail
		: `${startup}\n${(tail ?? "").split("\n").slice(1).join("\n")}`;
	return antigravityModeFromLog(text, sessionId, pid);
}
