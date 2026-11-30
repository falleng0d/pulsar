import { constants } from "node:fs";
import { open, rename, rm } from "node:fs/promises";
import { parsePush } from "../push-frame.ts";
import type { AcpMediaWriter } from "./acp-media.ts";
import { antigravityImagesByEnvelope } from "./antigravity.ts";
import {
	ANTIGRAVITY_SESSION_ID,
	antigravityConversations,
} from "./antigravity-ident.ts";

const MAX_IDS = 256;
const IMAGE_PARAGRAPH = "\n\n[image]";
const normalized = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();

interface Candidate {
	line: number;
	text: string;
}

/** User events retain provider images as adjacent paragraphs. An ambiguous split
 * user turn must keep its provider replay, including any existing attachments. */
function uniqueFrames(lines: string[]) {
	const frames = new Map<string, Candidate | null>();
	let run: string[] = [];
	let hasMedia = false;
	const endUserTurn = () => {
		if (hasMedia) for (const id of run) frames.set(id, null);
		run = [];
		hasMedia = false;
	};
	for (const [line, raw] of lines.entries()) {
		if (!raw) continue;
		const event = JSON.parse(raw);
		if (event.role !== "user" || event.kind !== "text") {
			endUserTurn();
			continue;
		}
		const text = normalized(event.text);
		if (event.acpImages?.length || /^\[image\]$/m.test(text)) hasMedia = true;
		let frame = text;
		while (frame.endsWith(IMAGE_PARAGRAPH))
			frame = frame.slice(0, -IMAGE_PARAGRAPH.length).trimEnd();
		const id = parsePush(frame)?.messageId;
		if (!id || !/^m_[a-z0-9]{8,64}$/.test(id)) continue;
		frames.set(id, frames.has(id) ? null : { line, text });
		if (frames.size > MAX_IDS) return new Map<string, Candidate>();
		run.push(id);
	}
	endUserTurn();
	return new Map(
		[...frames].flatMap(([id, value]) => (value ? [[id, value] as const] : [])),
	);
}

/** Recover only on a complete managed load with no existing Pulsar archive.
 * Both sides must uniquely identify the same full user envelope in the same
 * native conversation. Publish updates to the private stage in source order. */
export async function restoreAntigravityReplayMedia(
	session: string,
	stage: string,
	bytes: number,
	limit: number,
	media: AcpMediaWriter,
	home?: string,
	lookup = antigravityImagesByEnvelope,
) {
	if (!ANTIGRAVITY_SESSION_ID.test(session) || !bytes || bytes > limit) return;
	const original = await open(
		stage,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	const buffer = Buffer.alloc(bytes);
	try {
		const st = await original.stat();
		if (!st.isFile() || st.size !== bytes) return;
		let offset = 0;
		while (offset < bytes) {
			const { bytesRead } = await original.read(
				buffer,
				offset,
				bytes - offset,
				offset,
			);
			if (!bytesRead) return;
			offset += bytesRead;
		}
	} finally {
		await original.close();
	}
	const lines = buffer.toString("utf8").split("\n");
	const candidates = uniqueFrames(lines);
	if (!candidates.size) return;
	const matches = await lookup(
		session,
		new Set(candidates.keys()),
		antigravityConversations(home),
	);
	let changed = false;
	for (const [id, candidate] of candidates) {
		const match = matches.get(id);
		if (!match || normalized(match.text) !== candidate.text) continue;
		const images = match.images.flatMap(
			({ data, mediaType }) => media.saveBytes(data, mediaType) ?? [],
		);
		if (!images.length) continue;
		const original = lines[candidate.line]!;
		const row = JSON.stringify({ ...JSON.parse(original), acpImages: images });
		const added = Buffer.byteLength(row) - Buffer.byteLength(original);
		if (added + bytes > limit) continue;
		bytes += added;
		lines[candidate.line] = row;
		changed = true;
	}
	if (changed) {
		const enriched = `${stage}.images.tmp`;
		const output = await open(enriched, "wx", 0o600);
		try {
			try {
				await output.writeFile(lines.join("\n"));
			} finally {
				await output.close();
			}
			await rename(enriched, stage);
		} finally {
			await rm(enriched, { force: true });
		}
	}
}
