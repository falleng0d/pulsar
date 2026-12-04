import { exec, type Lane } from "./exec.ts";
import { handle, INVALID_HANDLE, windowsFfi } from "./win-ffi.ts";

/**
 * Open files on Windows, where there is no `lsof`.
 *
 * `windowsFileHolders` asks the kernel which processes have a file open
 * (FileProcessIdsUsingFileInformation): one query per file, in process.
 *
 * `windowsOpenFiles` lists the files a process has open by walking the
 * system handle table. Naming a handle can block for as long as another
 * thread waits on synchronous I/O on it, so the walk runs in a short-lived
 * child of this runtime under a timeout, never in the daemon itself.
 */

/** One open file, as `lsof -F fn` reports it. */
export interface OpenFile {
	/** "cwd"; "0", "1" or "2" for the standard handles; else the handle value. */
	fd: string;
	path: string;
}

/**
 * Run with `-e` by `process.execPath` (Node 26 or Bun). Reads the process ids
 * from PULSAR_OPEN_FILES_PIDS and prints `{ "<pid>": [[fd, path], ...] }`, or
 * `null` without FFI. Plain JavaScript in a string: it must not depend on how
 * Pulsar was bundled.
 */
export const OPEN_FILES_SCRIPT = String.raw`
"use strict";
let out = null;
try {
	const pids = String(process.env.PULSAR_OPEN_FILES_PIDS || "").split(",").map(Number)
		.filter((n) => Number.isSafeInteger(n) && n > 4);
	const bun = !!process.versions.bun;
	const ffi = bun ? require("bun:ffi") : process.getBuiltinModule("node:ffi");
	const types = bun
		? { u32: "u32", i32: "i32", u64: "u64", ptr: "ptr" }
		: { u32: "uint32", i32: "int32", u64: "uint64", ptr: "buffer" };
	const bind = (dll, defs) => {
		const d = {};
		for (const name of Object.keys(defs)) {
			const [args, ret] = defs[name];
			d[name] = bun
				? { args: args.map((t) => types[t]), returns: types[ret] }
				: { arguments: args.map((t) => types[t]), return: types[ret] };
		}
		const lib = ffi.dlopen(dll, d);
		return bun ? lib.symbols : lib.functions;
	};
	const k = bind("kernel32.dll", {
		OpenProcess: [["u32", "i32", "u32"], "u64"],
		DuplicateHandle: [["u64", "u64", "u64", "ptr", "u32", "i32", "u32"], "i32"],
		GetFileType: [["u64"], "u32"],
		GetFinalPathNameByHandleW: [["u64", "ptr", "u32", "u32"], "u32"],
		ReadProcessMemory: [["u64", "u64", "ptr", "u64", "ptr"], "i32"],
		CloseHandle: [["u64"], "i32"],
	});
	const nt = bind("ntdll.dll", {
		NtQuerySystemInformation: [["i32", "ptr", "u32", "ptr"], "i32"],
		NtQueryInformationProcess: [["u64", "i32", "ptr", "u32", "ptr"], "i32"],
	});
	const big = (v) => (typeof v === "bigint" ? v : BigInt(v));
	const SELF = 0xffffffffffffffffn;
	const FILE_TYPE_DISK = 1;
	const scratch = Buffer.alloc(8);
	const read = (h, address, size) => {
		if (!address) return null;
		const b = Buffer.alloc(size);
		return k.ReadProcessMemory(h, address, b, BigInt(size), scratch) ? b : null;
	};
	// PEB.ProcessParameters: standard handles at 0x20/0x28/0x30, CurrentDirectory
	// at 0x38 (DosPath, then the folder's handle at 0x48).
	const parameters = (h) => {
		const info = Buffer.alloc(48);
		if ((nt.NtQueryInformationProcess(h, 0, info, 48, scratch) | 0) !== 0) return null;
		const peb = read(h, info.readBigUInt64LE(8) + 0x20n, 8);
		const block = peb && read(h, peb.readBigUInt64LE(0), 0x50);
		if (!block) return null;
		const std = [0x20, 0x28, 0x30].map((o) => block.readBigUInt64LE(o));
		const length = block.readUInt16LE(0x38);
		const text = length && length % 2 === 0 ? read(h, block.readBigUInt64LE(0x40), length) : null;
		let cwd = text ? text.toString("utf16le") : null;
		if (cwd && !/^[A-Za-z]:\\$/.test(cwd)) cwd = cwd.replace(/(?<=.)\\+$/, "");
		return { std, cwd, cwdHandle: block.readBigUInt64LE(0x48) };
	};
	// Every handle in the system: SYSTEM_HANDLE_INFORMATION_EX, 40-byte entries after a 16-byte header.
	let table = null;
	for (let size = 1 << 22, tries = 0; !table && tries < 8; tries++) {
		const b = Buffer.alloc(size);
		const needed = Buffer.alloc(4);
		const status = nt.NtQuerySystemInformation(64, b, size, needed) | 0;
		if (status === 0) table = b;
		else if (status === -1073741820) size = Math.max(size * 2, needed.readUInt32LE(0) + (1 << 20));
		else throw new Error("handle table: " + status);
	}
	if (!table) throw new Error("handle table too large");
	const count = Math.min(Number(table.readBigUInt64LE(0)), Math.floor((table.length - 16) / 40));
	const entry = (i) => {
		const o = 16 + i * 40;
		return { pid: Number(table.readBigUInt64LE(o + 8)), value: table.readBigUInt64LE(o + 16), type: table.readUInt16LE(o + 30) };
	};
	// The File object type's index: the type of a handle this process holds on a disk file.
	const fs = require("fs");
	// sync-ok: this script runs in its own short-lived child, never the daemon.
	const held = fs.openSync(process.execPath, "r");
	let fileType = -1;
	for (let i = 0; i < count && fileType < 0; i++) {
		const e = entry(i);
		if (e.pid === process.pid && k.GetFileType(e.value) === FILE_TYPE_DISK) fileType = e.type;
	}
	fs.closeSync(held); // sync-ok: as above, in the child
	if (fileType < 0) throw new Error("no file type");
	out = {};
	const procs = new Map();
	for (const pid of pids) {
		// PROCESS_DUP_HANDLE | PROCESS_QUERY_LIMITED_INFORMATION, with PROCESS_VM_READ when allowed.
		let h = big(k.OpenProcess(0x1050, 0, pid));
		const readable = !!h;
		if (!h) h = big(k.OpenProcess(0x1040, 0, pid));
		if (!h) continue;
		const p = (readable && parameters(h)) || { std: [], cwd: null, cwdHandle: 0n };
		const files = p.cwd ? [["cwd", p.cwd]] : [];
		out[pid] = files;
		procs.set(pid, { h, std: p.std, cwdHandle: p.cwd ? p.cwdHandle : 0n, files });
	}
	const name = Buffer.alloc(2 * 32768);
	const dup = Buffer.alloc(8);
	for (let i = 0; i < count; i++) {
		const e = entry(i);
		const p = procs.get(e.pid);
		// The working folder's handle is already reported as "cwd".
		if (!p || e.type !== fileType || e.value === p.cwdHandle) continue;
		if (!k.DuplicateHandle(p.h, e.value, SELF, dup, 0, 0, 2)) continue;
		const d = dup.readBigUInt64LE(0);
		try {
			if (k.GetFileType(d) !== FILE_TYPE_DISK) continue;
			const n = k.GetFinalPathNameByHandleW(d, name, 32768, 0);
			if (!n || n >= 32768) continue;
			let path = name.toString("utf16le", 0, n * 2);
			if (path.startsWith("\\\\?\\UNC\\")) path = "\\\\" + path.slice(8);
			else if (path.startsWith("\\\\?\\")) path = path.slice(4);
			const fds = [];
			p.std.forEach((s, fd) => { if (s === e.value) fds.push(String(fd)); });
			if (!fds.length) fds.push(String(e.value));
			for (const fd of fds) p.files.push([fd, path]);
		} finally {
			k.CloseHandle(d);
		}
	}
	for (const p of procs.values()) k.CloseHandle(p.h);
} catch {
	out = null;
}
process.stdout.write(JSON.stringify(out));
`;

