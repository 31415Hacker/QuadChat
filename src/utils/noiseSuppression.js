import { RnnoiseWorkletNode, loadRnnoise } from "@sapphi-red/web-noise-suppressor";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";

export const NOISE_MODE_KEY = "quadchat-noise-mode";
export const NOISE_MODES = ["off", "default", "voice-isolation"];
export const DEFAULT_NOISE_MODE = "default";

export const NOISE_MODE_LABELS = {
  off: "Off",
  default: "Default",
  "voice-isolation": "Voice isolation"
};

export const NOISE_MODE_HINTS = {
  off: "Play other callers' audio without extra filtering.",
  default: "Reduces low rumble and high-frequency hiss while keeping the call natural.",
  "voice-isolation": "Uses stronger voice-focused cleanup to reduce nearby conversations and other background sound."
};

export function normalizeNoiseMode(mode) {
  // Keep existing saved choices useful after the simplified settings update.
  if (mode === "browser") return "default";
  if (mode === "ai" || mode === "deepfilter") return "voice-isolation";
  return NOISE_MODES.includes(mode) ? mode : DEFAULT_NOISE_MODE;
}

export function getStoredNoiseMode() {
  try {
    return normalizeNoiseMode(localStorage.getItem(NOISE_MODE_KEY));
  } catch (_) {
    return DEFAULT_NOISE_MODE;
  }
}

export function storeNoiseMode(mode) {
  try {
    localStorage.setItem(NOISE_MODE_KEY, normalizeNoiseMode(mode));
  } catch (_) {
    /* storage may be unavailable (private mode); non-fatal */
  }
}

export function isAiNoiseSupported() {
  return (
    typeof window !== "undefined" &&
    typeof window.AudioContext !== "undefined" &&
    typeof window.AudioWorkletNode !== "undefined"
  );
}

/**
 * Extra `getUserMedia` audio constraints for a mode. AI mode deliberately
 * disables the browser denoiser so RNNoise receives the untouched signal;
 * echo cancellation and gain control stay on regardless.
 */
export function captureConstraintsForMode(mode) {
  const normalized = normalizeNoiseMode(mode);
  return {
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: normalized === "browser"
  };
}

async function applyCaptureNoiseConstraint(track, mode) {
  if (!track || typeof track.applyConstraints !== "function") return;
  const normalized = normalizeNoiseMode(mode);
  try {
    await track.applyConstraints({ noiseSuppression: normalized === "browser" });
  } catch (_) {
    // Some browsers (notably Safari) reject live changes to noiseSuppression.
    // The capture constraints already set the right value for the next call.
  }
}

// The wasm binary is immutable and expensive to fetch, so cache it across calls.
let wasmBinaryPromise = null;
function loadRnnoiseBinary() {
  if (!wasmBinaryPromise) {
    wasmBinaryPromise = loadRnnoise({
      url: rnnoiseWasmUrl,
      simdUrl: rnnoiseSimdWasmUrl
    }).catch((error) => {
      wasmBinaryPromise = null;
      throw error;
    });
  }
  return wasmBinaryPromise;
}

/**
 * Owns the microphone capture stream and an optional Web Audio denoise
 * pipeline for one call. The `outgoingStream` is the stable stream handed to
 * WebRTC/LiveKit; its single audio track is swapped in place when the mode
 * changes, so callers keep muting / reading the same stream object.
 */
