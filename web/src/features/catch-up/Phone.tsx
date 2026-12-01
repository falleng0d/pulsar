import { PageShell } from "../../mobile/ui/PageShell.tsx";
import { Feed } from "./CatchUp.tsx";
export default function CatchUpPhone() {
	return (
		<PageShell title="Catch up" route={{ view: "page", name: "catch-up" }}>
			<Feed />
		</PageShell>
	);
}