/**
 * The files each process has open, by pid (missing: the process could not be
 * opened), or null when the handle table could not be read.
 */
export async function windowsOpenFiles(
	pids: readonly number[],
	opts: { lane?: Lane; timeoutMs?: number } = {},
): Promise<Map<number, OpenFile[]> | null> {
	const wanted = [...new Set(pids)]
		.filter((pid) => Number.isSafeInteger(pid) && pid > 4)
		.slice(0, 256);
	if (!wanted.length) return new Map();
	const bun = !!process.versions.bun;
	const r = await exec(
		process.execPath,
		[...(bun ? [] : ["--no-warnings"]), "-e", OPEN_FILES_SCRIPT],
		{
			timeoutMs: opts.timeoutMs ?? 5000,
			maxBuffer: 16 * 1024 * 1024,
			lane: opts.lane ?? "background",
			env: {
				...process.env,
				PULSAR_OPEN_FILES_PIDS: wanted.join(","),
				// A compiled Bun executable runs `-e` only as plain Bun.
				...(bun ? { BUN_BE_BUN: "1" } : {}),
			},
		},
	);
	if (!r.ok) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(r.stdout);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const result = new Map<number, OpenFile[]>();
	for (const [pid, rows] of Object.entries(parsed)) {
		if (!Array.isArray(rows)) continue;
		result.set(
			Number(pid),
			rows.flatMap((row) =>
				Array.isArray(row) &&
				typeof row[0] === "string" &&
				typeof row[1] === "string"
					? [{ fd: row[0], path: row[1] }]
					: [],
			),
		);
	}
	return result;
}

