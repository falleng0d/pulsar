import type { MessageSearchResponse } from "./api.ts";

const text = {
	complete: "Searched",
	more: "More to search",
	partial: "Some conversations unavailable",
	unavailable: "Could not reach",
	unsupported: "Upgrade needed",
	disabled: "Search off",
};

export function SavedCoverage({
	coverage,
}: {
	coverage: MessageSearchResponse["savedCoverage"];
}) {
	if (!coverage)
		return (
			<span role="status">The search covered some saved conversations.</span>
		);
	return (
		<span role="status">
			{coverage.map(({ machineId, machine, status }, index) => (
				<span key={machineId}>
					{index > 0 ? " · " : ""}
					{machine}: {text[status]}
				</span>
			))}
		</span>
	);
}
