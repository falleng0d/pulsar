import { expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpToolScopes } from "../src/harnesses/acp-tool-scope.ts";
import { prepareKiloPlugin } from "../src/harnesses/kilo-plugin.ts";
import { kiloToolClaim } from "../src/harnesses/kilo-tool-scope.ts";

test("Kilo signs the actual host tool, input and ancestry once without a shell credential", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pulsar-kilo-scope-"));
	const root = "ses_11111111",
		child = "ses_22222222",
		sibling = "ses_33333333",
		key = crypto.randomUUID();
	try {
		const env = {
			KILO_CONFIG_CONTENT: JSON.stringify({
				plugin: ["existing"],
				theme: "dark",
			}),
		};
		expect(await prepareKiloPlugin(env, dir, key)).toBe(true);
		const config = JSON.parse(env.KILO_CONFIG_CONTENT);
		expect(config.theme).toBe("dark");
		expect(config.plugin[0]).toBe("existing");
		expect(JSON.stringify(env)).not.toContain(key);
		const factory = (await import(config.plugin[1])).default;
		await expect(stat(join(dir, "plugin-key"))).rejects.toThrow();
		const plugin = await factory({
			client: {
				session: {
					get: async ({ path: { id } }: { path: { id: string } }) => ({
						data: { id, parentID: id === root ? null : root },
					}),
				},
			},
		});
		const args = {
			to: sibling,
			body: "A message",
			_pulsarKilo: { path: [sibling] },
		};
		await plugin["tool.execute.before"](
			{ sessionID: child, tool: "pulsar_send" },
			{ args },
		);
		const claim = kiloToolClaim(key, root, "send", args)!;
		expect(claim.path).toEqual([root, child]);
		expect(
			kiloToolClaim(key, root, "send", { ...args, body: "Different" }),
		).toBeUndefined();
		expect(kiloToolClaim(key, root, "inbox", args)).toBeUndefined();
		expect(kiloToolClaim(key, sibling, "send", args)).toBeUndefined();
		expect(
			kiloToolClaim(key, root, "send", {
				...args,
				_pulsarKilo: { ...args._pulsarKilo, path: [root, sibling] },
			}),
		).toBeUndefined();
		const scopes = new AcpToolScopes(key);
		const consume = (path: string[]) =>
			scopes.consumeHostClaim(
				JSON.stringify(path),
				claim.callId,
				claim.proof,
				"send",
				/^ses_[A-Za-z0-9]+$/,
			);
		expect(consume([root, sibling])).toBeUndefined();
		expect(consume(claim.path)).toBe(child);
		expect(consume(claim.path)).toBeUndefined();
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
