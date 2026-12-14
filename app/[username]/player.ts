// What the shared player does after each play-queue step. The queue only says which track plays;
// this turns its result into what happens to the <audio> element, and it's pure so it's tested
// without a browser.
//
// Silence: iOS Safari keeps a page's JavaScript running while its audio element plays, even with
// the screen locked, and suspends it soon after playback stops. When a track ends and the next one
// isn't ready (its file is being checked or is waking up, or it's on a page still loading), the
// element loops a second of silence instead, so the check, the retry clock, and the page fetch
// keep running and the next track can start without the listener unlocking the phone.
import type { PlayQueue, QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";

export const SILENCE = "/silence.wav";

// Reads the attribute, which holds exactly what was set, not the resolved `src` URL.
export const isSilent = (player: HTMLAudioElement) => player.getAttribute("src") === SILENCE;

export type PlayerAction =
  // Load a source, then start it or leave it paused. Only the silent file loops.
  | { type: "load"; src: string; loop: boolean; play: boolean }
  // Pause. Unloading takes the silent file out, so nothing can resume it once no track is coming.
  | { type: "pause"; unload: boolean };

// The element as the queue steps: whether it holds the silent file, and whether it's paused.
export type PlayerState = { silent: boolean; paused: boolean };

// What a queue with somewhere to go but nothing to play is waiting for: a page of posts still to
// load, or the current track's file while it's checked or waking up. Nothing, when the current
// track is ready or can't play and nothing is ahead of it.
export type Wait = "page" | "file";
export function waitingFor(queue: PlayQueue): Wait | undefined {
  if (queue.waiting) return "page";
  const status = queue.current && queue.statuses[queue.current.id]?.status;
  return status === "checking" || status === "waking" ? "file" : undefined;
}

// The listener asking for a track: it starts even if they paused the silence before it.
const CHOSEN: QueueEvent["type"][] = ["pick", "retry", "previous", "next"];

export function playerAction(
  prev: PlayQueue,
  next: PlayQueue,
  event: QueueEvent,
  player: PlayerState,
): PlayerAction | undefined {
  const chosen = CHOSEN.includes(event.type);
  if (next.play?.track.kind === "native") {
    // A listener who paused the silence gets the track loaded, still paused.
    return { type: "load", src: next.play.track.fileUrl, loop: false, play: chosen || !(player.silent && player.paused) };
  }
  // Moving on to a track that isn't ready yet: silence fills the gap. It starts only here, inside
  // the ended event or the next button or media key, where iOS still lets the element play.
  if ((event.type === "ended" || event.type === "next") && waitingFor(next)) {
    return { type: "load", src: SILENCE, loop: true, play: true };
  }
  const moved = next.current?.id !== prev.current?.id;
  // Silence stops once no track is coming, or when the listener picks one to wait for instead.
  if (player.silent) return !waitingFor(next) || (moved && chosen) ? { type: "pause", unload: true } : undefined;
  // Moving to a track that isn't ready stops the one before it.
  return moved ? { type: "pause", unload: false } : undefined;
}

// The lock screen's title, artist, album, and art: the current track's, or while silence plays,
// what it's waiting for.
export function mediaMetadata(current: AudioPost, wait?: Wait): MediaMetadataInit {
  if (wait === "page") return { title: "Loading more posts…" };
  const { title, artist, album, artUrl } = current;
  return { title: wait ? `Waking up: ${title}` : title, artist, album, artwork: artUrl ? [{ src: artUrl }] : [] };
}
