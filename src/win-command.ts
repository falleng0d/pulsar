import { execFile } from "node:child_process";
import { access, constants, readFile, stat } from "node:fs/promises";
import {
	delimiter,
	dirname,
	extname,
	isAbsolute,
	join,
	win32,
} from "node:path";

/**
 * Running a command by name on Windows. `spawn` and `execFile` find `.exe`
 * and `.com` files on PATH but refuse `.cmd` and `.bat` without a shell, and
 * npm installs every Node CLI as a `.cmd` launcher. An npm launcher runs one
 * script (or program) with `%*`: run that directly, so no argument passes
 * through cmd.exe, which would cut it at the first newline. Any other batch
 * file runs through cmd.exe with each argument escaped for it.
 */

export interface ResolvedCommand {
	file: string;
	args: string[];
	/** For cmd.exe: the command line is already quoted and escaped. */
	windowsVerbatimArguments?: boolean;
}

const BATCH = /\.(cmd|bat)$/i;

async function isFile(path: string): Promise<boolean> {
	return stat(path).then(
		(s) => s.isFile(),
		() => false,
	);
}

/** The extensions Windows tries for a bare name, from PATHEXT. */
export function pathExtensions(env: NodeJS.ProcessEnv = process.env): string[] {
	const list = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
		.split(";")
		.map((e) => e.trim().toLowerCase())
		.filter((e) => /^\.[a-z0-9]+$/.test(e));
	return list.length ? list : [".com", ".exe", ".bat", ".cmd"];
}

/**
 * The file a command name runs: a path is used as given (trying PATHEXT
 * when it has no extension), a bare name is looked up on PATH. Null when
 * nothing matches. On other platforms: the first executable file on PATH.
 */
export async function findExecutable(
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
): Promise<string | null> {
	const windows = platform === "win32";
	const exts = windows && !extname(name) ? pathExtensions(env) : [""];
	const usable = async (p: string) => {
		if (!(await isFile(p))) return false;
		if (windows) return true;
		return access(p, constants.X_OK).then(
			() => true,
			() => false,
		);
	};
	const first = async (base: string) => {
		for (const ext of exts) if (await usable(base + ext)) return base + ext;
		return null;
	};
	if (isAbsolute(name) || /[\\/]/.test(name)) return first(name);
	const path = (windows ? (env.PATH ?? env.Path) : env.PATH) ?? "";
	for (const dir of path.split(windows ? ";" : delimiter)) {
		const d = dir.trim().replace(/^"(.*)"$/, "$1");
		if (!d) continue;
		const hit = await first(join(d, name));
		if (hit) return hit;
	}
	return null;
}

/**
 * The file an npm `.cmd` launcher (cmd-shim) runs, and whether it is a
 * script for node; null for any other batch file.
 */
export function npmLauncherScript(
	cmdPath: string,
	text: string,
): { target: string; node: boolean } | null {
	// `"%_prog%"  "%dp0%\node_modules\pkg\cli.js" %*`, or `"%dp0%\pkg.exe" %*`.
	const m = /"%dp0%\\?([^"]+)"\s+%\*\s*$/im.exec(text);
	if (!m) return null;
	// A Windows path, whatever platform reads it.
	const target = win32.join(win32.dirname(cmdPath), m[1]!);
	return { target, node: /\.(c|m)?js$/i.test(target) };
}

/** The program and script an npm `.cmd` launcher (cmd-shim) runs, or null. */
export async function npmLauncherTarget(
	cmdPath: string,
	text: string,
): Promise<{ program: string | null; target: string } | null> {
	const script = npmLauncherScript(cmdPath, text);
	if (!script) return null;
	const { target } = script;
	if (!script.node) return { program: null, target };
	const local = join(dirname(cmdPath), "node.exe");
	return { program: (await isFile(local)) ? local : "node", target };
}

