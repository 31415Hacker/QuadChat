import { describe, expect, it } from "vitest";
import { advanceJinx, resolveJinx, countJinxMentions, everyoneActiveJinxed } from "../src/jinx.js";

describe("jinx matches", () => {
  it("mutes only the other participant when one claims", () => {
    let state = advanceJinx(null, { userId: "a", text: "Hello", now: 1000 }).state;
    state = advanceJinx(state, { userId: "b", text: "hello", now: 1500 }).state;
    state = advanceJinx(state, { userId: "a", text: "jinx", now: 3499 }).state;
    const result = advanceJinx(state, { userId: "c", text: "", now: 3501 });
    expect(resolveJinx(result.completed[0])).toEqual(["b"]);
  });

  it("mutes everyone when multiple participants claim", () => {
    let state = advanceJinx(null, { userId: "a", text: "hi", now: 1000 }).state;
    state = advanceJinx(state, { userId: "b", text: "hi", now: 1100 }).state;
    state = advanceJinx(state, { userId: "a", text: "jinx", now: 1200 }).state;
    state = advanceJinx(state, { userId: "b", text: "jinx", now: 1300 }).state;
    const result = advanceJinx(state, { userId: "c", text: "", now: 3101 });
    expect(resolveJinx(result.completed[0]).sort()).toEqual(["a", "b"]);
  });

  it("does not match messages more than 500ms apart", () => {
    let state = advanceJinx(null, { userId: "a", text: "hi", now: 1000 }).state;
    state = advanceJinx(state, { userId: "b", text: "hi", now: 1501 }).state;
    expect(state.matches).toEqual([]);
  });

  it("retains the newer message after an older one arrives", () => {
    let state = advanceJinx(null, { userId: "a", text: "hi", now: 4000 }).state;
    state = advanceJinx(state, { userId: "b", text: "different", now: 1000 }).state;
    state = advanceJinx(state, { userId: "c", text: "hi", now: 4400 }).state;
    expect(state.matches).toHaveLength(1);
    expect(new Set(state.matches[0].users)).toEqual(new Set(["a", "c"]));
  });
});

describe("jinx release rules", () => {
  it("counts exact mentions across messages, excluding muted senders", () => {
    const targets = [{ userId: "alice", name: "Alice" }];
    let counts = countJinxMentions({ text: "@Alice @Alice", senderJinxMuted: false, targets });
    counts = countJinxMentions({ text: "@Alice", senderJinxMuted: true, targets, counts });
    expect(counts.alice).toBe(2);
    counts = countJinxMentions({ text: "@Alice!", senderJinxMuted: false, targets, counts });
    expect(counts.alice).toBe(3);
  });
  it("excludes AFK users and does not trigger for an empty active set", () => {
    expect(everyoneActiveJinxed(["a", "b"], new Set(["b"]), new Set(["a"]))).toBe(true);
    expect(everyoneActiveJinxed(["a", "b"], new Set(), new Set(["a"]))).toBe(false);
    expect(everyoneActiveJinxed(["a"], new Set(["a"]), new Set(["a"]))).toBe(false);
  });
});
