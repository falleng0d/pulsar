/**
 * Calls into Windows system libraries through the runtime's FFI: `bun:ffi`,
 * or `node:ffi` from Node 26. Null where the runtime has none (Node before
 * 26), so callers fall back or report "unknown".
 *
 * Signatures use four types: 32-bit integers, 64-bit integers (handles and
 * addresses, passed and returned as bigints) and buffers.
 */

export type FfiType = "u32" | "i32" | "u64" | "ptr";
export type Signature = readonly [args: readonly FfiType[], returns: FfiType];
export type Library<D> = { [K in keyof D]: (...args: unknown[]) => unknown };

export interface Ffi {
	bind<D extends Record<string, Signature>>(dll: string, defs: D): Library<D>;
	/** The address of a buffer's first byte. */
	address(buffer: Buffer): bigint;
}

/** Windows' INVALID_HANDLE_VALUE as an unsigned 64-bit value. */
export const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;
/** The pseudo-handle `GetCurrentProcess` returns. */
export const CURRENT_PROCESS = INVALID_HANDLE;

/** Loads `node:ffi` without its one-time ExperimentalWarning on stderr. */
export function quietly<T>(load: () => T): T {
	const emit = process.emitWarning;
	process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
		const text = typeof warning === "string" ? warning : warning?.message;
		if (/\bFFI\b/.test(text ?? "")) return;
		(emit as (...a: unknown[]) => void).call(process, warning, ...rest);
	}) as typeof process.emitWarning;
	try {
		return load();
	} finally {
		process.emitWarning = emit;
	}
}

const NODE_TYPES = {
	u32: "uint32",
	i32: "int32",
	u64: "uint64",
	ptr: "buffer",
} as const;

function nodeFfi(): Ffi | null {
	type NodeFfi = {
		dlopen: (
			path: string,
			defs: Record<string, { arguments: string[]; return: string }>,
		) => { functions: Record<string, (...a: unknown[]) => unknown> };
		getRawPointer: (source: Buffer) => bigint;
	};
	const ffi = quietly(
		() =>
			process.getBuiltinModule?.("node:ffi") as unknown as NodeFfi | undefined,
	);
	if (!ffi?.dlopen) return null;
	return {
		bind: (dll, defs) => {
			const native: Record<string, { arguments: string[]; return: string }> =
				{};
			for (const [name, [args, returns]] of Object.entries(defs))
				native[name] = {
					arguments: args.map((t) => NODE_TYPES[t]),
					return: NODE_TYPES[returns],
				};
			return quietly(() => ffi.dlopen(dll, native).functions) as Library<
				typeof defs
			>;
		},
		address: (b) => ffi.getRawPointer(b),
	};
}

async function bunFfi(): Promise<Ffi> {
	// A computed specifier, so the Node build never tries to resolve it.
	const specifier = ["bun", "ffi"].join(":");
	type BunFfi = {
		dlopen: (
			path: string,
			defs: Record<string, { args: string[]; returns: string }>,
		) => { symbols: Record<string, (...a: unknown[]) => unknown> };
		ptr: (b: Buffer) => number | bigint;
	};
	const ffi = (await import(specifier)) as BunFfi;
	return {
		bind: (dll, defs) => {
			const native: Record<string, { args: string[]; returns: string }> = {};
			for (const [name, [args, returns]] of Object.entries(defs))
				native[name] = { args: [...args], returns };
			return ffi.dlopen(dll, native).symbols as Library<typeof defs>;
		},
		address: (b) => BigInt(ffi.ptr(b)),
	};
}

let loaded: Promise<Ffi | null> | undefined;

/** The runtime's FFI, loaded once; null off Windows or without one. */
export function windowsFfi(): Promise<Ffi | null> {
	loaded ??= (async () => {
		if (process.platform !== "win32") return null;
		try {
			return process.versions.bun ? await bunFfi() : nodeFfi();
		} catch {
			return null;
		}
	})();
	return loaded;
}

/** A handle or address an FFI call returned, as a bigint. */
export const handle = (value: unknown): bigint =>
	typeof value === "bigint" ? value : BigInt(value as number);
