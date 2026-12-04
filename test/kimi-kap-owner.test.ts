import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { newKimiKapOwner } from "../src/harnesses/kimi-kap-owner.ts";
import { UNIX_FIXTURES } from "./helpers.ts";

test("only the verified stock Kimi version and command choose a fresh KAP owner", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-kap-version-")),
		binary = join(dir, UNIX_FIXTURES ? "kimi" : "kimi.cmd");
	try {
		await writeFile(
			binary,
			UNIX_FIXTURES
				? '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\necho "$FIXTURE_VERSION"\n'
				: '@echo off\r\nif not "%~1"=="--version" exit /b 1\r\necho %FIXTURE_VERSION%\r\n',
		);
		if (UNIX_FIXTURES) await chmod(binary, 0o700);
		const env = { FIXTURE_VERSION: "2.8.1" };
		assert.equal(await newKimiKapOwner([binary, "acp"], dir, env), true);
		assert.equal(
			await newKimiKapOwner([binary, "acp"], dir, {
				FIXTURE_VERSION: "1.52.0",
			}),
			false,
		);
		assert.equal(
			await newKimiKapOwner([binary, "acp", "--custom"], dir, env),
			false,
		);
		assert.equal(
			await newKimiKapOwner(["some-adapter", "acp"], dir, env),
			false,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
