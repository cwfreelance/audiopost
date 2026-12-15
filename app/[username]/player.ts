// What the shared <audio> element does after each step of the play queue, and what the lock screen
// shows. iOS Safari keeps a page running with the screen locked only while its audio plays, so when
// a track ends and the next one isn't ready yet (its file is being checked or waking up, or it's on
// a page still loading), the element loops a second of silence instead of stopping. Otherwise the
// page is suspended and the next track never starts until the phone is unlocked.
import type { PlayQueue, QueueEvent } from "@/lib/play-queue";

export const SILENCE = "/silence.wav";

export type PlayerAction =
  // Load src, looping it or not, and start it or leave it paused.
  | { do: "load"; src: string; loop: boolean; play: boolean }
  // Pause. `unload` drops the silent file, so the play button can't start it with nothing coming.
  | { do: "pause"; unload: boolean }
  | { do: "nothing" };

// The element when the event arrives: whether it holds the silent file, and whether it's paused.
export type PlayerState = { silent: boolean; paused: boolean };

// Events the listener sent. What they ask for plays, even out of a pause.
const ASKED: QueueEvent["type"][] = ["pick", "retry", "previous", "next"];

// Silence fills auto-advance's waits only: a track ending or next starts it, and the queue's own
// events (a file check, the clock, a page arriving) keep it going while a track is still coming. A
// track the listener picks, retries, or goes back to replaces it, as it would replace a track.
export function playerAction(prev: PlayQueue, next: PlayQueue, event: QueueEvent, { silent, paused }: PlayerState): PlayerAction {
  const asked = ASKED.includes(event.type);
  if (next.play?.track.kind === "native") {
    // A track that turns ready after a wait the listener paused is loaded but stays paused.
    return { do: "load", src: next.play.track.fileUrl, loop: false, play: asked || !(silent && paused) };
  }
  const status = next.current && next.statuses[next.current.id]?.status;
  const coming = !!next.waiting || status === "checking" || status === "waking";
  if ((event.type === "ended" || event.type === "next") && coming) return { do: "load", src: SILENCE, loop: true, play: true };
  // The silent file never plays with nothing coming.
  if (silent && !coming) return { do: "pause", unload: true };
  if (silent && !asked) return { do: "nothing" };
  // Moving to a track that isn't ready yet stops the one playing.
  const moved = next.current?.id !== prev.current?.id;
  return moved ? { do: "pause", unload: silent } : { do: "nothing" };
}

// The lock screen's track info: the current track's, or while silence fills a wait, the track
// being waited for.
export function sessionMetadata(queue: PlayQueue, silent: boolean) {
  const { current } = queue;
  if (silent && queue.waiting) return { title: "Loading more posts…" };
  if (!current) return undefined;
  const { title, artist, album, artUrl } = current;
  const status = queue.statuses[current.id]?.status;
  const waking = silent && (status === "checking" || status === "waking");
  return { title: waking ? `Waking up: ${title}` : title, artist, album, artUrl };
}

// The element reads its src back as an absolute URL.
export const isSilence = (audio: HTMLMediaElement) => audio.src === location.origin + SILENCE;
