import test from "node:test";
import assert from "node:assert/strict";
import { tokenizeMarkdown } from "../src/utils/markdown.js";

test("tokenizes supported inline formatting while preserving the source", () => {
  const input = "Hi **bold** *italic* `code` ~~gone~~ [site](https://example.com)";
  const tokens = tokenizeMarkdown(input);
  assert.equal(tokens.map((token) => token.raw).join(""), input);
  assert.deepEqual(tokens.filter((token) => token.type !== "text").map((token) => token.type),
    ["bold", "italic", "code", "strike", "link"]);
  assert.equal(tokens.at(-1).url, "https://example.com");
});

test("leaves unsafe links and incomplete syntax as plain text", () => {
  const input = "[bad](javascript:alert) **unfinished";
  assert.deepEqual(tokenizeMarkdown(input), [{ type: "text", raw: input }]);
});

test("does not format underscores inside words or URLs", () => {
  const input = "my_user_name https://example.com/a_b_c";
  assert.ok(tokenizeMarkdown(input).every((token) => token.type === "text"));
});
