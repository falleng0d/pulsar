import { type ChildProcess, spawn } from "node:child_process";
import type { Readable } from "node:stream";

const MAX_RESPONSE = 8 * 1024 * 1024;

async function readyLine(
	stream: Readable,
	signal: AbortSignal,
): Promise<string> {
	let text = "";
	const interrupted = () =>
		stream.destroy(new Error("Kimi startup interrupted"));
	signal.addEventListener("abort", interrupted, { once: true });
	try {
		signal.throwIfAborted();
		for await (const data of stream.iterator({ destroyOnReturn: false })) {
			text += data.toString();
			if (text.length > 8192) break;
			const end = text.indexOf("\n");
			if (end >= 0) return text.slice(0, end);
		}
		throw new Error("Kimi did not return its server address");
	} finally {
		signal.removeEventListener("abort", interrupted);
	}
}

export class KimiKapError extends Error {
	readonly status: number;
	readonly providerCode?: number;
	constructor(status: number, providerCode?: number) {
		super(
			`Kimi server request failed (HTTP ${status}${providerCode ? `, code ${providerCode}` : ""})`,
		);
		this.status = status;
		this.providerCode = providerCode;
	}
}

/** A private local KAP process. The per-process token never leaves this client. */
export class KimiKapClient {
	readonly closed: Promise<void>;
	readonly pid: number;
	readonly #origin: string;
	readonly #token: string;
	readonly #child: ChildProcess;
	private closing?: Promise<void>;

	private constructor(
		child: ChildProcess,
		closed: Promise<void>,
		origin: string,
		token: string,
	) {
		this.#child = child;
		this.closed = closed;
		this.pid = child.pid!;
		this.#origin = origin;
		this.#token = token;
	}

	static async start(
		binary: string,
		cwd: string,
		env: NodeJS.ProcessEnv,
		signal?: AbortSignal,
	) {
		const child = spawn(
			binary,
			["web", "--host", "127.0.0.1", "--port", "0", "--json"],
			{
				cwd,
				env,
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		const closed = new Promise<void>((done) =>
			child.once("close", () => done()),
		);
		const error = new Promise<never>((_, reject) =>
			child.once("error", reject),
		);
		const deadline = AbortSignal.timeout(30_000);
		try {
			const line = await Promise.race([
				readyLine(
					child.stdout,
					signal ? AbortSignal.any([deadline, signal]) : deadline,
				),
				error,
			]);
			const ready = JSON.parse(line);
			if (
				ready.kimi_agent_protocol_version !== "1.0.0" ||
				typeof ready.origin !== "string" ||
				!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(ready.origin) ||
				new URL(ready.origin).origin !== ready.origin ||
				typeof ready.token !== "string" ||
				ready.token.length < 16 ||
				ready.token.length > 4096 ||
				/[^\x21-\x7e]/.test(ready.token)
			) {
				throw new Error("Invalid Kimi server handshake");
			}
			child.stdout.resume();
			return new KimiKapClient(child, closed, ready.origin, ready.token);
		} catch {
			child.kill("SIGKILL");
			await closed;
			throw new Error("Could not start a private local Kimi server");
		}
	}

	request<T>(
		method: string,
		path: string,
		data?: unknown,
		signal?: AbortSignal,
	): Promise<T> {
		return this.fetch<T>(
			method,
			path,
			data === undefined ? undefined : JSON.stringify(data),
			signal,
		);
	}

	upload<T>(path: string, data: FormData, signal?: AbortSignal): Promise<T> {
		return this.fetch<T>("POST", path, data, signal);
	}

	private async fetch<T>(
		method: string,
		path: string,
		body?: string | FormData,
		signal?: AbortSignal,
	): Promise<T> {
		if (
			!path.startsWith("/api/v1/") ||
			path.includes("\\") ||
			new URL(path, this.#origin).pathname !== path.split("?")[0]
		)
			throw new Error("Invalid Kimi request path");
		const deadline = AbortSignal.timeout(65_000);
		const response = await fetch(this.#origin + path, {
			method,
			body,
			redirect: "error",
			signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
			headers: {
				Authorization: `Bearer ${this.#token}`,
				...(typeof body === "string" && { "Content-Type": "application/json" }),
			},
		});
		const reader = response.body?.getReader();
		if (!reader) throw new KimiKapError(response.status);
		const chunks: Uint8Array[] = [];
		let bytes = 0;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				bytes += value.length;
				if (bytes > MAX_RESPONSE) {
					await reader.cancel();
					throw new Error("Kimi server response exceeds the size limit");
				}
				chunks.push(value);
			}
		} finally {
			reader.releaseLock();
		}
		const envelope = JSON.parse(Buffer.concat(chunks).toString("utf8"));
		if (!response.ok || envelope.code !== 0)
			throw new KimiKapError(response.status, envelope.code);
		return envelope.data as T;
	}

	close() {
		this.closing ??= this.shutdown();
		return this.closing;
	}

	private async shutdown() {
		if (this.#child.exitCode !== null || this.#child.signalCode !== null)
			return;
		const kill = setTimeout(() => this.#child.kill("SIGKILL"), 3000);
		kill.unref();
		try {
			await Promise.race([
				this.closed,
				this.request(
					"POST",
					"/api/v1/shutdown",
					{},
					AbortSignal.timeout(1500),
				).catch(() => this.#child.kill("SIGTERM")),
			]);
			await this.closed;
		} finally {
			clearTimeout(kill);
		}
	}
}
