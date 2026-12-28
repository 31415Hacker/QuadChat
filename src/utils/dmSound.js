const SOUNDS = {
  android: "/sounds/android-sound-effect-meme_tcbuori.mp3",
  discord: "/sounds/discord-notification.mp3"
};

let customSoundUrl = "";
let soundType = "discord";
let messageVolume = 0.2;

export function setDmSoundPreference({ kind, customUrl, volume } = {}) {
  soundType = kind || "discord";
  customSoundUrl = customUrl || "";
  messageVolume = Number.isFinite(Number(volume)) ? Math.max(0, Math.min(1, Number(volume))) : 0.2;
}

function getDmSoundSrc() {
  if (soundType === "custom") {
    return customSoundUrl || SOUNDS.discord;
  }
  return SOUNDS[soundType] || SOUNDS.discord;
}

function getMessageVolume() {
  return messageVolume;
}

let dmAudio = new Audio(getDmSoundSrc());
dmAudio.preload = "auto";
dmAudio.volume = getMessageVolume();

export function playDmReceiveSound() {
  const src = getDmSoundSrc();
  if (dmAudio.src !== new URL(src, location.origin).href) {
    dmAudio = new Audio(src);
    dmAudio.preload = "auto";
  }
  dmAudio.volume = getMessageVolume();
  dmAudio.currentTime = 0;
  dmAudio.play().catch(() => {});
}

let tickAudioContext;
export function playInChannelTick() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const context = tickAudioContext ||= new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = 720;
    gain.gain.setValueAtTime(Math.min(messageVolume, 0.12), context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.05);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.05);
  } catch {
    // Audio may be unavailable until the browser receives user interaction.
  }
}
