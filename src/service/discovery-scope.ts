import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { exec } from "../exec.ts";
import { ipcEndpoint } from "../ipc.ts";
import { processSnapshot, processStart } from "../processes.ts";

/** A listening Pulsar socket and its daemon lock tie an ancestor to a
 * particular instance. Ordinary terminal processes have no such ancestor. */
export async function foreignDiscoveryPids(pids: number[], socket: string) {
	const foreign = new Set<number>();
	if (!pids.length) return foreign;
	if (process.platform === "win32") return windowsForeignPids(pids, socket);
	// Ancestry needs no command lines or environment. Keep this independent
	// of the argv snapshot, which can lag a newly started harness.
	const snapshot = await exec("ps", ["-axo", "pid=,ppid="], {
		timeoutMs: 2500,
		maxBuffer: 2 * 1024 * 1024,
	});
	if (!snapshot.ok) return foreign;
	const table = new Map<number, number>();
	for (const line of snapshot.stdout.split("\n")) {
		const pair = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
		if (pair) table.set(Number(pair[1]), Number(pair[2]));
	}
	const chains = new Map<number, number[]>();
	const ancestors = new Set<number>();
	for (const pid of pids) {
		const parents: number[] = [];
		for (let p = pid; p > 1 && !parents.includes(p) && parents.length < 32; ) {
			parents.push(p);
			ancestors.add(p);
			p = table.get(p) ?? 0;
		}
		chains.set(pid, parents);
	}
	if (!ancestors.size || ancestors.size > 512) return foreign;
	const own = await lstat(socket).catch(() => null);
	if (!own?.isSocket()) return foreign;
	const sockets = await exec(
		"lsof",
		["-nP", "-w", "-a", "-p", [...ancestors].join(","), "-U", "-Fpn"],
		{ timeoutMs: 2500, maxBuffer: 512 * 1024 },
	);
	if (
		sockets.overflow ||
		sockets.timedOut ||
		(!sockets.ok && sockets.code !== 1)
	)
		return foreign;
	const owners = new Map<number, boolean>();
	let holder = 0;
	for (const field of sockets.stdout.split("\n")) {
		if (field.startsWith("p")) {
			holder = Number(field.slice(1));
			continue;
		}
		if (!ancestors.has(holder) || !field.startsWith("n/")) continue;
		const path = field.slice(1).replace(/ type=STREAM(?: \(LISTEN\))?$/, "");
		const name = basename(path);
		if (
			path !== socket &&
			name !== "bus.sock" &&
			!(
				basename(dirname(path)) === `pulsar-${process.getuid?.()}` &&
				/^[0-9a-f]{16}\.sock$/.test(name)
			)
		)
			continue;
		const lock = `${path}.lock`;
		try {
			const st = await lstat(lock);
			if (
				!st.isFile() ||
				st.uid !== process.getuid?.() ||
				st.mode & 0o077 ||
				st.size > 128
			)
				continue;
			const [pid, start] = (await readFile(lock, "utf8")).trimEnd().split("\n");
			if (
				!start ||
				Number(pid) !== holder ||
				(await processStart(holder, "background")) !== start
			)
				continue;
			const current = await lstat(path);
			if (current.isSocket())
				owners.set(
					holder,
					owners.get(holder) === true ||
						(current.ino === own.ino && current.dev === own.dev),
				);
		} catch {
			/* A closed or unreadable socket cannot prove ownership. */
		}
	}
	for (const [pid, parents] of chains) {
		const owner = parents.find((p) => owners.has(p));
		if (owner !== undefined && owners.get(owner) === false) foreign.add(pid);
	}
	return foreign;
}

/** Pipe servers by name, briefly: a daemon keeps its pipe for its life. */
const pipeServers = new Map<string, { pid: number | null; at: number }>();
const PIPE_SERVER_MS = 30_000;

/**
 * Windows: every daemon's endpoint is a named pipe `pulsar-<hash>` (ipc.ts).
 * An ancestor serving another daemon's pipe ties the process to that
 * instance; this daemon (it serves ours) ties it to this one. The nearest
 * of either up the tree decides, as the socket holders do on Unix.
 */
async function windowsForeignPids(pids: number[], socket: string) {
	const foreign = new Set<number>();
	const ours = basename(ipcEndpoint(socket)).toLowerCase();
	let names: string[];
	try {
		names = (await readdir("\\\\.\\pipe\\")).filter(
			(n) => /^pulsar-[0-9a-f]{32}$/i.test(n) && n.toLowerCase() !== ours,
		);
	} catch {
		return foreign;
	}
	if (!names.length) return foreign;
	const now = Date.now();
	const ask = names.filter((n) => {
		const hit = pipeServers.get(n);
		return !hit || now - hit.at >= PIPE_SERVER_MS;
	});
	if (ask.length) {
		const { windowsPipeServers } = await import("../win-files.ts");
		for (const [name, pid] of (await windowsPipeServers(ask)) ?? [])
			pipeServers.set(name, { pid, at: now });
	}
	if (pipeServers.size > 256)
		for (const name of pipeServers.keys())
			if (!names.includes(name)) pipeServers.delete(name);
	const hosts = new Set(
		names
			.map((n) => pipeServers.get(n)?.pid)
			.filter((p): p is number => !!p && p !== process.pid),
	);
	if (!hosts.size) return foreign;
	const table = await processSnapshot(2000, "background");
	for (const pid of pids) {
		for (
			let p = pid, hops = 0;
			p > 4 && hops < 32;
			p = table.get(p)?.ppid ?? 0, hops++
		) {
			if (p === process.pid) break;
			if (hosts.has(p)) {
				foreign.add(pid);
				break;
			}
		}
	}
	return foreign;
}
