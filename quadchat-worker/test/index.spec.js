import {
	env,
	createExecutionContext,
	waitOnExecutionContext,
	SELF,
	runInDurableObject,
} from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import worker, {
	buildAutoMuteWrite,
	buildBadMessageWrite,
	buildJinxMuteWrite,
	buildGenerationCheckedJinxWrite,
	remainingJinxWrites,
	buildSpamIncidentWrite,
	checkProfanity,
	channelMasterKeyConfig,
	findAdminBlockedTerms,
	getSpamMuteEscalation,
	getShortMessageRule,
	normalizeSpacedProfanityCandidates,
	sha256Hex,
} from "../src";

it("prefers the production channel key and logs fallback without revealing keys", () => {
	const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
	try {
		const prod = btoa(String.fromCharCode(...new Uint8Array(32).fill(1)));
		const alpha = btoa(String.fromCharCode(...new Uint8Array(32).fill(2)));
		const config = channelMasterKeyConfig({ PRODUCTION_CHANNEL_MASTER_KEY: prod, ALPHA_CHANNEL_MASTER_KEY: alpha });
		expect(config.masterKey[0]).toBe(1);
		expect(config.fallbackMasterKey[0][0]).toBe(2);
		config.onFallback(0);
		expect(spy).toHaveBeenCalledWith("[CHANNEL-KEY] Decrypted channel key using ALPHA_CHANNEL_MASTER_KEY fallback.");
		spy.mockClear();
		expect(channelMasterKeyConfig({ ALPHA_CHANNEL_MASTER_KEY: alpha }).masterKey[0]).toBe(2);
		expect(spy).toHaveBeenCalledWith("[CHANNEL-KEY] PRODUCTION_CHANNEL_MASTER_KEY unavailable; using ALPHA_CHANNEL_MASTER_KEY.");
		expect(() => channelMasterKeyConfig({ PRODUCTION_CHANNEL_MASTER_KEY: "bad", ALPHA_CHANNEL_MASTER_KEY: alpha })).toThrow();
	} finally {
		spy.mockRestore();
	}
});

it("limits jinx mute writes to the jinx field", () => {
	const write = buildJinxMuteWrite({ project_id: "example" }, "user-1", true);
	expect(write.update.fields).toEqual({ jinxMuted: { booleanValue: true } });
	expect(write.updateMask.fieldPaths).toEqual(["jinxMuted"]);
	expect(write.currentDocument).toEqual({ exists: true });
});

it("guards jinx writes with the Firestore profile version", () => {
	const updateTime = "2026-12-03T00:00:00.000Z";
	const write = buildGenerationCheckedJinxWrite({ project_id: "example" }, "user-1", false, "generation-1", updateTime);
	expect(write.currentDocument).toEqual({ updateTime });
	expect(write.updateMask.fieldPaths).toEqual(["jinxMuted", "jinxGeneration"]);
	expect(write.update.fields).toEqual({
		jinxMuted: { booleanValue: false },
		jinxGeneration: { stringValue: "generation-1" }
	});
});

it("preserves a newer mute for the same user after an older write completes", () => {
	const written = [{ uid: "user-1", generation: "old" }];
	const current = [...written, { uid: "user-1", generation: "new" }];
	expect(remainingJinxWrites(current, written)).toEqual([{ uid: "user-1", generation: "new" }]);
});

describe("QuadChat Presence worker", () => {
	it("responds with a status banner (unit style)", async () => {
		const request = new Request("http://example.com");
		// Create an empty context to pass to `worker.fetch()`.
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);
		// Wait for all `Promise`s passed to `ctx.waitUntil()` to settle before running test assertions
		await waitOnExecutionContext(ctx);
		expect(await response.text()).toMatchInlineSnapshot(
			`"QuadChat Presence Server running"`,
		);
	});

	it("responds with a status banner (integration style)", async () => {
		const response = await SELF.fetch("http://example.com");
		expect(await response.text()).toMatchInlineSnapshot(
			`"QuadChat Presence Server running"`,
		);
	});
});

