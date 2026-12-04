import { exec, type Lane } from "./exec.ts";
import { handle, INVALID_HANDLE, windowsFfi } from "./win-ffi.ts";

/**
 * The process table on Windows, where there is no `ps`. Each row has the
 * shape `ps -axo pid=,ppid=,args=` gives on Unix, so the harness matchers
 * read it unchanged (see `windowsArgs`), plus the executable's real path and
 * the start time.
 *
 * It reads the table with direct system calls through the runtime's FFI
 * (`bun:ffi`, or `node:ffi` from Node 26), and otherwise with one WMI query
 * through Windows PowerShell. Both report start times in whole milliseconds,
 * so a value one wrote compares equal to the other's.
 */

export interface WindowsProcess {
	pid: number;
	ppid: number;
	args: string;
	exe: string | null;
	/** Creation time, milliseconds since 1601 (FILETIME / 10 000); null when unreadable. */
	startMs: number | null;
}

/**
 * A Windows command line split into arguments with the rules
 * `CommandLineToArgvW` uses: the program name ends at the next quote when
 * it starts with one, else at whitespace; later, 2n backslashes before a
 * quote are n backslashes and the quote toggles quoting, 2n+1 are n and a
 * literal quote, and a doubled quote inside quotes is one quote.
 */
export function splitWindowsCommandLine(line: string): string[] {
	const argv: string[] = [];
	let i = 0;
	const n = line.length;
	while (i < n && /\s/.test(line[i]!)) i++;
	if (i >= n) return argv;
	if (line[i] === '"') {
		const end = line.indexOf('"', i + 1);
		argv.push(line.slice(i + 1, end === -1 ? n : end));
		i = end === -1 ? n : end + 1;
	} else {
		let start = i;
		while (i < n && !/\s/.test(line[i]!)) i++;
		argv.push(line.slice(start, i));
		start = i;
	}
	for (;;) {
		while (i < n && /\s/.test(line[i]!)) i++;
		if (i >= n) break;
		let arg = "";
		let quoted = false;
		while (i < n && (quoted || !/\s/.test(line[i]!))) {
			const c = line[i]!;
			if (c === "\\") {
				let slashes = 0;
				while (line[i] === "\\") {
					slashes++;
					i++;
				}
				if (line[i] === '"') {
					arg += "\\".repeat(slashes >> 1);
					if (slashes % 2) {
						arg += '"';
						i++;
					}
				} else arg += "\\".repeat(slashes);
				continue;
			}
			if (c === '"') {
				if (quoted && line[i + 1] === '"') {
					arg += '"';
					i += 2;
					continue;
				}
				quoted = !quoted;
				i++;
				continue;
			}
			arg += c;
			i++;
		}
		argv.push(arg);
	}
	return argv;
}

/**
 * `args` as Unix `ps` would print them: forward slashes; the program with no
 * `.exe`/`.cmd`/`.bat`/`.com` extension and its spaces as `%20`, so the
 * first whitespace-separated word is always the whole program path and its
 * basename the command name (`claude`, `opencode`, `node`).
 */
export function windowsArgs(commandLine: string): string {
	const argv = splitWindowsCommandLine(commandLine);
	if (!argv.length) return "";
	const program = argv[0]!
		.replace(/\\/g, "/")
		.replace(/\.(exe|cmd|bat|com)$/i, "")
		.replace(/\s/g, "%20");
	return [program, ...argv.slice(1).map((a) => a.replace(/\\/g, "/"))]
		.join(" ")
		.trim();
}

/**
 * Only `root` and what it started. Tests set PULSAR_TEST_PROCESS_ROOT
 * (test/preload.ts): on Unix they stand in a fake `ps`, but this table comes
 * from the system, and a test that sees the operator's real OpenCode service
 * would run its real CLI under a temp profile, which starts a second
 * service that replaces theirs. Ancestors are left out too: tests an agent
 * runs descend from that agent's harness (OpenCode's service among them).
 */
export function scopeToTree(
	rows: WindowsProcess[],
	root: number,
): WindowsProcess[] {
	if (!rows.some((r) => r.pid === root)) return [];
	const children = new Map<number, number[]>();
	for (const r of rows)
		if (r.ppid !== r.pid)
			children.set(r.ppid, [...(children.get(r.ppid) ?? []), r.pid]);
	const queue = [root];
	const below = new Set<number>([root]);
	while (queue.length) {
		for (const c of children.get(queue.pop()!) ?? [])
			if (!below.has(c)) {
				below.add(c);
				queue.push(c);
			}
	}
	return rows.filter((r) => below.has(r.pid));
}

