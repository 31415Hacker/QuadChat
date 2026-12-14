import { useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

function formatTime(value) {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export default function AudioPlayer({ src, type, className = "" }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState(false);

  async function togglePlayback() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
        setError(false);
      } catch {
        setIsPlaying(false);
        setError(true);
      }
    } else {
      audio.pause();
    }
  }

  function seek(event) {
    const next = Number(event.target.value);
    if (!audioRef.current || !Number.isFinite(next)) return;
    audioRef.current.currentTime = next;
    setCurrentTime(next);
  }

  return (
    <div className={`message-audio-wrap ${className}`}>
    <div className="message-audio">
      <audio
        ref={audioRef}
        preload="metadata"
        src={src}
        onDurationChange={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onEnded={() => setIsPlaying(false)}
        onError={() => setError(true)}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
        onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
      >
        <source src={src} type={type} />
      </audio>
      <button className="message-audio-toggle" type="button" onClick={togglePlayback} aria-label={isPlaying ? "Pause audio" : "Play audio"}>
        {isPlaying ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
      </button>
      <span className="message-audio-time">{formatTime(currentTime)}</span>
      <input
        aria-label="Audio progress"
        className="message-audio-progress"
        disabled={!duration}
        max={duration || 0}
        min="0"
        onChange={seek}
        step="0.1"
        type="range"
        value={Math.min(currentTime, duration || 0)}
      />
      <span className="message-audio-time">{formatTime(duration)}</span>
    </div>
    {error ? <span className="message-attachment-error" role="status">Could not play audio. Try again or download the file.</span> : null}
    </div>
  );
}
