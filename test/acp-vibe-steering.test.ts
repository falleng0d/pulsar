import { expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	vibeSteeringCommand,
	windowsLauncherScript,
} from "../src/harnesses/acp-vibe-steering.ts";

const STOCK = `# -*- coding: utf-8 -*-
import sys
from vibe.acp.entrypoint import main
if __name__ == "__main__":
    if sys.argv[0].endswith("-script.pyw"):
        sys.argv[0] = sys.argv[0][:-11]
    elif sys.argv[0].endswith(".exe"):
        sys.argv[0] = sys.argv[0][:-4]
    sys.exit(main())
`;

/** A zip holding one stored file, its offsets relative to its own start. */
function zip(name: string, text: string): Buffer {
	const data = Buffer.from(text);
	const file = Buffer.from(name);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt32LE(data.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(file.length, 26);
	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0);
	central.writeUInt32LE(data.length, 20);
	central.writeUInt32LE(data.length, 24);
	central.writeUInt16LE(file.length, 28);
	const body = Buffer.concat([local, file, data]);
	const cd = Buffer.concat([central, file]);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(cd.length, 12);
	end.writeUInt32LE(body.length, 16);
	return Buffer.concat([body, cd, end]);
}

const PE = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(510)]);
const PYTHON =
	"C:\\Users\\me\\AppData\\Roaming\\uv\\tools\\mistral-vibe\\Scripts\\python.exe";

/** uv: launcher, zip(`#!python` + script), the python path, its length, `UVSC`. */
function uvLauncher(script = STOCK, python = PYTHON): Buffer {
	const path = Buffer.from(python);
	const length = Buffer.alloc(4);
	length.writeUInt32LE(path.length);
	return Buffer.concat([
		PE,
		zip("__main__.py", `#!${python}\r\n${script.replaceAll("\n", "\r\n")}`),
		path,
		length,
		Buffer.from("UVSC"),
	]);
}

test("Windows launchers: the Python and script uv and pip put inside vibe-acp.exe", () => {
	expect(windowsLauncherScript(uvLauncher())).toEqual({
		python: PYTHON,
		script: STOCK,
	});
	// pip's distlib: the `#!python` line comes before the zip.
	expect(
		windowsLauncherScript(
			Buffer.concat([
				PE,
				Buffer.from(`#!"${PYTHON}"\r\n`),
				zip("__main__.py", STOCK),
			]),
		),
	).toEqual({ python: PYTHON, script: STOCK });
	// A script whose `#!` line names another Python than the trailer is refused.
	const mismatched = uvLauncher();
	mismatched.write("D", mismatched.length - 8 - PYTHON.length);
	expect(windowsLauncherScript(mismatched)).toBeNull();
	// Other archives or plain programs are not launchers.
	expect(
		windowsLauncherScript(Buffer.concat([PE, zip("other.py", STOCK)])),
	).toBeNull();
	expect(windowsLauncherScript(PE)).toBeNull();
});

test.if(process.platform === "win32")(
	"Windows: a stock vibe-acp.exe is steered under its own Python; a custom one is not",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "pulsar-vibe-exe-"));
		try {
			const python = join(dir, "python.exe");
			await writeFile(python, "");
			await writeFile(join(dir, "vibe-acp.exe"), uvLauncher(STOCK, python));
			const command = await vibeSteeringCommand("vibe-acp", [], dir, dir);
			expect(command?.[0]).toBe(python);
			expect(command?.[1].at(-1)).toBe(join(dir, "vibe-acp.exe"));
			expect(
				await vibeSteeringCommand("vibe-acp", ["--setup"], dir, dir),
			).toBeUndefined();
			await writeFile(
				join(dir, "vibe-acp.exe"),
				uvLauncher(STOCK.replace("main()", "custom()"), python),
			);
			expect(
				await vibeSteeringCommand("vibe-acp", [], dir, dir),
			).toBeUndefined();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
);

// The text console script pip and uv write on macOS and Linux.
test.skipIf(process.platform === "win32")(
	"Vibe keeps custom wrappers and explicit arguments on stock ACP",
	async () => {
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
			expect(
				await vibeSteeringCommand("vibe-acp", [], dir, dir),
			).toBeUndefined();
			await writeFile(script, stock.replaceAll('"', "'"));
			expect((await vibeSteeringCommand("vibe-acp", [], dir, dir))?.[0]).toBe(
				python,
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	},
);