export function createNoiseController({
  rawStream,
  outgoingStream,
  initialMode,
  onOutgoingTrackChange,
  onError
}) {
  const rawTrack = rawStream.getAudioTracks()[0];
  let mode = normalizeNoiseMode(initialMode);
  let pipeline = null;
  let destroyed = false;
  let queue = Promise.resolve();

  function currentOutgoingTrack() {
    return outgoingStream.getAudioTracks()[0] || rawTrack;
  }

  function setOutgoingTrack(track) {
    outgoingStream.getAudioTracks().forEach((existing) => outgoingStream.removeTrack(existing));
    outgoingStream.addTrack(track);
    onOutgoingTrackChange?.(track);
  }

  async function buildPipeline(model) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error("AudioContext is unavailable");
    // Both neural filters run at 48 kHz; the context resamples the microphone.
    const ctx = new AudioCtx({ sampleRate: 48000 });
    let source;
    let node;
    let dest;
    let dispose;
    try {
      if (model === "deepfilter") {
        const { createDeepFilterNetAudioWorklet } = await import("@workadventure/noise-suppression/deepfilternet");
        const deepFilter = await createDeepFilterNetAudioWorklet(ctx);
        await deepFilter.ready;
        node = deepFilter.node;
        dispose = deepFilter.dispose;
      } else {
        const wasmBinary = await loadRnnoiseBinary();
        await ctx.audioWorklet.addModule(rnnoiseWorkletUrl);
        node = new RnnoiseWorkletNode(ctx, { maxChannels: 2, wasmBinary });
      }
      if (destroyed) {
        await ctx.close().catch(() => {});
        return null;
      }
      source = ctx.createMediaStreamSource(rawStream);
      dest = ctx.createMediaStreamDestination();
      source.connect(node);
      node.connect(dest);
      if (ctx.state === "suspended") {
        await ctx.resume().catch(() => {});
      }
      return { ctx, source, node, dest, dispose, track: dest.stream.getAudioTracks()[0] };
    } catch (error) {
      try { source?.disconnect(); } catch (_) { /* already detached */ }
      try { node?.disconnect(); } catch (_) { /* already detached */ }
      try { dispose?.(); } catch (_) { /* already disposed */ }
      await ctx.close().catch(() => {});
      throw error;
    }
  }

  async function teardownPipeline() {
    const active = pipeline;
    pipeline = null;
    if (!active) return;
    try { active.source.disconnect(); } catch (_) { /* already gone */ }
    try { active.node.disconnect(); } catch (_) { /* already gone */ }
    try { active.node.destroy?.(); } catch (_) { /* already gone */ }
    try { active.dispose?.(); } catch (_) { /* already disposed */ }
    try { active.track.stop(); } catch (_) { /* already ended */ }
    active.dest.stream.getTracks().forEach((track) => {
      try { track.stop(); } catch (_) { /* already ended */ }
    });
    await active.ctx.close().catch(() => {});
  }

  async function activateAi(model) {
    if (pipeline) return true;
    let built;
    try {
      built = await buildPipeline(model);
    } catch (error) {
      console.warn("[NOISE] AI suppression unavailable, falling back to standard:", error);
      mode = "browser";
      onError?.(error);
      return false;
    }
    if (!built) return false;
    if (destroyed) {
      try { built.track.stop(); } catch (_) { /* already ended */ }
      await built.ctx.close().catch(() => {});
      return false;
    }
    pipeline = built;
    setOutgoingTrack(built.track);
    return true;
  }

  async function deactivateAi(nextMode) {
    if (pipeline) {
      // Hand WebRTC/LiveKit back to the raw microphone before the graph dies,
      // otherwise the sender would briefly hold a stopped track.
      setOutgoingTrack(rawTrack);
      await teardownPipeline();
    }
    await applyCaptureNoiseConstraint(rawTrack, nextMode);
  }

  async function doSetMode(nextMode) {
    if (destroyed) return mode;
    const normalized = normalizeNoiseMode(nextMode);
    if (normalized === "ai" || normalized === "deepfilter") {
      await applyCaptureNoiseConstraint(rawTrack, normalized);
      mode = normalized;
      await activateAi(normalized);
    } else {
      mode = normalized;
      await deactivateAi(normalized);
    }
    return mode;
  }

  function setMode(nextMode) {
    const run = () => doSetMode(nextMode);
    queue = queue.then(run, run);
    return queue;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    teardownPipeline();
    rawStream.getTracks().forEach((track) => {
      try { track.stop(); } catch (_) { /* already ended */ }
    });
  }

  return {
    setMode,
    destroy,
    getMode: () => mode,
    getOutgoingTrack: currentOutgoingTrack,
    isAiActive: () => Boolean(pipeline)
  };
}

/**
 * Creates a native voice-band cleanup pipeline for received call audio.
 * Neural denoisers are reliable for microphone capture, but some browsers
 * produce a silent graph when they are fed a remote WebRTC stream. Native
 * filters avoid that failure while still removing rumble and high-frequency
 * hiss from what the listener hears.
 */
export async function createRemoteNoiseController({ inputStream, mode = "ai", onOutputStream }) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error("AudioContext is unavailable");
  const ctx = new AudioCtx({ sampleRate: 48000 });
  let source;
  let highPass;
  let lowPass;
  let compressor;
  let dest;
  try {
    source = ctx.createMediaStreamSource(inputStream);
    const strength = {
      default: { highPass: 80, lowPass: 11000, ratio: 2 },
      "voice-isolation": { highPass: 170, lowPass: 6500, ratio: 7 }
    }[mode] || { highPass: 80, lowPass: 11000, ratio: 2 };
    highPass = ctx.createBiquadFilter();
    highPass.type = "highpass";
    highPass.frequency.value = strength.highPass;
    highPass.Q.value = 0.7;
    lowPass = ctx.createBiquadFilter();
    lowPass.type = "lowpass";
    lowPass.frequency.value = strength.lowPass;
    lowPass.Q.value = 0.7;
    compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -28;
    compressor.knee.value = 18;
    compressor.ratio.value = strength.ratio;
    compressor.attack.value = 0.005;
    compressor.release.value = 0.18;
    dest = ctx.createMediaStreamDestination();
    source.connect(highPass);
    highPass.connect(lowPass);
    lowPass.connect(compressor);
    compressor.connect(dest);
    // Keep the filtered graph directly connected to speakers; the caller
    // mutes its replacement audio element to prevent duplicate playback.
    compressor.connect(ctx.destination);
    if (ctx.state === "suspended") await ctx.resume();
    onOutputStream(dest.stream);
  } catch (error) {
    try { source?.disconnect(); } catch (_) { /* already detached */ }
    for (const node of [highPass, lowPass, compressor]) {
      try { node?.disconnect(); } catch (_) { /* already detached */ }
    }
    await ctx.close().catch(() => {});
    throw error;
  }

  return {
    destroy() {
      try { source.disconnect(); } catch (_) { /* already detached */ }
      for (const node of [highPass, lowPass, compressor]) {
        try { node.disconnect(); } catch (_) { /* already detached */ }
      }
      dest.stream.getTracks().forEach((track) => track.stop());
      ctx.close().catch(() => {});
    }
  };
}
