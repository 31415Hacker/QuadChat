import test from "node:test";
import assert from "node:assert/strict";
import { tokenizeMarkdown, toggleMarkdown } from "../src/utils/markdown.js";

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

test("formatting shortcuts wrap and unwrap the selected text", () => {
  const wrapped = toggleMarkdown("hello world", 6, 11, "**");
  assert.deepEqual(wrapped, { text: "hello **world**", start: 8, end: 13 });
  assert.deepEqual(toggleMarkdown(wrapped.text, wrapped.start, wrapped.end, "**"),
    { text: "hello world", start: 6, end: 11 });
  assert.deepEqual(toggleMarkdown("**hello**", 0, 9, "**"),
    { text: "hello", start: 0, end: 5 });
});

test("formatting with no selection places the caret between markers", () => {
  assert.deepEqual(toggleMarkdown("hi", 2, 2, "*"), { text: "hi**", start: 3, end: 3 });
  assert.deepEqual(toggleMarkdown("hi**", 3, 3, "*"), { text: "hi", start: 2, end: 2 });
});
