import "sonner/dist/styles.css";
import "../styles/toasts.css";
import { useEffect } from "react";
import { Toaster, toast } from "sonner";
import { promptOnScreen } from "../approval/focus.ts";
import { route } from "../lib/router.ts";
import { observer } from "../lib/signals.ts";
import { toasterReady } from "../lib/toast.ts";

/** Sonner's toaster, styled from our tokens (styles/toasts.css). */
function ToasterHost({ mobile }: { mobile: boolean }) {
	// Runs after the Toaster's own effect has subscribed, so no toast is lost.
	useEffect(() => toasterReady(toast), []);
	const page = route.value;
	const showAbovePrompt =
		mobile &&
		(page.view === "approval" ||
			page.view === "agent" ||
			page.view === "subagent") &&
		promptOnScreen.value === page.id;
	return (
		<Toaster
			className="p-toaster"
			position={
				mobile
					? showAbovePrompt
						? "top-center"
						: "bottom-center"
					: "bottom-right"
			}
			// Colors come from our tokens, which follow the theme themselves.
			theme="light"
			mobileOffset={{ bottom: 88, top: "calc(var(--sat, 0px) + 56px)" }}
			toastOptions={{ className: "p-toast-card" }}
			containerAriaLabel="Notifications"
		/>
	);
}

export default observer(ToasterHost);
