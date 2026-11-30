import {
	IMAGE_TYPES,
	type MediaType,
	type TranscriptEvent,
} from "../transcripts/types.ts";
import type { AcpMediaRef, AcpMediaWriter } from "./acp-media.ts";
import {
	ANTIGRAVITY_SESSION_ID,
	antigravityConversations,
} from "./antigravity-ident.ts";

type ToolRow = Pick<TranscriptEvent, "kind" | "role" | "text" | "tool"> & {
	acpImages?: AcpMediaRef[];
};
const nativeTimes =
	/^Created At: [\dT:.Z+-]{20,40}\nCompleted At: [\dT:.Z+-]{20,40}\n/;
const prefix = "Showing binary file of type ";

export function confirmedToolMedia(row: ToolRow): MediaType | undefined {
	if (
		row.kind !== "tool_result" ||
		row.role !== "tool" ||
		row.tool?.name !== "read_file" ||
		row.tool.isError !== false ||
		row.tool.truncated ||
		row.acpImages?.length ||
		!ANTIGRAVITY_SESSION_ID.test(row.tool.callId ?? "") ||
		!row.text.startsWith(prefix)
	)
		return;
	const mime = row.text.slice(prefix.length);
	if (mime === "application/pdf") return mime;
	return IMAGE_TYPES.find((type) => type === mime);
}

type Lookup = typeof import("./antigravity.ts").antigravityToolMediaByCall;

/** ACP omits the inline bytes for native read_file results. Confirm both sides
 * of each match in the exact root conversation before storing any attachment. */
export async function recoverAntigravityToolMedia(
	session: string,
	rows: ReadonlyMap<string, ToolRow>,
	writer: AcpMediaWriter,
	home?: string,
	lookup?: Lookup,
) {
	const refs = new Map<string, AcpMediaRef[]>();
	if (!rows.size || rows.size > 256 || !ANTIGRAVITY_SESSION_ID.test(session))
		return refs;
	const candidates = new Map<string, MediaType>();
	for (const [id, row] of rows) {
		const mime = confirmedToolMedia(row);
		if (mime && row.tool?.callId === id) candidates.set(id, mime);
	}
	if (!candidates.size) return refs;
	const read =
		lookup ?? (await import("./antigravity.ts")).antigravityToolMediaByCall;
	const matches = await read(
		session,
		new Set(candidates.keys()),
		antigravityConversations(home),
	);
	for (const [id, mime] of candidates) {
		const match = matches.get(id);
		if (
			match?.name !== "read_file" ||
			match.output.replace(nativeTimes, "") !== prefix + mime ||
			match.media.length !== 1 ||
			match.media[0]?.mediaType !== mime
		)
			continue;
		const ref = writer.saveBytes(match.media[0].data, mime);
		if (ref) refs.set(id, [ref]);
	}
	return refs;
}
