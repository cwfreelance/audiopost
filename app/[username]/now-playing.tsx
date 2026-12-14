import { useState, type CSSProperties, type RefObject } from "react";
import { Mark } from "@/app/mark";
import type { AudioPost } from "@/lib/posts";
import styles from "./now-playing.module.css";
import { LOADING_MORE, SILENCE_SRC } from "./player";

type Props = {
  current?: AudioPost;
  loadingMore: boolean; // the player waits in silence for the next page: it has no track to name yet
  audioRef: RefObject<HTMLAudioElement | null>;
  onPrevious: () => void;
  onNext: () => void;
  onPlay: () => void;
  onEnded: () => void;
  onError: () => void;
};

// The player bar. The logo mark beside the track moves its level meter while a track plays. The playback clock lives here, so its several updates a second re-render only the bar.
// While the player waits in silence for the next track, the bar shows that track at 0:00: the silent
// file's own clock, end, and errors are ignored.
export function NowPlaying({ current, loadingMore, audioRef, onPrevious, onNext, onPlay, onEnded, onError }: Props) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const progress = duration ? Math.min(time / duration, 1) : 0;

  return (
    <section className={styles.bar} aria-label="Now playing" hidden={!current}>
      <Mark className={styles.mark} playing={playing} />
      <div className={styles.track}>
        <p>
          {loadingMore ? (
            LOADING_MORE
          ) : (
            <>
              {current?.title}
              {current?.artist && ` — ${current.artist}`}
            </>
          )}
        </p>
        <div className={styles.seek}>
          <span>{clock(time)}</span>
          <input
            type="range"
            aria-label="Seek"
            aria-valuetext={`${clock(time)} of ${clock(duration)}`}
            min={0}
            max={duration}
            step="any"
            value={Math.min(time, duration)}
            disabled={!duration}
            // Set only once a track has a length, so the server-rendered bar matches the first client render.
            style={duration ? ({ "--progress": `${progress * 100}%` } as CSSProperties) : undefined}
            onChange={(e) => {
              const to = Number(e.target.value);
              audioRef.current!.currentTime = to;
              setTime(to);
            }}
          />
          <span>{clock(duration)}</span>
        </div>
      </div>
      <div className={styles.skip}>
        <button type="button" aria-label="Previous track" onClick={onPrevious}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M6 5h2.5v14H6zM19 5v14L9 12z" />
          </svg>
        </button>
        <button
          type="button"
          className={styles.toggle}
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => {
            const player = audioRef.current!;
            if (player.paused) player.play().catch(() => {});
            else player.pause();
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={playing ? "M6.5 5h4v14h-4zM13.5 5h4v14h-4z" : "M8 5v14l11-7z"} />
          </svg>
        </button>
        <button type="button" aria-label="Next track" onClick={onNext}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M15.5 5H18v14h-2.5zM5 5l10 7-10 7z" />
          </svg>
        </button>
      </div>
      <audio
        ref={audioRef}
        controlsList="nodownload"
        onPlay={() => {
          setPlaying(true);
          onPlay();
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => !silence(e.currentTarget) && setTime(e.currentTarget.currentTime)}
        // Streams without a known length report Infinity; their bar stays empty.
        onDurationChange={(e) => {
          const { duration } = e.currentTarget;
          if (!silence(e.currentTarget)) setDuration(Number.isFinite(duration) ? duration : 0);
        }}
        // A new track's source resets the clock.
        onEmptied={() => {
          setTime(0);
          setDuration(0);
        }}
        onEnded={(e) => !silence(e.currentTarget) && onEnded()}
        onError={(e) => !silence(e.currentTarget) && onError()}
      />
    </section>
  );
}

const silence = (audio: HTMLAudioElement) => audio.getAttribute("src") === SILENCE_SRC;

// Seconds as m:ss.
function clock(seconds: number) {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
