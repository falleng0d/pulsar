import { lazy } from "../../lib/lazy.tsx";
import { registerPage } from "../../lib/registry.tsx";

registerPage({
	name: "broadcast-results",
	desktop: lazy(() => import("./Results.tsx")),
	phone: lazy(() => import("./Phone.tsx")),
});
