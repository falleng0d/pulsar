import { expect, test } from "bun:test";
import { remoteAbsolute } from "../src/service/lookup.ts";

test("another machine's file paths are absolute in their own syntax", () => {
	for (const path of [
		"/home/me/app/src/a.ts",
		"C:\\Projects\\app\\src\\a.ts",
		"c:/Projects/app/src/a.ts",
		"\\\\server\\share\\app\\a.ts",
	])
		expect(remoteAbsolute(path)).toBe(true);
	for (const path of [
		"src/a.ts",
		"C:relative\\a.ts",
		"\\\\server",
		"..\\a.ts",
		"",
	])
		expect(remoteAbsolute(path)).toBe(false);
});
