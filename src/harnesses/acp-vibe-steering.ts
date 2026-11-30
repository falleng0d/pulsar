import { constants } from "node:fs";
import { access, open } from "node:fs/promises";
import { basename, delimiter, isAbsolute, resolve } from "node:path";

export const VIBE_STEER_METHOD = "_pulsar/vibe/steer";
export const VIBE_STEER_CAPABILITY = "pulsar.vibe.activeSteer";

// Keep the vendor's normal boot and ACP lifecycle. Only the pinned Python
// distribution has the in-process owner and turn contracts used here.
const launcher = `
import os
import runpy
import sys
from vibe import __version__

if __version__ != "3.1.5":
    os.execv(sys.argv[1], sys.argv[1:])

if __version__ == "3.1.5":
    import asyncio
    from contextvars import ContextVar
    from uuid import UUID
    from pydantic import TypeAdapter
    from acp.helpers import ContentBlock
    from vibe.acp import agent
    from vibe.acp.content import project_prompt
    from vibe.app_server import session as native
    from vibe.app_server.events import StatsUpdated

    blocks = TypeAdapter(list[ContentBlock])
    prompt_stats = ContextVar("pulsar_prompt_stats", default=None)

    class PulsarVibeAgent(agent.VibeAcpAgent):
        async def initialize(self, *args, **kwargs):
            result = await super().initialize(*args, **kwargs)
            result.field_meta = {
                **(result.field_meta or {}),
                "${VIBE_STEER_CAPABILITY}": True,
            }
            return result

        async def prompt(self, session_id, prompt, **kwargs):
            # Stats updates on the foreground prompt's own event stream are
            # distinct from unsolicited jobs, load replay and config changes.
            flight = (asyncio.current_task(), session_id, [])
            token = prompt_stats.set(flight)
            try:
                result = await super().prompt(session_id, prompt, **kwargs)
                result.field_meta = {
                    **(result.field_meta or {}),
                    "pulsar.vibe.turnStats": flight[2],
                }
                return result
            finally:
                prompt_stats.reset(token)

        async def _forward_event(self, session, event):
            flight = prompt_stats.get()
            if (
                isinstance(event, StatsUpdated) and flight is not None
                and flight[0] is asyncio.current_task() and flight[1] == session.id
                and session.app_server._consumed_turn_id is not None
                and len(flight[2]) <= 256
            ):
                stats = event.params.stats
                sample = [
                    stats.session_prompt_tokens,
                    stats.session_completion_tokens,
                    stats.session_cached_tokens,
                    stats.last_turn_prompt_tokens,
                    stats.last_turn_completion_tokens,
                    stats.last_turn_cached_tokens,
                ]
                if not flight[2] or sample != flight[2][-1]:
                    flight[2].append(sample)
            await super()._forward_event(session, event)

        async def ext_method(self, method, params):
            if method != "${VIBE_STEER_METHOD.slice(1)}":
                return await super().ext_method(method, params)
            app = self._get_session(params["sessionId"]).app_server
            # This is the turn consumed by session/prompt's own event stream.
            # A scheduled/background turn is never a candidate for steering.
            if app._starting_turn:
                await app._turn_started.wait()
            expected = app._consumed_turn_id
            if expected is None:
                return {"outcome": "promptRequired", "reason": "noRunningTurn"}
            content = project_prompt(blocks.validate_python(params["prompt"]))
            client = await app._ensure_attached()
            if app._consumed_turn_id != expected:
                return {"outcome": "promptRequired", "reason": "noRunningTurn"}
            try:
                raw = await client.request(
                    "turn/steer",
                    native.TurnSteerParams(
                        session_id=app.session_id,
                        expected_turn_id=expected,
                        message=native._content_blocks(content.text, content.images, content.resources),
                        client_user_message_id=str(UUID(params["inputId"])),
                    ),
                    wait_for_incoming=True,
                )
            except native.AppServerResponseError as exc:
                if app._interrupt_already_settled(exc):
                    return {"outcome": "promptRequired", "reason": "noRunningTurn"}
                raise
            if isinstance(raw, dict) and raw.get("accepted") is True:
                return {"outcome": "injected"}
            return {}

    agent.VibeAcpAgent = PulsarVibeAgent

sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
`;

const stockConsoleScript = `# -*- coding: utf-8 -*-
import sys
from vibe.acp.entrypoint import main
if __name__ == "__main__":
    if sys.argv[0].endswith("-script.pyw"):
        sys.argv[0] = sys.argv[0][:-11]
    elif sys.argv[0].endswith(".exe"):
        sys.argv[0] = sys.argv[0][:-4]
    sys.exit(main())
`;

/** Recognize the stock pip/uv console script without executing shell wrappers. */
export async function vibeSteeringCommand(
	command: string,
	args: string[],
	cwd: string,
	path: string,
): Promise<[string, string[]] | undefined> {
	if (args.length || basename(command) !== "vibe-acp") return;
	const candidates = command.includes("/")
		? [resolve(cwd, command)]
		: path.split(delimiter).map((dir) => resolve(cwd, dir, command));
	for (const candidate of candidates) {
		try {
			await access(candidate, constants.X_OK);
		} catch {
			continue;
		}
		// Inspect only the same first executable that spawn would use.
		const file = await open(
			candidate,
			constants.O_RDONLY | constants.O_NONBLOCK,
		).catch(() => undefined);
		if (!file) return;
		try {
			const stat = await file.stat();
			if (!stat.isFile()) continue;
			if (!stat.size || stat.size > 4096) return;
			const { bytesRead, buffer } = await file.read(Buffer.alloc(4097));
			if (bytesRead > 4096) return;
			const value = buffer
				.toString("utf8", 0, bytesRead)
				.replaceAll("\r\n", "\n");
			const shebang = /^#!([^\r\n]+)\r?\n/.exec(value)?.[1];
			if (
				!shebang ||
				!isAbsolute(shebang) ||
				!/\/python(?:\d+(?:\.\d+)?)?$/.test(shebang) ||
				value.slice(value.indexOf("\n") + 1).replaceAll("'", '"') !==
					stockConsoleScript
			)
				return;
			await access(shebang, constants.X_OK);
			return [shebang, ["-P", "-c", launcher, candidate]];
		} catch {
			return;
		} finally {
			await file.close();
		}
	}
}
