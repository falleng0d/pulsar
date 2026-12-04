import { readFile, writeFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { resolve } from "node:path";
import { lazyCrypto } from "./lazy.ts";

/**
 * The daemon's local endpoint. On macOS and Linux it is the Unix socket at
 * the socket path. Windows has no Unix sockets in Node: the socket path names
 * a named pipe instead, and its lock, stamp and key files keep living next
 * to the path. A pipe Node creates lets every account on the machine connect
 * (Node can't set its access list), so before anything else crosses it, the
 * daemon and the client each prove they hold the key stored beside the
 * socket path. That key is readable only by whoever can read the state
 * folder, the same boundary the Unix socket's file mode gives.
 */
export function usesPipe(platform: string = process.platform): boolean {
	return platform === "win32";
}

/** The address `listen` and `connect` take for a socket path. */
export function ipcEndpoint(
	path: string,
	platform: string = process.platform,
): string {
	if (!usesPipe(platform)) return path;
	const hash = lazyCrypto()
		.createHash("sha256")
		.update(resolve(path).toLowerCase())
		.digest("hex")
		.slice(0, 32);
	return `\\\\.\\pipe\\pulsar-${hash}`;
}

export function pipeKeyPath(path: string): string {
	return `${path}.key`;
}

/** The key beside the socket path, or null when there is no valid one. */
export async function readPipeKey(path: string): Promise<Buffer | null> {
	try {
		const hex = (await readFile(pipeKeyPath(path), "utf8")).trim();
		if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, "hex");
	} catch {}
	return null;
}

/**
 * The daemon's key: the one already on disk, so clients that read it before
 * a restart still connect, or a new one.
 */
export async function ensurePipeKey(path: string): Promise<Buffer> {
	const existing = await readPipeKey(path);
	if (existing) return existing;
	const key = lazyCrypto().randomBytes(32);
	await writeFile(pipeKeyPath(path), key.toString("hex"), { mode: 0o600 });
	return key;
}

/** How long either side waits for the other's part of the handshake. */
export const PIPE_AUTH_TIMEOUT_MS = 5000;
const MAX_AUTH_LINE = 1024;

function proof(key: Buffer, role: string, first: string, second: string) {
	return lazyCrypto()
		.createHmac("sha256", key)
		.update(`pulsar-pipe-auth\n${role}\n${first}\n${second}`)
		.digest("hex");
}

function sameProof(a: unknown, b: string): boolean {
	if (typeof a !== "string" || a.length !== b.length) return false;
	return lazyCrypto().timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const nonce = () => lazyCrypto().randomBytes(16).toString("hex");

/**
 * One JSON line from the peer, or null on timeout, close or a malformed
 * line. Leaves the socket paused with any bytes after the line put back, so
 * the reader attached next (`readFrames`) loses nothing; it must resume it.
 */
function readAuthLine(
	socket: Socket,
	timeoutMs: number,
): Promise<Record<string, unknown> | null> {
	return new Promise((done) => {
		let buffered = Buffer.alloc(0);
		const finish = (value: Record<string, unknown> | null, rest?: Buffer) => {
			clearTimeout(timer);
			socket.off("data", onData);
			socket.off("close", onEnd);
			socket.off("error", onEnd);
			socket.pause();
			if (rest?.length) socket.unshift(rest);
			done(value);
		};
		const onEnd = () => finish(null);
		const onData = (chunk: Buffer) => {
			buffered = Buffer.concat([buffered, chunk]);
			const nl = buffered.indexOf(10);
			if (nl === -1) {
				if (buffered.length > MAX_AUTH_LINE) finish(null);
				return;
			}
			if (nl > MAX_AUTH_LINE) return finish(null);
			try {
				const value: unknown = JSON.parse(
					buffered.subarray(0, nl).toString("utf8"),
				);
				if (!value || typeof value !== "object" || Array.isArray(value))
					return finish(null);
				finish(value as Record<string, unknown>, buffered.subarray(nl + 1));
			} catch {
				finish(null);
			}
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		socket.on("data", onData);
		socket.once("close", onEnd);
		socket.once("error", onEnd);
		socket.resume();
	});
}

const send = (socket: Socket, value: Record<string, unknown>) =>
	socket.write(`${JSON.stringify(value)}\n`);

/**
 * The daemon's side: sends a challenge, checks the client's proof, then
 * proves itself in turn. False when the client did not prove it holds the key.
 */
export async function acceptPipeClient(
	socket: Socket,
	key: Buffer,
	timeoutMs = PIPE_AUTH_TIMEOUT_MS,
): Promise<boolean> {
	const challenge = nonce();
	send(socket, { pulsar: "auth", nonce: challenge });
	const answer = await readAuthLine(socket, timeoutMs);
	const theirs = answer?.nonce;
	if (typeof theirs !== "string" || !/^[0-9a-f]{32}$/.test(theirs))
		return false;
	if (!sameProof(answer?.proof, proof(key, "client", challenge, theirs)))
		return false;
	send(socket, { proof: proof(key, "daemon", theirs, challenge) });
	return true;
}

/**
 * The client's side: answers the daemon's challenge, then checks that the
 * daemon holds the key too, so a process that took the pipe name first
 * never sees a request. False on any mismatch.
 */
export async function proveToPipeDaemon(
	socket: Socket,
	key: Buffer,
	timeoutMs = PIPE_AUTH_TIMEOUT_MS,
): Promise<boolean> {
	const hello = await readAuthLine(socket, timeoutMs);
	const challenge = hello?.nonce;
	if (
		hello?.pulsar !== "auth" ||
		typeof challenge !== "string" ||
		!/^[0-9a-f]{32}$/.test(challenge)
	)
		return false;
	const mine = nonce();
	send(socket, { nonce: mine, proof: proof(key, "client", challenge, mine) });
	const reply = await readAuthLine(socket, timeoutMs);
	return sameProof(reply?.proof, proof(key, "daemon", mine, challenge));
}

/**
 * Connects to the daemon at a socket path, authenticated on Windows. The
 * returned socket is paused: attach its reader, then resume it.
 */
export async function connectIpc(path: string): Promise<Socket> {
	const pipe = usesPipe();
	const key = pipe ? await readPipeKey(path) : null;
	if (pipe && !key) throw new Error(`no Pulsar key at ${pipeKeyPath(path)}`);
	const socket = await new Promise<Socket>((resolveSocket, reject) => {
		const s = connect(ipcEndpoint(path));
		s.once("connect", () => resolveSocket(s));
		s.once("error", reject);
	});
	socket.pause();
	if (!key) return socket;
	socket.on("error", () => {});
	if (await proveToPipeDaemon(socket, key)) return socket;
	socket.destroy();
	throw new Error(
		`the process on ${ipcEndpoint(path)} is not this user's Pulsar daemon`,
	);
}