/**
 * `windowsOpenFiles` in `lsof -F pfn` form (`p<pid>`, then `f<fd>` and
 * `n<path>` per file), for parsers written against lsof.
 */
export function lsofFields(files: Map<number, OpenFile[]>): string {
	const lines: string[] = [];
	for (const [pid, rows] of files) {
		lines.push(`p${pid}`);
		for (const { fd, path } of rows) lines.push(`f${fd}`, `n${path}`);
	}
	return lines.length ? `${lines.join("\n")}\n` : "";
}

const FILE_READ_ATTRIBUTES = 0x80;
const FILE_SHARE_ALL = 0x7;
const OPEN_EXISTING = 3;
const FILE_FLAG_BACKUP_SEMANTICS = 0x0200_0000;
const FILE_PROCESS_IDS_USING_FILE_INFORMATION = 47;
const STATUS_INFO_LENGTH_MISMATCH = 0xc000_0004 | 0;

type HolderCalls = {
	open(path: string): bigint;
	query(file: bigint, out: Buffer): number;
	close(file: bigint): void;
};
let holderCalls: Promise<HolderCalls | null> | undefined;

function loadHolderCalls(): Promise<HolderCalls | null> {
	holderCalls ??= (async () => {
		const ffi = await windowsFfi();
		if (!ffi) return null;
		const k = ffi.bind("kernel32.dll", {
			CreateFileW: [["ptr", "u32", "u32", "u64", "u32", "u32", "u64"], "u64"],
			CloseHandle: [["u64"], "i32"],
		});
		const nt = ffi.bind("ntdll.dll", {
			NtQueryInformationFile: [["u64", "ptr", "ptr", "u32", "i32"], "i32"],
		});
		const status = Buffer.alloc(16);
		const calls: HolderCalls = {
			open: (path) =>
				handle(
					k.CreateFileW(
						Buffer.from(`${path}\0`, "utf16le"),
						FILE_READ_ATTRIBUTES,
						FILE_SHARE_ALL,
						0n,
						OPEN_EXISTING,
						FILE_FLAG_BACKUP_SEMANTICS,
						0n,
					),
				),
			query: (file, out) =>
				(nt.NtQueryInformationFile(
					file,
					status,
					out,
					out.length,
					FILE_PROCESS_IDS_USING_FILE_INFORMATION,
				) as number) | 0,
			close: (file) => void k.CloseHandle(file),
		};
		return calls;
	})().catch(() => null);
	return holderCalls;
}

