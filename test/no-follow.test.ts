import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNoFollow } from "../src/no-follow.ts";

const dir = mkdtempSync(join(tmpdir(), "pulsar-nofollow-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("a regular file opens; a link to one is refused (ELOOP), on Windows too", async () => {
	const target = join(dir, "real.txt");
	writeFileSync(target, "secret");
	const file = await openNoFollow(target);
	expect((await file.readFile()).toString()).toBe("secret");
	await file.close();

	const link = join(dir, "link.txt");
	try {
		symlinkSync(target, link, "file");
	} catch {
		// Windows without the symlink right (no Developer Mode): nothing to test.
		return;
	}
	await expect(openNoFollow(link)).rejects.toMatchObject({ code: "ELOOP" });
	await expect(openNoFollow(join(dir, "missing"))).rejects.toMatchObject({
		code: "ENOENT",
	});
});
