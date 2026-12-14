import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";

function formatTime(value) {
  if (!Number.isFinite(value) || value < 0) return "0:00";
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export default function AudioPlayer({ src, type, duration: recordedDuration, className = "" }) {
  const audioRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState(false);
  const totalDuration = duration || (Number.isFinite(recordedDuration) && recordedDuration > 0 ? recordedDuration : 0);
  const progress = totalDuration ? Math.min(currentTime / totalDuration, 1) * 100 : 0;

  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(false);
  }, [src]);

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
          {isPlaying ? <Pause size={16} fill="currentColor" aria-hidden="true" /> : <Play size={16} fill="currentColor" aria-hidden="true" />}
        </button>
        <span className="message-audio-time">{formatTime(currentTime)}</span>
        <input
          aria-label="Audio progress"
          aria-valuetext={`${formatTime(currentTime)} of ${totalDuration ? formatTime(totalDuration) : "unknown duration"}`}
          className="message-audio-progress"
          disabled={!totalDuration}
          max={totalDuration}
          min="0"
          onChange={seek}
          step="0.1"
          style={{ "--audio-progress": `${progress}%` }}
          type="range"
          value={Math.min(currentTime, totalDuration)}
        />
        <span className="message-audio-time">{totalDuration ? formatTime(totalDuration) : "–:––"}</span>
      </div>
      {error ? <span className="message-attachment-error" role="status">Could not play audio. Try again or download the file.</span> : null}
    </div>
  );
}
