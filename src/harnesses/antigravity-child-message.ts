import { createHash } from "node:crypto";
import { ANTIGRAVITY_SESSION_ID } from "./antigravity-ident.ts";

/** The attached driver uses the UUID as its key. Managed ACP hashes it. */
export function antigravityChildRecipient(
	parentId: string,
	key: string,
	recipient: unknown,
): string | undefined {
	const localParent = parentId.slice(parentId.lastIndexOf("/") + 1);
	if (
		!localParent.startsWith("antigravity:") ||
		typeof recipient !== "string" ||
		recipient.length !== 36 ||
		!ANTIGRAVITY_SESSION_ID.test(recipient) ||
		localParent.slice("antigravity:".length).toLowerCase() ===
			recipient.toLowerCase()
	)
		return;
	if (
		key === recipient ||
		key === createHash("sha256").update(recipient).digest("hex")
	)
		return recipient;
}
