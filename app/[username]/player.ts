// What the shared <audio> element does as the play queue moves: play a track's file, pause, or play
// a looping silent file while the queue waits for the next track. iOS keeps a page's timers and
// callbacks running with the screen locked only while its audio plays, so when a track ends or next
// is pressed and nothing is ready yet, the element plays silence until something is. The file checks,
// retries, and page loads that start the next track keep running meanwhile.
import type { PlayQueue, QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";

// One second of 8 kHz, 8-bit mono silence.
export const SILENCE_SRC = "/silence.wav";
export const LOADING_MORE = "Loading more posts…";

// The shared element, as far as the player drives it. It waits in silence exactly while `loop` is
// on: nothing else loops.
export type Player = Pick<HTMLMediaElement, "src" | "loop" | "paused" | "play" | "pause">;

export type PlayerAction =
  | { type: "silence" } // play the silent file, looping
  | { type: "file"; src: string; paused: boolean } // load a track's file, and play it unless `paused`
  | { type: "pause" };

// The listener's own moves. A move to a track always plays it, and moving anywhere but on ends a wait.
const CHOSEN: QueueEvent["type"][] = ["pick", "retry", "previous", "next"];

// What to do with the element after the queue steps from `prev` to `next` on `event`. `pageFailed`
// says the next page failed to load, so a queue waiting for it has nothing coming until Try again.
export function playerAction(
  prev: PlayQueue,
  event: QueueEvent,
  next: PlayQueue,
  player: Pick<Player, "loop" | "paused">,
  pageFailed = false,
): PlayerAction | undefined {
  const silent = player.loop;
  if (next.play?.track.kind === "native") {
    // A listener who paused the wait gets the track loaded but paused, unless they moved to it themselves.
    const paused = silent && player.paused && !CHOSEN.includes(event.type);
    return { type: "file", src: next.play.track.fileUrl, paused };
  }
  const waits = coming(next, pageFailed);
  // A track ending or next is where silence starts, inside the event that lets audio start.
  if (waits && (event.type === "ended" || event.type === "next")) return { type: "silence" };
  // A wait goes on through file checks, the clock, and pages arriving, until nothing's coming or the
  // listener picks, retries, or goes back.
  if (silent) return waits && !CHOSEN.includes(event.type) ? undefined : endWait(next);
  // Moving to a track that isn't ready pauses the one before it.
  return next.current?.id !== prev.current?.id ? { type: "pause" } : undefined;
}

// The next page failed to load: a wait for it ends, unless the current track is still coming.
export function pageFailedAction(queue: PlayQueue, player: Pick<Player, "loop">): PlayerAction | undefined {
  return player.loop && !coming(queue, true) ? endWait(queue) : undefined;
}

export function applyPlayerAction(player: Player, action: PlayerAction) {
  if (action.type === "silence") {
    // A wait already under way (paused or not) carries on rather than starting over.
    if (!player.loop) {
      player.src = SILENCE_SRC;
      player.loop = true;
    }
  } else {
    player.loop = false;
    if (action.type === "file") player.src = action.src;
  }
  if (action.type === "pause") player.pause();
  // A file that fails to load also fires the element's error event, which is where failures get handled.
  else if (action.type === "silence" || !action.paused) player.play().catch(() => {});
}

// The lock screen's metadata: the current track's, or while the element waits in silence, what it waits for.
export function mediaMetadata(queue: PlayQueue, silent: boolean): Partial<Pick<AudioPost, "title" | "artist" | "album" | "artUrl">> {
  const { current } = queue;
  if (silent && queue.waiting) return { title: LOADING_MORE };
  if (!current) return {};
  const { title, artist, album, artUrl } = current;
  const status = queue.statuses[current.id]?.status;
  const waking = silent && (status === "checking" || status === "waking");
  return { title: waking ? `Waking up: ${title}` : title, artist, album, artUrl };
}

// The queue has somewhere to go but nothing to play: its current track's file is being checked or is
// waking, or it waits for a page that can still load.
function coming(queue: PlayQueue, pageFailed: boolean) {
  const status = queue.current && queue.statuses[queue.current.id]?.status;
  return (!!queue.waiting && !pageFailed) || status === "checking" || status === "waking";
}

// Ends a wait. A track that played before it goes back in the element, paused, so playing it again
// works as it did before the wait.
function endWait(queue: PlayQueue): PlayerAction {
  const { current } = queue;
  return current?.track.kind === "native" && queue.statuses[current.id]?.status === "ready"
    ? { type: "file", src: current.track.fileUrl, paused: true }
    : { type: "pause" };
}
