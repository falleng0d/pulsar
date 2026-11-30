import { homedir } from "node:os";
import { join } from "node:path";
import type { FileState, UsageRecord } from "./parse.ts";

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
export const KIMI_USAGE_SESSION = new RegExp(`^session_${UUID}$`, "i");
const STEP_ID = new RegExp(`^${UUID}$`, "i");

export function kimiUsageDir() {
	return join(
		process.env.KIMI_CODE_HOME || join(homedir(), ".kimi-code"),
		"sessions",
	);
}

type Json = Record<string, unknown>;
const object = (v: unknown): Json | null =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
const count = (n: unknown) =>
	typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;

function counts(v: unknown) {
	const u = object(v);
	if (!u) return null;
	const input = count(u.inputOther);
	const output = count(u.output);
	const read = count(u.inputCacheRead ?? 0);
	const write = count(u.inputCacheCreation ?? 0);
	if (input === null || output === null || read === null || write === null)
		return null;
	return { input, output, cacheRead: read, cacheWriteUnspecified: write };
}

/** Attribute a ledger entry to its exact completed model step, not the last model in the turn. */
export function kimiUsageLine(
	line: string,
	state: FileState,
): UsageRecord | null {
	if (
		!line.includes('"usage.record"') &&
		!line.includes('"context.append_loop_event"')
	)
		return null;
	let row: Json | null;
	try {
		row = object(JSON.parse(line));
	} catch {
		return null;
	}
	if (row?.agentId !== "main") return null;
	if (row.type === "usage.record") {
		delete state.kimiUsage;
		const { model, time } = row;
		const usage = counts(row.usage);
		if (
			row.usageScope === "turn" &&
			state.kimiStep &&
			typeof model === "string" &&
			model.length > 0 &&
			model.length <= 200 &&
			!/\p{Cc}/u.test(model) &&
			typeof time === "number" &&
			Number.isSafeInteger(time) &&
			time > 0 &&
			usage
		)
			state.kimiUsage = {
				model,
				t: time,
				...usage,
				cacheWrite5m: 0,
				cacheWrite1h: 0,
				dedupeId: state.kimiStep,
			};
		return null;
	}
	if (row.type !== "context.append_loop_event") return null;
	const event = object(row.event);
	if (!event) return null;
	if (event.type === "step.begin") {
		delete state.kimiUsage;
		state.kimiStep =
			typeof event.uuid === "string" && STEP_ID.test(event.uuid)
				? event.uuid
				: undefined;
		return null;
	}
	if (event.type !== "step.end") return null;
	const record = state.kimiUsage;
	delete state.kimiStep;
	delete state.kimiUsage;
	const usage = counts(event.usage);
	if (
		!record ||
		event.uuid !== record.dedupeId ||
		!usage ||
		record.input !== usage.input ||
		record.output !== usage.output ||
		record.cacheRead !== usage.cacheRead ||
		record.cacheWriteUnspecified !== usage.cacheWriteUnspecified ||
		!Object.values(usage).some(Boolean)
	)
		return null;
	state.model = record.model;
	return record;
}
