import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Loaded before every test file (bunfig.toml). Daemons that tests start, in
 * process or as child processes (which inherit this), never show the
 * operating system's presence prompt: the switch only removes that way to
 * ask (src/presence/native.ts), so checks fall back to the app's passkey.
 */
process.env.PULSAR_NATIVE_PRESENCE = "off";
/**
 * Idle shows at once in tests (src/service/registry.ts holds it a few seconds
 * in real use); tests of that hold set `idleSettleMs` themselves.
 */
process.env.PULSAR_IDLE_SETTLE_MS = "0";
/**
 * Windows finds the home folder through USERPROFILE and ignores HOME, so a
 * test that points HOME at a temp folder would still edit the real agent
 * configs. Every test process on Windows starts in a temp profile instead;
 * child processes inherit it. Tests that set HOME set USERPROFILE with it
 * (`homeEnv` in test/helpers.ts).
 */
if (process.platform === "win32" && !process.env.PULSAR_TEST_PROFILE) {
	const profile = mkdtempSync(join(tmpdir(), "pulsar-profile-"));
	process.env.PULSAR_TEST_PROFILE = profile;
	process.env.USERPROFILE = profile;
	process.env.HOME = profile;
	process.on("exit", () => rmSync(profile, { recursive: true, force: true }));
}
/**
 * Windows reads the process table from the system, where a fake `ps` on
 * PATH changes nothing: tests would see the operator's real agents and
 * OpenCode service, and drive them. The table shows each test only its own
 * process tree (src/win-processes.ts `scopeToTree`); children inherit it.
 */
if (process.platform === "win32")
	process.env.PULSAR_TEST_PROCESS_ROOT ??= String(process.pid);