describe("Swear filter standalone detection", () => {
	it("flags a standalone profane word even with punctuation", () => {
		expect(checkProfanity("you (shit) now")).toEqual(["shit"]);
		expect(checkProfanity("i hate shit, seriously")).toEqual(
			["shit"],
		);
		expect(checkProfanity("shit")).toEqual(["shit"]);
	});

	it("does not flag the word embedded in a keyboard smash", () => {
		expect(
			checkProfanity("fhrsogrsgosdj(shit)reijgwsldkmg"),
		).toEqual([]);
		expect(
			checkProfanity("FHR SOGRS GOSDJ(SHIT)REIJGWSLDKMG"),
		).toEqual([]);
	});

	it("flags derived shout-phrases but leaves clean text alone", () => {
		expect(checkProfanity("you are a shithead")).toEqual(["shithead"]);
		expect(checkProfanity("this is class time")).toEqual([]);
		expect(checkProfanity("password123")).toEqual([]);
	});

	it("supports list phrases, repeated letters, and case", () => {
		expect(checkProfanity("a (BLOW JOB)!")).toContain("blow job");
		expect(checkProfanity("FUUUCK")).toContain("fuuuck");
		expect(checkProfanity("hello world")).toEqual([]);
	});
});

describe("Moderation CORS", () => {
	it("allows both production app origins", async () => {
		for (const origin of ["https://quad-chat.com", "https://quadchat-cf697.web.app"]) {
			const response = await worker.fetch(
				new Request("https://quadchat-worker.ariqipraditya.workers.dev/moderate", {
					method: "OPTIONS",
					headers: { Origin: origin },
				}),
				env,
				createExecutionContext(),
			);
			expect(response.status).toBe(204);
			expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
			expect(response.headers.get("Vary")).toBe("Origin");
		}
	});

	it("normalizes deliberately spaced words before provider matching", () => {
		expect(normalizeSpacedProfanityCandidates("s h i t")).toBe("shit");
		expect(normalizeSpacedProfanityCandidates("sh it")).toBe("shit");
		expect(normalizeSpacedProfanityCandidates("W O R D")).toBe("WORD");
		expect(checkProfanity("s h i t")).toEqual(["shit"]);
	});

	it("does not merge normal words or embedded text", () => {
		expect(normalizeSpacedProfanityCandidates("this is class time")).toBe("this is class time");
		expect(normalizeSpacedProfanityCandidates("a normal sentence")).toBe("a normal sentence");
		expect(normalizeSpacedProfanityCandidates("fhrsogrsgosdj(shit)reijgwsldkmg"))
			.toBe("fhrsogrsgosdj(shit)reijgwsldkmg");
	});

	it("blocks the admin-selected fu term after spaced-word normalization", () => {
		expect(findAdminBlockedTerms(normalizeSpacedProfanityCandidates("F u"))).toEqual(["fu"]);
		expect(findAdminBlockedTerms("fu!")).toEqual(["fu"]);
		expect(findAdminBlockedTerms("fun")).toEqual([]);
	});
});

describe("Moderation Firestore writes", () => {
	it("keeps write masks and transforms alongside the document update", () => {
		const account = { project_id: "quadchat-cf697" };
		const writes = [
			buildBadMessageWrite(account, "user", "bad text", "group", ["word"]),
			buildAutoMuteWrite(account, "user"),
			buildSpamIncidentWrite(account, "user", "fast text", "group", 5, 10),
		];

		for (const write of writes) {
			expect(write.updateMask).toBeDefined();
			expect(write.updateTransforms).toBeDefined();
			expect(write.update.updateMask).toBeUndefined();
			expect(write.update.updateTransforms).toBeUndefined();
		}
	});
});

describe("Companion pairing codes", () => {
	it("redeems a PKCE code exactly once", async () => {
		const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
		const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
			.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		const code = `pairing-test-${crypto.randomUUID()}`;
		const pairing = env.PAIRING_CODE.get(env.PAIRING_CODE.idFromName(code));
		await pairing.create({ userId: "test-user", codeChallenge: challenge, expiresAt: Date.now() + 60_000 });
		expect(await pairing.redeem({ codeVerifier: verifier })).toEqual({ userId: "test-user" });
		expect(await pairing.redeem({ codeVerifier: verifier })).toBeNull();
	});

	it("hashes device secrets without retaining their plaintext", async () => {
		const hash = await sha256Hex("device-secret");
		expect(hash).toHaveLength(64);
		expect(hash).not.toContain("device-secret");
	});
});

