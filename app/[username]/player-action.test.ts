// The shared player's side of the play queue: events go through the queue, and each action the
// helper returns is applied to a stand-in for the <audio> element, so the tests read as what the
// element holds and does after each event.
import { expect, test } from "vitest";
import { playQueue, type PlayQueue, type QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";
import { playerAction, sessionMetadata, SILENCE_URL } from "./player-action";

function post(id: string, kind: "native" | "embed" = "native"): AudioPost {
  const track =
    kind === "native"
      ? { kind, fileUrl: `https://a.tumblr.com/${id}.mp3` }
      : { kind, provider: "soundcloud", embedUrl: `https://w.soundcloud.com/player/?url=${id}` };
  return { id, postUrl: `https://blog-1.tumblr.com/post/${id}`, publishedAt: 0, title: id, bodyHtml: "", track };
}

type Element = { src?: string; loop: boolean; paused: boolean };
// The listener pressing pause, on the bar or the lock screen.
const PAUSE = "pause";

// Runs the steps in order and returns the element after each one.
function run(posts: AudioPost[], more: boolean, steps: (QueueEvent | typeof PAUSE)[]) {
  let queue: PlayQueue = playQueue({ posts: [], more: false, statuses: {}, checks: [] }, { type: "posts", posts, more });
  let element: Element = { loop: false, paused: true };
  return steps.map((step) => {
    if (step === PAUSE) return (element = { ...element, paused: true });
    // A track that plays to its end is paused.
    if (step.type === "ended") element = { ...element, paused: true };
    const next = playQueue(queue, step);
    const action = playerAction(queue, next, step, { silent: element.loop, paused: element.paused });
    queue = next;
    if (action?.type === "load") element = { src: action.src, loop: action.loop, paused: !action.play };
    if (action?.type === "pause") element = action.unload ? { loop: false, paused: true } : { ...element, paused: true };
    return element;
  });
}

const checkResult = (post: AudioPost, status: number, now = 0): QueueEvent => ({ type: "checked", post, status, now });
const playingFile = (post: AudioPost): Element => ({ src: `https://a.tumblr.com/${post.id}.mp3`, loop: false, paused: false });
const silence: Element = { src: SILENCE_URL, loop: true, paused: false };

test("a track ending while the next is waking starts silence with loop on", () => {
  const [a, b, c] = [post("a"), post("b"), post("c")];
  const elements = run([a, b, c], false, [
    { type: "pick", post: a },
    checkResult(a, 200),
    // b's pre-warming check: it's waking, so auto-advance skips it and checks c.
    checkResult(b, 502),
    { type: "ended" },
  ]);
  expect(elements.slice(1)).toEqual([playingFile(a), playingFile(a), silence]);
});

test("the check resolving ready swaps the silence for the real file with loop off", () => {
  const [a, b] = [post("a"), post("b")];
  const elements = run([a, b], false, [
    { type: "pick", post: a },
    checkResult(a, 200),
    // a ends before b's pre-warming check is back. b is cold, and wakes up on its next check.
    { type: "ended" },
    checkResult(b, 502, 1_000),
    { type: "tick", now: 32_000 },
    checkResult(b, 206, 33_000),
  ]);
  expect(elements.slice(2)).toEqual([silence, silence, silence, playingFile(b)]);
});

test("a pause during the wait leaves the real file paused when it arrives", () => {
  const [a, b] = [post("a"), post("b")];
  const elements = run([a, b], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "ended" }, PAUSE, checkResult(b, 200)]);
  expect(elements.slice(2)).toEqual([silence, { ...silence, paused: true }, { ...playingFile(b), paused: true }]);
});

test("the queue ending with nothing ahead stops the silence and unloads it", () => {
  const [a, b] = [post("a"), post("b")];
  const deleted = run([a, b], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "ended" }, checkResult(b, 404)]);
  expect(deleted.slice(2)).toEqual([silence, { loop: false, paused: true }]);
  // A page that loads with nothing playable on it, at the end of the view, ends the wait too.
  const page1 = [a, post("b", "embed")];
  const loaded = run(page1, true, [
    { type: "pick", post: a },
    checkResult(a, 200),
    { type: "ended" },
    { type: "posts", posts: [...page1, post("c", "embed")], more: false },
  ]);
  expect(loaded.slice(2)).toEqual([silence, { loop: false, paused: true }]);
});

test("silence plays while the next page loads, and through the check of the track it brings", () => {
  const page1 = [post("a"), post("b", "embed")];
  const c = post("c");
  const elements = run(page1, true, [
    { type: "pick", post: page1[0] },
    checkResult(page1[0], 200),
    { type: "ended" },
    { type: "posts", posts: [...page1, c], more: false },
    checkResult(c, 200),
  ]);
  expect(elements.slice(2)).toEqual([silence, silence, playingFile(c)]);
});

test("silence never starts with nothing coming, and next on the last track leaves it playing", () => {
  const a = post("a");
  const ended = run([a], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "ended" }]);
  expect(ended.at(-1)).toEqual({ ...playingFile(a), paused: true });
  const next = run([a], false, [{ type: "pick", post: a }, checkResult(a, 200), { type: "next" }]);
  expect(next.at(-1)).toEqual(playingFile(a));
});

test("next to a track that isn't ready plays silence; picking one drops it, and it plays once ready", () => {
  const [a, b, c] = [post("a"), post("b"), post("c")];
  const elements = run([a, b, c], false, [
    { type: "pick", post: a },
    checkResult(a, 200),
    { type: "next" },
    PAUSE,
    // A pick plays its track once it's ready, even after a pause during the wait.
    { type: "pick", post: c },
    checkResult(c, 200),
  ]);
  expect(elements.slice(2)).toEqual([silence, { ...silence, paused: true }, { loop: false, paused: true }, playingFile(c)]);
});

test("while silence plays, the lock screen names the track it's waiting for", () => {
  const a = { ...post("a"), artist: "Some Artist", album: "Some Album", artUrl: "https://64.media.tumblr.com/a.jpg" };
  const details = { artist: "Some Artist", album: "Some Album", artwork: [{ src: "https://64.media.tumblr.com/a.jpg" }] };
  expect(sessionMetadata(a, { silent: false, waiting: false })).toEqual({ title: "a", ...details });
  expect(sessionMetadata(a, { silent: true, waiting: false })).toEqual({ title: "Waking up: a", ...details });
  expect(sessionMetadata(a, { silent: true, waiting: true })).toEqual({ title: "Loading more posts…" });
});
