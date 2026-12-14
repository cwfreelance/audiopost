// What the shared <audio> element does after each step of the play queue: play a track's file,
// play silence, or pause. It's pure, so `send` in blog.tsx does what it says.
//
// Why silence: iOS Safari keeps a page's JavaScript running while its <audio> element plays, even
// with the screen locked, and suspends it soon after nothing does. A track that ends while the next
// one's file is still being checked or woken up, or while the next page loads, would otherwise start
// from a fetch callback or a timer that a locked iPhone never runs. So until it's ready, the element
// loops a second of silence, started inside the ended event or next, where iOS lets it play.
import type { PlayQueue, QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";

export const SILENCE = "/silence.wav";

export const isSilent = (audio: HTMLMediaElement) => audio.getAttribute("src") === SILENCE;

// The element as the last step left it: holding the silent file or not, and playing or paused.
export type PlayerState = { silent: boolean; paused: boolean };

export type PlayerAction =
  // Load a file, looping only silence, and play it or leave it paused.
  | { type: "load"; src: string; loop: boolean; play: boolean }
  // Pause. Unloading the silent file stops it for good, so not even the lock screen's play button restarts it.
  | { type: "pause"; unload: boolean };

// What the listener asked for plays, even if they'd paused.
const ASKED: QueueEvent["type"][] = ["pick", "retry", "next", "previous"];

// The queue has somewhere to go but nothing to play yet: its track is being checked or woken up,
// or it's waiting for another page.
function pending(queue: PlayQueue) {
  const status = queue.current && queue.statuses[queue.current.id]?.status;
  return !!queue.waiting || status === "checking" || status === "waking";
}

export function playerAction(event: QueueEvent, prev: PlayQueue, next: PlayQueue, player: PlayerState): PlayerAction | undefined {
  const asked = ASKED.includes(event.type);
  if (next.play?.track.kind === "native") {
    // A track that arrives after a wait stays paused if the listener paused the silence.
    return { type: "load", src: next.play.track.fileUrl, loop: false, play: asked || !(player.silent && player.paused) };
  }
  // The only place silence starts.
  if ((event.type === "ended" || event.type === "next") && pending(next)) {
    return { type: "load", src: SILENCE, loop: true, play: true };
  }
  const moved = next.current?.id !== prev.current?.id;
  // Silence stops once nothing's coming, or once the listener picks or goes back to a track that isn't ready.
  if (player.silent) return !pending(next) || (asked && moved) ? { type: "pause", unload: true } : undefined;
  // Moving to a track that isn't ready stops the one playing.
  return moved ? { type: "pause", unload: false } : undefined;
}

// While silence plays, the lock screen names what it's waiting for.
export function silenceMetadata(queue: PlayQueue): Pick<AudioPost, "title" | "artist" | "album" | "artUrl"> {
  if (queue.waiting || !queue.current) return { title: "Loading more posts…" };
  const { title, artist, album, artUrl } = queue.current;
  return { title: `Waking up: ${title}`, artist, album, artUrl };
}
