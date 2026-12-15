import test from "node:test";
import assert from "node:assert/strict";
import { highlightCode } from "../src/utils/codeHighlight.js";

test("highlights supported language aliases and escapes HTML", () => {
  const html = highlightCode('const message = "<script>alert(1)</script>";', "js");
  assert.match(html, /hljs-keyword/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("unknown or absent languages render as plain text", () => {
  assert.equal(highlightCode("hello", "unknown-language"), null);
  assert.equal(highlightCode("hello", ""), null);
});
