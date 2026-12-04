import { afterAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDir, privateAclArgs } from "../src/paths.ts";

const root = mkdtempSync(join(tmpdir(), "pulsar-private-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

test("the private access list: this user, SYSTEM and Administrators, nothing inherited", () => {
	expect(privateAclArgs("D:\\state", "HOST\\me")).toEqual([
		"D:\\state",
		"/inheritance:r",
		"/grant:r",
		"HOST\\me:(OI)(CI)F",
		"*S-1-5-18:(OI)(CI)F",
		"*S-1-5-32-544:(OI)(CI)F",
	]);
});

test.if(process.platform === "win32")(
	"a state folder Pulsar creates on Windows is private; an existing one is left alone",
	async () => {
		const acl = (dir: string) =>
			execFileSync("icacls", [dir], { encoding: "utf8" });
		const existing = join(root, "existing");
		mkdirSync(existing);
		const before = acl(existing);
		await ensureDir(existing);
		expect(acl(existing)).toBe(before);

		// The top folder created gets the list; the ones below inherit it.
		const state = join(root, "new", "pulsar");
		await ensureDir(state);
		const top = acl(join(root, "new"));
		expect(top).not.toMatch(/\bEveryone\b|Authenticated Users|\(I\)/);
		expect(top).toContain(process.env.USERNAME ?? "");
		expect(top).toMatch(/\bSYSTEM\b|S-1-5-18/);
		expect(acl(state)).toMatch(/\(I\)/);
	},
);
