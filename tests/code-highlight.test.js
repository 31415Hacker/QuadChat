import test from "node:test";
import assert from "node:assert/strict";
import { codeLanguageLabel, highlightCode } from "../src/utils/codeHighlight.js";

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

test("registry recognizes long names, aliases, and a broad selection of languages", () => {
  for (const language of ["js", "javascript", "python", "rust", "go", "java", "c#", "c++", "sql", "yaml", "ruby", "php"]) {
    assert.ok(highlightCode("const value = 1;", language) !== null, language);
  }
  assert.equal(codeLanguageLabel("js"), "JavaScript");
  assert.equal(codeLanguageLabel("javascript"), "JavaScript");
});