/** A batch file (not an npm launcher) run through cmd.exe, each argument escaped for it. */
export function batchCommand(
	file: string,
	args: string[],
	env: NodeJS.ProcessEnv = process.env,
): ResolvedCommand {
	const line = [file.replace(CMD_META, "^$1"), ...args.map(cmdEscape)].join(
		" ",
	);
	return {
		file: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
		args: ["/d", "/s", "/c", `"${line}"`],
		windowsVerbatimArguments: true,
	};
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** One argument for cmd.exe: quoted for the program, its metacharacters escaped for cmd. */
export function cmdEscape(arg: string): string {
	if (/[\r\n]/.test(arg))
		throw new Error(
			"an argument with a line break cannot pass through cmd.exe",
		);
	const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
	return quoted.replace(CMD_META, "^$1");
}

/** `%NAME%` references expanded from `env` (names compare without case, as on Windows). */
export function expandWindowsVariables(
	value: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const lower = new Map(
		Object.entries(env).map(([k, v]) => [k.toLowerCase(), v]),
	);
	return value.replace(
		/%([^%;]+)%/g,
		(whole, name: string) => lower.get(name.toLowerCase()) ?? whole,
	);
}

/** The `Path` value `reg query` printed, or null. */
export function parseRegPath(out: string): string | null {
	const m = /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(out);
	return m ? m[1]! : null;
}

function regPath(key: string): Promise<string | null> {
	return new Promise((done) => {
		execFile(
			"reg.exe",
			["query", key, "/v", "Path"],
			{ timeout: 5000, windowsHide: true, encoding: "utf8" },
			(error, stdout) => done(error ? null : parseRegPath(stdout)),
		).on("error", () => done(null));
	});
}

/**
 * The PATH a new terminal would get: the machine's then the user's `Path`
 * from the registry, variables expanded. A process started earlier (the
 * daemon) keeps the PATH of its own start, which can predate an install.
 * Null when neither could be read.
 */
export async function windowsUserPath(
	env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
	const [machine, user] = await Promise.all([
		regPath(
			"HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
		),
		regPath("HKCU\\Environment"),
	]);
	const parts = [machine, user].filter((p): p is string => !!p);
	return parts.length
		? parts.map((p) => expandWindowsVariables(p, env)).join(";")
		: null;
}

/** Resolutions by name and PATH; short-lived, so a new install is found within a minute. */
const cache = new Map<
	string,
	{
		at: number;
		value: Promise<{
			file: string;
			launcher: { program: string | null; target: string } | null;
			batch: boolean;
		}>;
	}
>();
const CACHE_MS = 60_000;

async function resolveFile(cmd: string, env: NodeJS.ProcessEnv) {
	const found = await findExecutable(cmd, env, "win32");
	if (!found || !BATCH.test(found))
		return { file: found ?? cmd, launcher: null, batch: false };
	const text = await readFile(found, "utf8").catch(() => "");
	return {
		file: found,
		launcher: await npmLauncherTarget(found, text),
		batch: true,
	};
}

/**
 * How to start `cmd` with `args`. Unchanged outside Windows and for `.exe`
 * files; npm launchers become their script under node; other batch files
 * run through cmd.exe.
 */
export async function resolveCommand(
	cmd: string,
	args: string[],
	env: NodeJS.ProcessEnv = process.env,
	platform: string = process.platform,
): Promise<ResolvedCommand> {
	if (platform !== "win32") return { file: cmd, args };
	const key = `${cmd}\0${env.PATH ?? env.Path ?? ""}\0${env.PATHEXT ?? ""}`;
	let hit = cache.get(key);
	if (!hit || Date.now() - hit.at > CACHE_MS) {
		hit = { at: Date.now(), value: resolveFile(cmd, env) };
		cache.set(key, hit);
		if (cache.size > 200) cache.delete(cache.keys().next().value!);
	}
	const { file, launcher, batch } = await hit.value;
	if (!batch) return { file, args };
	if (launcher)
		return launcher.program
			? { file: launcher.program, args: [launcher.target, ...args] }
			: { file: launcher.target, args };
	return batchCommand(file, args, env);
}
