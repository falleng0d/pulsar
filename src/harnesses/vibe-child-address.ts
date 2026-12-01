export const VIBE_CHILD_ID = /^child-[a-f0-9]{24}$/;

/** Vibe reserves every canonical direct-child path in this root even after the child closes. */
export function vibeAgentPath(raw: unknown): string | undefined {
	if (
		typeof raw !== "string" ||
		!/^\/root\/[^/\p{Cc}]{1,160}$/u.test(raw) ||
		raw === "/root/." ||
		raw === "/root/.."
	)
		return;
	return raw;
}
