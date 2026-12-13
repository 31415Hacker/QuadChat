import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("submitting an active recording stops it before the encrypted message branch", async () => {
  const source = await readFile(new URL("../src/App.jsx", import.meta.url), "utf8");
  const sendMessage = source.slice(source.indexOf("  async function sendMessage(event) {"));
  const recording = sendMessage.indexOf("if (isRecording || isRecordingPaused)");
  const encrypted = sendMessage.indexOf('if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true")');
  assert.ok(recording >= 0 && recording < encrypted);
  assert.match(sendMessage.slice(recording, encrypted), /stopRecording\(true\);\s*return;/);
  const sendRecording = source.slice(source.indexOf("  async function sendAudioRecording("), source.indexOf("  function startRecording()"));
  assert.doesNotMatch(sendRecording, /stopRecording\(true\)/);
});
