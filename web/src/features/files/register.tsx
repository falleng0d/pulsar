/**
 * The file viewer: its page (`#/file/<agent>?path=<path>`) and the desktop
 * session header's Files button. Metadata and lazy chunks only (this file
 * is in the first load). Path links in transcripts open it too
 * (session/file-ref.tsx).
 */
import { FolderTreeIcon } from "lucide-react";
import { createElement } from "react";
import { fileRoute } from "../../lib/file-links.ts";
import { lazy } from "../../lib/lazy.tsx";
import {
	type PageProps,
	registerPage,
	registerSlot,
	type SlotProps,
} from "../../lib/registry.tsx";
import { navigate } from "../../lib/router.ts";

const FilesDesktop = lazy<PageProps>(() => import("./FilesPage.tsx"));
const FilesPhone = lazy<PageProps>(() => import("./FilesPhone.tsx"));

registerPage({ name: "file", desktop: FilesDesktop, phone: FilesPhone });

function FilesButton({
	agent,
	mobile,
}: SlotProps["session.header"] | SlotProps["subagent.header"]) {
	if (!agent.cwd) return null;
	const open = () => navigate(fileRoute(agent.id, ""));
	return mobile ? (
		createElement(
			"ion-button",
			{ "aria-label": "Files", title: "Files", onClick: open },
			<FolderTreeIcon aria-hidden="true" />,
		)
	) : (
		<button
			type="button"
			className="d-btn ghost sm icon"
			aria-label="Files"
			title="Files"
			onMouseEnter={() => void FilesDesktop.preload()}
			onClick={open}
		>
			<FolderTreeIcon aria-hidden="true" />
		</button>
	);
}

// Parent chats on the phone already offer Files in their action menu.
registerSlot("session.header", {
	id: "files",
	only: "desktop",
	component: FilesButton,
});
registerSlot("subagent.header", { id: "files", component: FilesButton });
registerSlot("archive.header", { id: "files", component: FilesButton });
