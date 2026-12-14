// What the shared <audio> element does after each play-queue step, apart from the component so it
// can be tested: the queue before and after an event, and what the element is doing, in; what to
// do with the element out.
//
// iOS Safari keeps a locked page's JavaScript running only while its audio plays. So when a track
// ends, or next is pressed, and the queue has somewhere to go but nothing ready to play, a second
// of silence plays on a loop until something is. The check, retry, or page load that starts the
// next track then still runs with the screen locked.
import type { PlayQueue, QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";

export const SILENCE_URL = "/silence.wav";

// silent: the silent file is loaded, playing or paused. It's the only source that loops.
export type PlayerState = { silent: boolean; paused: boolean };

export type PlayerAction =
  // Load a source, and start it unless play is false. Only the silent file loops.
  | { type: "load"; src: string; loop: boolean; play: boolean }
  // Pause. unload drops the silent file, so the play button can't start it with nothing coming.
  | { type: "pause"; unload: boolean };

// Picking a track, Try again, previous, and next: the listener's own choices.
const CHOSEN: QueueEvent["type"][] = ["pick", "retry", "previous", "next"];

export function playerAction(prev: PlayQueue, next: PlayQueue, event: QueueEvent, player: PlayerState): PlayerAction | undefined {
  const chosen = CHOSEN.includes(event.type);
  // The queue's track is ready: its file replaces whatever is loaded. A listener who paused the
  // silence stays paused, unless they chose this track.
  if (next.play?.track.kind === "native") {
    const play = chosen || !(player.silent && player.paused);
    return { type: "load", src: next.play.track.fileUrl, loop: false, play };
  }
  if (pending(next)) {
    // The only place silence starts: inside the ended event or the next button or media key.
    if (event.type === "ended" || event.type === "next") {
      return { type: "load", src: SILENCE_URL, loop: true, play: true };
    }
    // Still waiting: the silence plays on, or stays paused if the listener paused it.
    if (player.silent && !chosen) return undefined;
  }
  // The queue has nowhere to go, or the listener chose a track that isn't ready: silence stops.
  // Moving to a track that isn't ready stops the one playing, as it always has.
  const moved = next.current?.id !== prev.current?.id;
  if (player.silent || moved) return { type: "pause", unload: player.silent };
  return undefined;
}

// The queue has somewhere to go but nothing to play yet: its track is being checked or is waking
// up, or the next track is on a page still loading.
function pending(queue: PlayQueue) {
  const status = queue.current && queue.statuses[queue.current.id]?.status;
  return !!queue.waiting || status === "checking" || status === "waking";
}

// The lock screen's track details. While silence plays, they say what it's waiting for.
export function sessionMetadata(
  current: AudioPost | undefined,
  { silent, waiting }: { silent: boolean; waiting: boolean },
): MediaMetadataInit | undefined {
  if (silent && waiting) return { title: "Loading more posts…" };
  if (!current) return undefined;
  const { title, artist, album, artUrl } = current;
  return { title: silent ? `Waking up: ${title}` : title, artist, album, artwork: artUrl ? [{ src: artUrl }] : [] };
}