/**
 * Drops a parent id when the parent started after the child: Windows does
 * not reparent orphans, so a dead parent's pid can name a newer, unrelated
 * process.
 */
function dropReusedParents(rows: WindowsProcess[]): WindowsProcess[] {
	const byPid = new Map(rows.map((r) => [r.pid, r]));
	return rows.map((r) => {
		const parent = byPid.get(r.ppid);
		if (
			parent &&
			parent.startMs !== null &&
			r.startMs !== null &&
			parent.startMs > r.startMs
		)
			return { ...r, ppid: 0 };
		return r;
	});
}

// ---------------------------------------------------------------- FFI

/** The few kernel32/ntdll calls the table needs; handles are 64-bit integers. */
interface Native {
	snapshot(): bigint;
	first(snapshot: bigint, entry: Buffer): number;
	next(snapshot: bigint, entry: Buffer): number;
	/** A handle with `access`, or 0n when the process can't be opened. */
	open(pid: number, access?: number): bigint;
	commandLine(process: bigint, out: Buffer, returned: Buffer): number;
	/** NtQueryInformationProcess(ProcessBasicInformation): 0 on success. */
	basicInformation(process: bigint, out: Buffer, returned: Buffer): number;
	/** ReadProcessMemory: nonzero when all `out.length` bytes were read. */
	read(process: bigint, address: bigint, out: Buffer, returned: Buffer): number;
	times(
		process: bigint,
		creation: Buffer,
		exit: Buffer,
		kernel: Buffer,
		user: Buffer,
	): number;
	/** QueryFullProcessImageNameW: `size` holds the buffer's length in characters, then the path's. */
	image(process: bigint, out: Buffer, size: Buffer): number;
	close(handle: bigint): void;
	address(buffer: Buffer): bigint;
}

const TH32CS_SNAPPROCESS = 0x2;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const PROCESS_VM_READ = 0x10;
const PROCESS_BASIC_INFORMATION = 0;
const PROCESS_COMMAND_LINE_INFORMATION = 60;
/** sizeof(PROCESSENTRY32W) on 64-bit Windows. */
const ENTRY_SIZE = 568;
/** A command line holds at most 32 767 UTF-16 characters, after a 16-byte UNICODE_STRING. */
const COMMAND_LINE_BUFFER = 16 + 65536;

let native: Promise<Native | null> | undefined;

async function bindNative(): Promise<Native | null> {
	const ffi = await windowsFfi();
	if (!ffi) return null;
	const k = ffi.bind("kernel32.dll", {
		CreateToolhelp32Snapshot: [["u32", "u32"], "u64"],
		Process32FirstW: [["u64", "ptr"], "i32"],
		Process32NextW: [["u64", "ptr"], "i32"],
		OpenProcess: [["u32", "i32", "u32"], "u64"],
		ReadProcessMemory: [["u64", "u64", "ptr", "u64", "ptr"], "i32"],
		GetProcessTimes: [["u64", "ptr", "ptr", "ptr", "ptr"], "i32"],
		QueryFullProcessImageNameW: [["u64", "u32", "ptr", "ptr"], "i32"],
		CloseHandle: [["u64"], "i32"],
	});
	const nt = ffi.bind("ntdll.dll", {
		NtQueryInformationProcess: [["u64", "i32", "ptr", "u32", "ptr"], "i32"],
	});
	return {
		snapshot: () => handle(k.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)),
		first: (h, e) => k.Process32FirstW(h, e) as number,
		next: (h, e) => k.Process32NextW(h, e) as number,
		open: (pid, access = PROCESS_QUERY_LIMITED_INFORMATION) =>
			handle(k.OpenProcess(access, 0, pid)),
		commandLine: (h, out, ret) =>
			nt.NtQueryInformationProcess(
				h,
				PROCESS_COMMAND_LINE_INFORMATION,
				out,
				out.length,
				ret,
			) as number,
		basicInformation: (h, out, ret) =>
			nt.NtQueryInformationProcess(
				h,
				PROCESS_BASIC_INFORMATION,
				out,
				out.length,
				ret,
			) as number,
		read: (h, address, out, ret) =>
			k.ReadProcessMemory(h, address, out, BigInt(out.length), ret) as number,
		times: (h, c, e, k2, u) => k.GetProcessTimes(h, c, e, k2, u) as number,
		image: (h, out, size) =>
			k.QueryFullProcessImageNameW(h, 0, out, size) as number,
		close: (h) => void k.CloseHandle(h),
		address: (b) => ffi.address(b),
	};
}

