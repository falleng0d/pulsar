import { lazy } from "../../lib/lazy.tsx";
import { registerPage } from "../../lib/registry.tsx";

registerPage({
	name: "catch-up",
	desktop: lazy(() => import("./CatchUp.tsx")),
	phone: lazy(() => import("./Phone.tsx")),
});
