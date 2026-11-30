import { expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vibeSteeringCommand } from "../src/harnesses/acp-vibe-steering.ts";

test("Vibe keeps custom wrappers and explicit arguments on stock ACP", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-vibe-script-"));
	try {
		const python = join(dir, "python3.14");
		const script = join(dir, "vibe-acp");
		await symlink(process.execPath, python);
		const stock = `#!${python}
# -*- coding: utf-8 -*-
import sys
from vibe.acp.entrypoint import main
if __name__ == "__main__":
    if sys.argv[0].endswith("-script.pyw"):
        sys.argv[0] = sys.argv[0][:-11]
    elif sys.argv[0].endswith(".exe"):
        sys.argv[0] = sys.argv[0][:-4]
    sys.exit(main())
`;
		await writeFile(script, stock, { mode: 0o700 });
		const command = await vibeSteeringCommand("vibe-acp", [], dir, dir);
		expect(command?.[0]).toBe(python);
		expect(command?.[1].at(-1)).toBe(script);
		expect(
			await vibeSteeringCommand("vibe-acp", ["--setup"], dir, dir),
		).toBeUndefined();
		await writeFile(
			script,
			stock.replace("import sys", "import sys\ninitialize_custom_profile()"),
		);
		expect(await vibeSteeringCommand("vibe-acp", [], dir, dir)).toBeUndefined();
		await writeFile(script, stock.replaceAll('"', "'"));
		expect((await vibeSteeringCommand("vibe-acp", [], dir, dir))?.[0]).toBe(
			python,
		);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