describe("Spam rate limiter", () => {
	it("uses safe defaults and validates configurable short-message settings", () => {
		expect(getShortMessageRule()).toEqual({ limit: 5, length: 3, windowSeconds: 8 });
		expect(getShortMessageRule({ fields: {
			shortMessageLimit: { integerValue: "7" }, shortMessageLength: { integerValue: "4" },
			shortMessageWindowSeconds: { integerValue: "10" }
		} })).toEqual({ limit: 7, length: 4, windowSeconds: 10 });
		expect(getShortMessageRule({ fields: {
			shortMessageLimit: { integerValue: "0" }, shortMessageLength: { integerValue: "501" },
			shortMessageWindowSeconds: { integerValue: "3601" }
		} })).toEqual({ limit: 5, length: 3, windowSeconds: 8 });
	});

	it("flags the sixth short message, but not longer messages", async () => {
		const limiter = env.PRESENCE.get(env.PRESENCE.idFromName(`short:test-${crypto.randomUUID()}`));
		const record = (text) => limiter.recordMessage({
			rateLimit: 100, rateWindowMs: 1000, text, textLength: Array.from(text).length,
			duplicateLimit: 100, duplicateWindowMs: 60000,
			shortLimit: 5, shortLength: 3, shortWindowMs: 8000
		});
		for (const text of ["a", "bb", "ccc", "d", "😀"]) expect((await record(text)).isSpam).toBe(false);
		expect((await record("long")).isSpam).toBe(false);
		expect(await record("ee")).toMatchObject({ isSpam: true, reason: "short" });
	});

	it("expires short-message counts independently and honors custom thresholds", async () => {
		const limiter = env.PRESENCE.get(env.PRESENCE.idFromName(`short-window:test-${crypto.randomUUID()}`));
		await runInDurableObject(limiter, async (_instance, state) => {
			await state.storage.put("messages", [
				{ at: Date.now() - 9000, text: "old", length: 3 },
				{ at: Date.now() - 1000, text: "four", length: 4 }
			]);
		});
		const record = (text) => limiter.recordMessage({
			rateLimit: 100, rateWindowMs: 1000, text, textLength: text.length,
			duplicateLimit: 100, duplicateWindowMs: 60000,
			shortLimit: 2, shortLength: 4, shortWindowMs: 8000
		});
		expect((await record("a")).isSpam).toBe(false);
		expect(await record("b")).toMatchObject({ isSpam: true, reason: "short" });
	});

	it("allows the configured number of messages, then flags the next one", async () => {
		const limiter = env.PRESENCE.get(
			env.PRESENCE.idFromName(`spam:test-${crypto.randomUUID()}`),
		);
		const record = (text) => limiter.recordMessage({ rateLimit: 3, rateWindowMs: 1_000, text, duplicateLimit: 10, duplicateWindowMs: 60_000 });
		expect((await record("one")).isSpam).toBe(false);
		expect((await record("two")).isSpam).toBe(false);
		expect((await record("three")).isSpam).toBe(false);
		expect((await record("four")).isSpam).toBe(true);
	});

	it("flags repeated identical messages separately from the rate limit", async () => {
		const limiter = env.PRESENCE.get(
			env.PRESENCE.idFromName(`duplicate:test-${crypto.randomUUID()}`),
		);
		const record = () => limiter.recordMessage({ rateLimit: 10, rateWindowMs: 1_000, text: "same", duplicateLimit: 2, duplicateWindowMs: 60_000 });
		expect((await record()).isSpam).toBe(false);
		expect((await record()).isSpam).toBe(false);
		expect(await record()).toMatchObject({ isSpam: true, reason: "duplicate" });
	});

	it("escalates from ten seconds to a capped 24-hour mute", () => {
		expect(getSpamMuteEscalation(0)).toMatchObject({ ms: 10_000, label: "10 seconds", nextLevel: 1 });
		expect(getSpamMuteEscalation(1)).toMatchObject({ ms: 30_000, label: "30 seconds", nextLevel: 2 });
		expect(getSpamMuteEscalation(11)).toMatchObject({ ms: 18 * 60 * 60_000, label: "18 hours", nextLevel: 12 });
		expect(getSpamMuteEscalation(12)).toMatchObject({ ms: 24 * 60 * 60_000, label: "24 hours", nextLevel: 12 });
		expect(getSpamMuteEscalation(99)).toMatchObject({ ms: 24 * 60 * 60_000, nextLevel: 12 });
	});
});
