import { describe, expect, it } from "vitest";
import { verifyJinxMessage } from "../src/verify-jinx-message.js";

describe("verified jinx message", () => {
  const time = "2026-12-03T00:00:00.000Z";
  const now = Date.parse(time);
  const document = { createTime: time, updateTime: time, fields: { userId: { stringValue: "alice" }, text: { stringValue: "hello" } } };
  it("uses committed content and server time", () => {
    expect(verifyJinxMessage({ document, userId: "alice", now })).toEqual({ userId: "alice", text: "hello", at: now });
  });
  it("rejects impersonation, edits, and stale messages", () => {
    expect(verifyJinxMessage({ document, userId: "bob", now })).toBeNull();
    expect(verifyJinxMessage({ document: { ...document, updateTime: "2026-12-03T00:00:01.000Z" }, userId: "alice", now })).toBeNull();
    expect(verifyJinxMessage({ document, userId: "alice", now: now + 30001 })).toBeNull();
  });
});