/** The FFI binding, loaded once; null where the runtime has no FFI (Node before 26). */
function loadNative(): Promise<Native | null> {
	native ??= bindNative().catch(() => null);
	return native;
}

const fileTimeMs = (b: Buffer) => Number(b.readBigUInt64LE(0) / 10_000n);

interface Scratch {
	line: Buffer;
	returned: Buffer;
	times: Buffer[];
	image: Buffer;
	imageSize: Buffer;
}

function openedDetails(
	ffi: Native,
	pid: number,
	scratch: Scratch,
): {
	commandLine: string | null;
	startMs: number | null;
	exe: string | null;
} {
	const opened = ffi.open(pid);
	if (!opened) return { commandLine: null, startMs: null, exe: null };
	try {
		let commandLine: string | null = null;
		if (ffi.commandLine(opened, scratch.line, scratch.returned) === 0) {
			const length = scratch.line.readUInt16LE(0);
			const data = scratch.line.readBigUInt64LE(8);
			const offset = data ? Number(data - ffi.address(scratch.line)) : 16;
			if (offset >= 16 && offset + length <= scratch.line.length)
				commandLine = scratch.line.toString("utf16le", offset, offset + length);
		}
		const [c, e, k, u] = scratch.times as [Buffer, Buffer, Buffer, Buffer];
		const startMs = ffi.times(opened, c, e, k, u) ? fileTimeMs(c) : null;
		scratch.imageSize.writeUInt32LE(scratch.image.length / 2, 0);
		const exe = ffi.image(opened, scratch.image, scratch.imageSize)
			? scratch.image.toString(
					"utf16le",
					0,
					scratch.imageSize.readUInt32LE(0) * 2,
				)
			: null;
		return { commandLine, startMs, exe };
	} finally {
		ffi.close(opened);
	}
}

function scratchBuffers(): Scratch {
	return {
		line: Buffer.alloc(COMMAND_LINE_BUFFER),
		returned: Buffer.alloc(4),
		times: [Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)],
		image: Buffer.alloc(2 * 32768),
		imageSize: Buffer.alloc(4),
	};
}

function nativeTable(ffi: Native): WindowsProcess[] | null {
	const snapshot = ffi.snapshot();
	if (!snapshot || snapshot === INVALID_HANDLE) return null;
	const rows: WindowsProcess[] = [];
	const scratch = scratchBuffers();
	try {
		const entry = Buffer.alloc(ENTRY_SIZE);
		entry.writeUInt32LE(ENTRY_SIZE, 0);
		for (
			let ok = ffi.first(snapshot, entry);
			ok;
			ok = ffi.next(snapshot, entry)
		) {
			const pid = entry.readUInt32LE(8);
			const ppid = entry.readUInt32LE(32);
			const nameEnd = entry.indexOf("\0\0", 44, "utf16le");
			const name = entry.toString(
				"utf16le",
				44,
				nameEnd >= 44 && (nameEnd - 44) % 2 === 0 ? nameEnd : ENTRY_SIZE,
			);
			const { commandLine, startMs, exe } =
				pid > 4
					? openedDetails(ffi, pid, scratch)
					: { commandLine: null, startMs: null, exe: null };
			rows.push({
				pid,
				ppid,
				args: windowsArgs(commandLine || name),
				exe,
				startMs,
			});
			entry.fill(0, 4);
		}
	} finally {
		ffi.close(snapshot);
	}
	return rows;
}

// ---------------------------------------------------------- PowerShell

