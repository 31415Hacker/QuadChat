import { describe, expect, it } from "vitest";
import { initialIdentityClaim } from "../src/alpha-identity-claim.js";

const name = (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`;

describe("initial recovery identity claim", () => {
  it("makes password and Google bootstraps compete for the same create-only claim", () => {
    const password = initialIdentityClaim("alice", "password", name);
    const google = initialIdentityClaim("alice", "google", name);
    expect(password[0]).toEqual({ verify: name("crypto-users", "alice"), currentDocument: { exists: false } });
    expect(password[1].update.name).toBe(google[1].update.name);
    expect(password[1].currentDocument).toEqual({ exists: false });
    expect(google[1].currentDocument).toEqual({ exists: false });
    expect(password[1].update.fields.kind.stringValue).toBe("password");
    expect(google[1].update.fields.kind.stringValue).toBe("google");
  });

  it("rejects invalid identity, type, and document paths", () => {
    expect(() => initialIdentityClaim("../alice", "password", name)).toThrow();
    expect(() => initialIdentityClaim("alice", "other", name)).toThrow();
    expect(() => initialIdentityClaim("alice", "google", () => "same")).toThrow();
  });
});
