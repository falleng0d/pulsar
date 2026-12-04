import { handle, INVALID_HANDLE, type Library, windowsFfi } from "./win-ffi.ts";

/**
 * A Windows job object around a child process: everything the child
 * starts joins it, whatever parent id it ends up with (Git for Windows'
 * MSYS runtime leaves a hook's processes outside the tree `taskkill /T`
 * walks), so a timeout can end all of them. No limits are set: the job only
 * names the processes; closing it ends none.
 */
export interface ProcessJob {
	/** Ends every process in the job. */
	terminate(): void;
	/**
	 * Ends the job's leaves: its processes that started none of the others,
	 * never `pid` (the command itself). Repeated, it unwinds the tree from the
	 * bottom, so each parent sees its child fail and cleans up, as a process
	 * group's SIGTERM lets Git remove its lock after its hook. (`git` on PATH
	 * is often a launcher whose child is the real Git: ending everything but
	 * the command would end Git too.) Returns how many it ended.
	 */
	terminateLeaves(pid: number): Promise<number>;
	/** How many processes the job holds now. */
	size(): number;
	/** Releases the handle; the processes keep running. */
	close(): void;
}

const PROCESS_TERMINATE = 0x0001;
const PROCESS_SET_QUOTA = 0x0100;
const JOB_BASIC_PROCESS_ID_LIST = 3;
const JOB_EXTENDED_LIMIT_INFORMATION = 9;
/** sizeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION) on 64-bit Windows. */
const EXTENDED_LIMIT_SIZE = 144;
/** BasicLimitInformation.LimitFlags follows two 64-bit time limits. */
const LIMIT_FLAGS_OFFSET = 16;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

const SIGNATURES = {
	CreateJobObjectW: [["u64", "u64"], "u64"],
	OpenProcess: [["u32", "i32", "u32"], "u64"],
	AssignProcessToJobObject: [["u64", "u64"], "i32"],
	TerminateJobObject: [["u64", "u32"], "i32"],
	TerminateProcess: [["u64", "u32"], "i32"],
	QueryInformationJobObject: [["u64", "i32", "ptr", "u32", "ptr"], "i32"],
	SetInformationJobObject: [["u64", "i32", "ptr", "u32"], "i32"],
	CloseHandle: [["u64"], "i32"],
} as const;

type Kernel = Library<typeof SIGNATURES>;

let kernel: Kernel | null | undefined;
let loading: Promise<void> | undefined;

/** Starts loading the job calls (FFI); `jobFor` works once they are loaded. */
export function preloadJobs(): Promise<void> {
	if (process.platform !== "win32") return Promise.resolve();
	loading ??= windowsFfi()
		.then((ffi) => {
			kernel = ffi ? ffi.bind("kernel32.dll", SIGNATURES) : null;
		})
		.catch(() => {
			kernel = null;
		});
	return loading;
}

const valid = (h: bigint) => h !== 0n && h !== INVALID_HANDLE;

/**
 * A job holding `pid`, or null where jobs are unavailable (no FFI yet or at
 * all, or the process is gone). Call it right after spawning: what the
 * child starts before then is not in the job.
 *
 * `killOnClose`: the job's processes end when its handle closes, which
 * Windows does when this process exits, however it exits: a child Pulsar
 * owns (an ACP provider) never outlives it, as it would after a
 * TerminateProcess, where Unix would have sent SIGTERM.
 */
export function jobFor(
	pid: number | undefined,
	opts: { killOnClose?: boolean } = {},
): ProcessJob | null {
	const k = kernel;
	if (!k || !pid) return null;
	const job = handle(k.CreateJobObjectW(0n, 0n));
	if (!valid(job)) return null;
	if (opts.killOnClose) {
		const limits = Buffer.alloc(EXTENDED_LIMIT_SIZE);
		limits.writeUInt32LE(
			JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
			LIMIT_FLAGS_OFFSET,
		);
		if (
			!k.SetInformationJobObject(
				job,
				JOB_EXTENDED_LIMIT_INFORMATION,
				limits,
				limits.length,
			)
		) {
			k.CloseHandle(job);
			return null;
		}
	}
	const proc = handle(
		k.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid),
	);
	const joined = valid(proc) && k.AssignProcessToJobObject(job, proc) !== 0;
	if (valid(proc)) k.CloseHandle(proc);
	if (!joined) {
		k.CloseHandle(job);
		return null;
	}
	let open = true;
	return {
		terminate() {
			if (open) k.TerminateJobObject(job, 1);
		},
		async terminateLeaves(keep) {
			if (!open) return 0;
			const inJob = new Set(members(k, job));
			if (inJob.size <= 1) return 0;
			const { windowsProcesses } = await import("./win-processes.ts");
			const parents = new Set<number>();
			for (const row of (await windowsProcesses("user")) ?? [])
				if (inJob.has(row.pid) && inJob.has(row.ppid)) parents.add(row.ppid);
			if (!open) return 0;
			let ended = 0;
			for (const member of inJob) {
				if (member === keep || parents.has(member)) continue;
				const p = handle(k.OpenProcess(PROCESS_TERMINATE, 0, member));
				if (!valid(p)) continue;
				if (k.TerminateProcess(p, 1)) ended++;
				k.CloseHandle(p);
			}
			return ended;
		},
		size() {
			return open ? members(k, job).length : 0;
		},
		close() {
			if (!open) return;
			open = false;
			k.CloseHandle(job);
		},
	};
}

/**
 * Ties a long-lived child to this process on Windows: it and all it starts
 * end when this process ends, however it ends. The job closes when the child
 * exits (ending anything it left behind). Call right after spawning, with
 * `preloadJobs()` awaited before the spawn. No-op elsewhere or without FFI.
 */
export function ownChild(child: {
	pid?: number;
	once(event: "exit", listener: () => void): unknown;
}): void {
	if (process.platform !== "win32") return;
	const job = jobFor(child.pid, { killOnClose: true });
	if (job) child.once("exit", () => job.close());
}

/** The pids in a job (JOBOBJECT_BASIC_PROCESS_ID_LIST, 64-bit layout). */
function members(k: Kernel, job: bigint): number[] {
	const out = Buffer.alloc(8 + 8 * 1024);
	if (
		!k.QueryInformationJobObject(
			job,
			JOB_BASIC_PROCESS_ID_LIST,
			out,
			out.length,
			Buffer.alloc(4),
		)
	)
		return [];
	const count = Math.min(out.readUInt32LE(4), 1024);
	const pids: number[] = [];
	for (let i = 0; i < count; i++)
		pids.push(Number(out.readBigUInt64LE(8 + i * 8)));
	return pids;
}
