import type { TranscriptEvent, TranscriptNotice } from "./types.ts";

export function taskStatusTitle(notice: TranscriptNotice) {
	switch (notice.status) {
		case "failed":
			return "Task failed";
		case "killed":
		case "stopped":
			return "Task stopped";
		default:
			return "Task done";
	}
}

/** The title shown on a system row. A job's expandable body can contain raw
 * terminal output, and an interrupt record may contain provider diagnostics. */
export function visibleSystemTitle(event: TranscriptEvent): string | undefined {
	if (
		event.kind !== "system" ||
		event.role !== "system" ||
		event.subtype === "hidden"
	)
		return;
	const notice = event.notice;
	if (notice?.type === "background_job")
		return notice.summary ?? "Background job finished";
	if (notice?.type === "task_notification")
		return notice.summary || taskStatusTitle(notice);
	if (notice || event.text === "gap") return;
	if (event.subtype === "interrupted") return "Interrupted";
	if (event.subtype === "compacted")
		return event.text === "Conversation compacted" || !event.text.trim()
			? "Earlier messages were summarized"
			: event.text;
}
