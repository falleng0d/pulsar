import { constants } from "node:fs";
import { mkdir, open, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { acpTranscriptPath } from "./acp-transcript.ts";
import { KIMI_SESSION } from "./kimi-state.ts";

const path = (id: string) => `${acpTranscriptPath("kimi", id)}.kap`;
export async function markKimiKapOwner(id: string) {
	if (!KIMI_SESSION.test(id)) throw new Error("Invalid Kimi session owner");
	await mkdir(dirname(path(id)), { recursive: true, mode: 0o700 });
	await writeFile(path(id), id, { mode: 0o600, flag: "wx" });
}
export async function isKimiKapOwner(id: string) {
	if (!KIMI_SESSION.test(id)) return false;
	const fd = await open(
		path(id),
		constants.O_RDONLY | constants.O_NOFOLLOW,
	).catch((e: NodeJS.ErrnoException) => {
		if (e.code === "ENOENT") return null;
		throw e;
	});
	if (!fd) return false;
	try {
		const stat = await fd.stat();
		if (
			!stat.isFile() ||
			stat.size !== id.length ||
			(await fd.readFile("utf8")) !== id
		)
			throw new Error("Invalid saved Kimi transport owner");
		return true;
	} finally {
		await fd.close();
	}
}
