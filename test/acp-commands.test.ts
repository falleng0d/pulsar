import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AcpCommandCatalog } from "../src/harnesses/acp-commands.ts";
import type { CommandEntry } from "../src/http/wire.ts";

function advertised(
	name: string,
	description = "A workspace skill",
	args?: string,
): CommandEntry {
	return { name, description, source: "agent", args };
}

test("managed skills retain provider authority and qualify verified native syntax", async () => {
	const home = await mkdtemp(join(tmpdir(), "pulsar-acp-skills-"));
	try {
		const cwd = join(home, "workspace");
		for (const name of ["review-branch", "disabled", "user-command"]) {
			const path = join(cwd, ".kilo", "skills", name, "SKILL.md");
			await mkdir(dirname(path), { recursive: true });
			await writeFile(
				path,
				`---\nname: ${name}\ndescription: A workspace skill\n---\nExample.\n`,
			);
		}
		const kilo = new AcpCommandCatalog({ harness: "kilo", cwd, home });
		await kilo.refresh();
		const entries = kilo.list([
			advertised("review-branch"),
			advertised("user-command", "The provider command with the same name"),
			advertised("user-command:skill"),
		]);
		expect(entries.get("review-branch")).toEqual({
			entry: { ...advertised("review-branch"), skill: true },
		});
		expect(entries.get("user-command")?.entry.skill).toBeUndefined();
		expect(entries.get("user-command:skill")?.entry.skill).toBe(true);
		expect(entries.has("disabled")).toBe(false);
		expect(kilo.list([]).size).toBe(0);

		const command = advertised(
			"test",
			"An advertised command",
			"instructions for the skill",
		);
		const vibe = new AcpCommandCatalog({ harness: "mistral-vibe", cwd, home });
		expect(vibe.list([command]).get("test")).toEqual({
			entry: { ...command, skill: true },
		});
		const other = new AcpCommandCatalog({ harness: "opencode", cwd, home });
		await other.refresh();
		expect(other.list([command]).get("test")?.entry.skill).toBeUndefined();
		expect(
			other.list([advertised("user-command:skill")]).get("user-command:skill")
				?.entry.skill,
		).toBeUndefined();
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});

test("Dirac annotates only provider-advertised skills matching its native roots", async () => {
	const home = await mkdtemp(join(tmpdir(), "dirac-skills-"));
	try {
		const cwd = join(home, "work");
		for (const [root, prefix, name] of [
			[cwd, ".diracrules", "review"],
			[home, ".agents", "shared"],
			[cwd, ".claude", "disabled"],
			[cwd, ".kilo", "wrong"],
		] as const) {
			const path = join(root, prefix, "skills", name, "SKILL.md");
			await mkdir(dirname(path), { recursive: true });
			await writeFile(
				path,
				`---\nname: ${name}\ndescription: A workspace skill\n---\nInspect.\n`,
			);
		}
		const catalog = new AcpCommandCatalog({ harness: "dirac", cwd, home });
		await catalog.refresh();
		const entries = catalog.list(
			["review", "shared", "wrong", "config:skill"].map((name) =>
				advertised(name),
			),
		);
		expect(
			[...entries.values()]
				.filter((c) => c.entry.skill)
				.map((c) => c.entry.name),
		).toEqual(["review", "shared"]);
		expect(entries.has("disabled")).toBeFalse();
		expect(
			catalog
				.list([advertised("review", "Command with the same name")])
				.get("review")?.entry.skill,
		).toBeUndefined();
	} finally {
		await rm(home, { recursive: true, force: true });
	}
});
