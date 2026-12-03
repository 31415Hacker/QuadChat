import {
	env,
	createExecutionContext,
	waitOnExecutionContext,
	SELF,
} from "cloudflare:test";
import { describe, it, expect } from "vitest";
import worker, {
	buildAutoMuteWrite,
	buildBadMessageWrite,
	buildJinxMuteWrite,
	buildGenerationCheckedJinxWrite,
	remainingJinxWrites,
	buildSpamIncidentWrite,
	findStandaloneProfanity,
	findAdminBlockedTerms,
	getSpamMuteEscalation,
	normalizeSpacedProfanityCandidates,
	sha256Hex,
} from "../src";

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
		expect(findStandaloneProfanity("you (shit) now", "you (****) now")).toEqual(["shit"]);
		expect(findStandaloneProfanity("i hate shit, seriously", "i hate ****, seriously")).toEqual(
			["shit"],
		);
		expect(findStandaloneProfanity("shit", "****")).toEqual(["shit"]);
	});

	it("does not flag the word embedded in a keyboard smash", () => {
		expect(
			findStandaloneProfanity("fhrsogrsgosdj(shit)reijgwsldkmg", "fhrsogrsgosdj(****)reijgwsldkmg"),
		).toEqual([]);
		expect(
			findStandaloneProfanity("FHR SOGRS GOSDJ(SHIT)REIJGWSLDKMG", "FHR SOGRS GOSDJ(****)REIJGWSLDKMG"),
		).toEqual([]);
	});

	it("flags derived shout-phrases but leaves clean text alone", () => {
		expect(findStandaloneProfanity("you are a shithead", "you are a ********")).toEqual(["shithead"]);
		expect(findStandaloneProfanity("this is class time", "this is class time")).toEqual([]);
		expect(findStandaloneProfanity("password123", "password123")).toEqual([]);
	});

  it("returns empty when nothing was censored", () => {
    expect(findStandaloneProfanity("hello world", "hello world")).toEqual([]);
  });

	it("does not flag censored one- or two-character tokens", () => {
    expect(findStandaloneProfanity("MINE CRAFT A D D I C T!", "MINE CRAFT A * * * * *!"))
      .toEqual([]);
    expect(findStandaloneProfanity("ok", "**")).toEqual([]);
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
		expect(findStandaloneProfanity(normalizeSpacedProfanityCandidates("s h i t"), "****")).toEqual(["shit"]);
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