/** The processes holding one file open (this one excluded), or null when unreadable. */
function holdersOf(calls: HolderCalls, path: string): number[] | null {
	const file = calls.open(path);
	// A file that is gone is held by nobody.
	if (file === INVALID_HANDLE || file === 0n) return [];
	try {
		for (let size = 4096; size <= 1 << 20; size *= 4) {
			const out = Buffer.alloc(size);
			const status = calls.query(file, out);
			if (status === STATUS_INFO_LENGTH_MISMATCH) continue;
			if (status !== 0) return null;
			const count = Math.min(out.readUInt32LE(0), (size - 8) / 8);
			const pids: number[] = [];
			for (let i = 0; i < count; i++) {
				const pid = Number(out.readBigUInt64LE(8 + i * 8));
				if (pid !== process.pid && !pids.includes(pid)) pids.push(pid);
			}
			return pids;
		}
		return null;
	} finally {
		calls.close(file);
	}
}

let pipeCalls:
	| Promise<{ server(name: string): number | null } | null>
	| undefined;

/**
 * The process serving each named pipe (`\\.\pipe\<name>`), or null without
 * FFI; a name maps to null when no instance could be opened. Opening a pipe
 * connects to its server, which sees the connection close at once; a busy
 * pipe refuses rather than blocks.
 */
export async function windowsPipeServers(
	names: readonly string[],
): Promise<Map<string, number | null> | null> {
	pipeCalls ??= (async () => {
		const ffi = await windowsFfi();
		if (!ffi) return null;
		const k = ffi.bind("kernel32.dll", {
			CreateFileW: [["ptr", "u32", "u32", "u64", "u32", "u32", "u64"], "u64"],
			GetNamedPipeServerProcessId: [["u64", "ptr"], "i32"],
			CloseHandle: [["u64"], "i32"],
		});
		const out = Buffer.alloc(4);
		return {
			server(name: string) {
				const pipe = handle(
					k.CreateFileW(
						Buffer.from(`\\\\.\\pipe\\${name}\0`, "utf16le"),
						FILE_READ_ATTRIBUTES,
						0,
						0n,
						OPEN_EXISTING,
						0,
						0n,
					),
				);
				if (pipe === INVALID_HANDLE || pipe === 0n) return null;
				try {
					return k.GetNamedPipeServerProcessId(pipe, out)
						? out.readUInt32LE(0)
						: null;
				} finally {
					k.CloseHandle(pipe);
				}
			},
		};
	})().catch(() => null);
	const calls = await pipeCalls;
	if (!calls) return null;
	return new Map(names.map((name) => [name, calls.server(name)]));
}

/**
 * Which processes hold each file open (`lsof -t <file>` on Unix), or null
 * without FFI. A file whose holders could not be read maps to null.
 */
export async function windowsFileHolders(
	paths: readonly string[],
): Promise<Map<string, number[] | null> | null> {
	const calls = await loadHolderCalls();
	if (!calls) return null;
	const result = new Map<string, number[] | null>();
	for (const path of paths) {
		try {
			result.set(path, holdersOf(calls, path));
		} catch {
			result.set(path, null);
		}
	}
	return result;
}
