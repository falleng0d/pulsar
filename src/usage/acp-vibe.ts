type Counters = {
	input: number;
	output: number;
	cached: number;
	total: number;
};

const count = (v: unknown) =>
	typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

function counters(
	input: unknown,
	output: unknown,
	cached: unknown,
	total: unknown,
): Counters | null {
	const i = count(input),
		o = count(output),
		c = count(cached),
		t = count(total);
	return i === null ||
		o === null ||
		c === null ||
		t === null ||
		c > i ||
		i + o !== t
		? null
		: { input: i, output: o, cached: c, total: t };
}

const reading = (value: unknown) =>
	value && typeof value === "object"
		? (value as Record<string, unknown>)
		: null;

interface Flight {
	before: Counters | null;
	update: { counts: Counters; lastTurn: number } | null;
	userId?: string;
	ambiguous?: true;
	steering?: number;
}

/** The verified Vibe 3.1.5 snapshots report cumulative input inclusive of
 * cache reads. The prompt response carries the same counters. Only count a
 * witnessed, isolated difference across one prompt. */
export class VibeAcpUsage {
	private baseline: Counters | null = null;
	private flight?: Flight;

	observe(meta: unknown) {
		const row = reading(meta);
		const next =
			row &&
			counters(
				row.promptTokens,
				row.completionTokens,
				row.cachedTokens,
				row.totalTokens,
			);
		const lastTurn = count(row?.lastTurnTotalTokens);
		if (this.flight) {
			this.flight.update =
				next && lastTurn !== null ? { counts: next, lastTurn } : null;
			return;
		}
		this.baseline = next;
	}

	begin() {
		this.flight = { before: this.baseline, update: null };
		this.baseline = null;
	}

	userMessage(id: unknown) {
		const flight = this.flight;
		if (!flight) {
			this.baseline = null;
			return;
		}
		if (
			typeof id !== "string" ||
			!id ||
			id.length > 200 ||
			(flight.userId && flight.userId !== id)
		)
			flight.ambiguous = true;
		else flight.userId = id;
	}

	/** Withhold an overlapping turn until native steering is explicitly refused. */
	guardSteering() {
		const flight = this.flight;
		if (flight) flight.steering = (flight.steering ?? 0) + 1;
		return () => {
			if (flight?.steering) flight.steering--;
		};
	}

	invalidate() {
		this.baseline = null;
		if (this.flight) this.flight.ambiguous = true;
	}

	finish(value: unknown, stopReason?: string) {
		const flight = this.flight;
		this.flight = undefined;
		const row = reading(value);
		if ((row?.cachedWriteTokens ?? 0) !== 0 || (row?.thoughtTokens ?? 0) !== 0)
			return null;
		const after =
			row &&
			counters(
				row.inputTokens,
				row.outputTokens,
				row.cachedReadTokens ?? 0,
				row.totalTokens,
			);
		if (!flight || !after) return null;
		// A valid response is a baseline for a later prompt, even when the first
		// one followed an unavailable baseline or the provider reset its counters.
		if (!flight.ambiguous || flight.steering) this.baseline = after;
		if (flight.ambiguous || flight.steering) return null;
		const { before, update, userId } = flight;
		if (!before || !update || !userId || stopReason !== "end_turn") return null;
		if (
			after.total !== update.counts.total ||
			after.input !== update.counts.input ||
			after.output !== update.counts.output ||
			after.cached !== update.counts.cached
		)
			return null;
		const total = after.total - before.total;
		const cached = after.cached - before.cached;
		const uncached = after.input - before.input - cached;
		const output = after.output - before.output;
		if (
			total <= 0 ||
			cached < 0 ||
			uncached < 0 ||
			output < 0 ||
			total !== update.lastTurn
		)
			return null;
		return {
			inputTokens: uncached,
			outputTokens: output,
			cachedReadTokens: cached,
			totalTokens: total,
		};
	}
}