const POWERSHELL_TABLE =
	String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine,Name,ExecutablePath,CreationDate | ForEach-Object {
	$start = if ($_.CreationDate) { [math]::Floor($_.CreationDate.ToFileTimeUtc() / 10000) } else { '' }
	$line = if ($_.CommandLine) { $_.CommandLine } else { $_.Name }
	"$($_.ProcessId)` +
	"`t" +
	String.raw`$($_.ParentProcessId)` +
	"`t" +
	String.raw`$start` +
	"`t" +
	String.raw`$($_.ExecutablePath)` +
	"`t" +
	String.raw`$($line -replace '[\r\n\t]', ' ')"
}
`;

async function powershell(script: string, lane: Lane) {
	return exec(
		"powershell.exe",
		[
			"-NoProfile",
			"-NonInteractive",
			"-ExecutionPolicy",
			"Bypass",
			"-EncodedCommand",
			Buffer.from(script, "utf16le").toString("base64"),
		],
		{ timeoutMs: 15_000, maxBuffer: 32 * 1024 * 1024, lane },
	);
}

export function parsePowershellTable(out: string): WindowsProcess[] {
	const rows: WindowsProcess[] = [];
	for (const line of out.split(/\r?\n/)) {
		const [pid, ppid, start, exe, ...rest] = line.split("\t");
		if (!pid || !/^\d+$/.test(pid)) continue;
		rows.push({
			pid: Number(pid),
			ppid: Number(ppid) || 0,
			args: windowsArgs(rest.join("\t")),
			exe: exe || null,
			startMs: start && /^\d+$/.test(start) ? Number(start) : null,
		});
	}
	return rows;
}

async function powershellTable(lane: Lane): Promise<WindowsProcess[] | null> {
	const r = await powershell(POWERSHELL_TABLE, lane);
	if (!r.ok) return null;
	const rows = parsePowershellTable(r.stdout);
	return rows.length ? rows : null;
}

// --------------------------------------------------------------- API

/**
 * Every process on the machine, or null when neither FFI nor PowerShell
 * answered. `via` forces one backend (tests compare them).
 */
export async function windowsProcesses(
	lane: Lane = "background",
	via?: "ffi" | "powershell",
): Promise<WindowsProcess[] | null> {
	let rows: WindowsProcess[] | null = null;
	if (via === "powershell") rows = await powershellTable(lane);
	else {
		const ffi = await loadNative();
		if (ffi)
			try {
				rows = nativeTable(ffi);
			} catch {
				rows = null;
			}
		rows ??= await powershellTable(lane);
	}
	if (!rows) return null;
	rows = dropReusedParents(rows);
	const root = Number(process.env.PULSAR_TEST_PROCESS_ROOT);
	return root > 0 ? scopeToTree(rows, root) : rows;
}

/** A process's start time as Pulsar compares it, or null when unknown. */
export async function windowsProcessStart(
	pid: number,
	lane: Lane = "user",
): Promise<string | null> {
	if (!Number.isInteger(pid) || pid <= 0) return null;
	const ffi = await loadNative();
	if (ffi)
		try {
			const ms = openedDetails(ffi, pid, scratchBuffers()).startMs;
			if (ms !== null) return String(ms);
		} catch {}
	const r = await powershell(
		`$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -Property CreationDate; if ($p.CreationDate) { [math]::Floor($p.CreationDate.ToFileTimeUtc() / 10000) }`,
		lane,
	);
	const out = r.ok ? r.stdout.trim() : "";
	return /^\d+$/.test(out) ? out : null;
}

/** `C:\dir\` as Windows stores a working folder, without the trailing backslash (except a drive root). */
export function trimDirectory(path: string): string {
	return /^[A-Za-z]:\\$/.test(path) ? path : path.replace(/(?<=.)\\+$/, "");
}

/**
 * Where a process works, read from its process parameters (what
 * `lsof -d cwd` tells on Unix): PEB → ProcessParameters →
 * CurrentDirectory.DosPath, at their 64-bit offsets. Reading another
 * process's memory never blocks. Null when the process can't be read (another
 * user's, a protected one) or without FFI.
 */
export async function windowsProcessCwd(pid: number): Promise<string | null> {
	if (!Number.isSafeInteger(pid) || pid <= 4) return null;
	const ffi = await loadNative();
	if (!ffi) return null;
	const opened = ffi.open(
		pid,
		PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
	);
	if (!opened) return null;
	try {
		const returned = Buffer.alloc(8);
		const info = Buffer.alloc(48);
		if (ffi.basicInformation(opened, info, returned) !== 0) return null;
		const pointer = Buffer.alloc(8);
		const at = (address: bigint, out: Buffer) =>
			address !== 0n && ffi.read(opened, address, out, returned) !== 0;
		// PROCESS_BASIC_INFORMATION.PebBaseAddress, PEB.ProcessParameters.
		if (!at(info.readBigUInt64LE(8) + 0x20n, pointer)) return null;
		const parameters = pointer.readBigUInt64LE(0);
		const dosPath = Buffer.alloc(16);
		if (parameters === 0n || !at(parameters + 0x38n, dosPath)) return null;
		const length = dosPath.readUInt16LE(0);
		if (length === 0 || length % 2) return null;
		const text = Buffer.alloc(length);
		if (!at(dosPath.readBigUInt64LE(8), text)) return null;
		return trimDirectory(text.toString("utf16le"));
	} catch {
		return null;
	} finally {
		ffi.close(opened);
	}
}

/** Which backend answers on this runtime (for `pulsar doctor` and tests). */
export async function windowsProcessBackend(): Promise<"ffi" | "powershell"> {
	return (await loadNative()) ? "ffi" : "powershell";
}
