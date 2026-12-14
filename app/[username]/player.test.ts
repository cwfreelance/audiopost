// What the shared player does as the play queue steps: silence while the next track's file wakes
// up or its page loads, the real file once it's ready, and nothing once no track is coming. The
// queue is the real one; the element is a stand-in that does what each action says.
import { expect, test } from "vitest";
import { playQueue, type PlayQueue, type QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";
import { mediaMetadata, playerAction, SILENCE, type PlayerAction } from "./player";

function post(id: string, kind: "native" | "embed" = "native"): AudioPost {
  const track =
    kind === "native"
      ? { kind, fileUrl: `https://a.tumblr.com/${id}.mp3` }
      : { kind, provider: "soundcloud", embedUrl: `https://w.soundcloud.com/player/?url=${id}` };
  return { id, postUrl: `https://blog-1.tumblr.com/post/${id}`, publishedAt: 0, title: id, bodyHtml: "", track };
}

// A queue event, or the listener pausing the player.
type Step = QueueEvent | "pause";

// Runs the steps in order and returns what the player was told to do after each one.
function run(posts: AudioPost[], more: boolean, steps: Step[]) {
  let queue: PlayQueue = playQueue({ posts: [], more: false, statuses: {}, checks: [] }, { type: "posts", posts, more });
  const element = { src: "", loop: false, paused: true };
  return steps.map((step): PlayerAction | undefined => {
    // A track that ends is paused, the same as the listener pausing it.
    if (step === "pause" || step.type === "ended") element.paused = true;
    if (step === "pause") return undefined;
    const prev = queue;
    queue = playQueue(prev, step);
    const action = playerAction(prev, queue, step, { silent: element.src === SILENCE, paused: element.paused });
    if (action?.type === "load") Object.assign(element, { src: action.src, loop: action.loop, paused: !action.play });
    if (action?.type === "pause") Object.assign(element, { paused: true, src: action.unload ? "" : element.src });
    return action;
  });
}

const checkResult = (post: AudioPost, status: number, now = 0): QueueEvent => ({ type: "checked", post, status, now });
const silence: PlayerAction = { type: "load", src: SILENCE, loop: true, play: true };
const file = (id: string, play = true): PlayerAction => ({ type: "load", src: `https://a.tumblr.com/${id}.mp3`, loop: false, play });
const pause: PlayerAction = { type: "pause", unload: false };
const stop: PlayerAction = { type: "pause", unload: true };

// a plays, b's file is dormant, and a ends before c's check is back: auto-advance skips b and waits on c.
const [a, b, c] = [post("a"), post("b"), post("c")];
const endsWhileNextWakes: Step[] = [
  { type: "pick", post: a },
  checkResult(a, 200),
  checkResult(b, 502),
  { type: "ended" },
];

test("a track that ends while the next file is waking up starts silence, looping, for as long as the wait lasts", () => {
  const actions = run([a, b, c], false, [
    ...endsWhileNextWakes,
    // c turns out cold too, and nothing is ahead of it: the silence keeps looping until c's retry.
    checkResult(c, 502),
    { type: "tick", now: 31_000 },
  ]);
  expect(actions).toEqual([pause, file("a"), undefined, silence, undefined, undefined]);
});

test("the file the silence waits on coming back ready swaps in, not looping", () => {
  const actions = run([a, b, c], false, [...endsWhileNextWakes, checkResult(c, 206)]);
  expect(actions.at(-1)).toEqual(file("c"));
});

test("a listener who pauses during the silence gets the track loaded but still paused", () => {
  const actions = run([a, b, c], false, [...endsWhileNextWakes, "pause", checkResult(c, 206)]);
  expect(actions.at(-1)).toEqual(file("c", false));
});

test("silence stops once no track is coming: the file it waits on is deleted, or the page it waits for has none", () => {
  const deleted = run([a, b], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "ended" }, checkResult(b, 404)]);
  expect(deleted.slice(2)).toEqual([silence, stop]);

  const page1 = [a, post("x", "embed")];
  const lastPage = run(page1, true, [
    { type: "pick", post: a },
    checkResult(a, 200),
    { type: "ended" },
    { type: "posts", posts: [...page1, post("y", "embed")], more: false },
  ]);
  expect(lastPage.slice(2)).toEqual([silence, stop]);
});

test("next to a track that isn't ready starts silence too, but picking one only pauses the player", () => {
  const next = run([a, b], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "next" }]);
  expect(next.at(-1)).toEqual(silence);
  const pick = run([a, b], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "pick", post: b }]);
  expect(pick.at(-1)).toEqual(pause);
});

test("picking a track during the silence stops it, and the pick plays once it's ready, even if the silence was paused", () => {
  const actions = run([a, b, c], false, [
    ...endsWhileNextWakes,
    "pause",
    { type: "pick", post: b },
    { type: "tick", now: 31_000 },
    checkResult(b, 206, 31_000),
  ]);
  expect(actions.slice(-3)).toEqual([stop, undefined, file("b")]);
});

test("while silence plays, the lock screen names the track it's waiting for, or says more posts are loading", () => {
  const track = { ...a, title: "Song", artist: "Artist", album: "Album", artUrl: "https://64.media.tumblr.com/art.jpg" };
  const artwork = [{ src: track.artUrl }];
  expect(mediaMetadata(track)).toEqual({ title: "Song", artist: "Artist", album: "Album", artwork });
  expect(mediaMetadata(track, "file")).toEqual({ title: "Waking up: Song", artist: "Artist", album: "Album", artwork });
  expect(mediaMetadata(track, "page")).toEqual({ title: "Loading more posts…" });
});
