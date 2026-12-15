// The player's side of the play queue: the queue's steps in, and what the shared element does out,
// played on a stand-in element. Silence fills the wait for a track that isn't ready, so a locked
// iPhone keeps the page running until it is.
import { expect, test } from "vitest";
import { playQueue, type PlayQueue, type QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";
import { applyPlayerAction, mediaMetadata, pageFailedAction, playerAction, SILENCE_SRC, type Player } from "./player";

function post(id: string, kind: "native" | "embed" = "native"): AudioPost {
  const track =
    kind === "native"
      ? { kind, fileUrl: `https://a.tumblr.com/${id}.mp3` }
      : { kind, provider: "soundcloud", embedUrl: `https://w.soundcloud.com/player/?url=${id}` };
  return { id, postUrl: `https://blog-1.tumblr.com/post/${id}`, publishedAt: 0, title: id, artist: `${id} artist`, bodyHtml: "", track };
}
const file = (id: string) => `https://a.tumblr.com/${id}.mp3`;

// The shared element: a new source stops it, as loading one does.
class FakeAudio implements Player {
  #src = "";
  loop = false;
  paused = true;
  get src() {
    return this.#src;
  }
  set src(src: string) {
    this.#src = src;
    this.paused = true;
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

// Besides the queue's events, the listener can pause the element, and the next page can fail to load.
type Step = QueueEvent | { type: "listener pauses" } | { type: "page fails" };

// Runs the steps in order, driving the element as the page does, and returns its state after each.
function run(posts: AudioPost[], more: boolean, steps: Step[]) {
  const audio = new FakeAudio();
  let queue: PlayQueue = playQueue({ posts: [], more: false, statuses: {}, checks: [] }, { type: "posts", posts, more });
  let pageFailed = false;
  return steps.map((step) => {
    let action;
    if (step.type === "listener pauses") audio.pause();
    else if (step.type === "page fails") {
      pageFailed = true;
      action = pageFailedAction(queue, audio);
    } else {
      const prev = queue;
      queue = playQueue(prev, step);
      action = playerAction(prev, step, queue, audio, pageFailed);
    }
    if (action) applyPlayerAction(audio, action);
    return { src: audio.src, loop: audio.loop, paused: audio.paused, queue };
  });
}

const checked = (post: AudioPost, status: number, now: number): QueueEvent => ({ type: "checked", post, status, now });
const silence = { src: SILENCE_SRC, loop: true, paused: false };

// a plays; b, after it, is waking; c's check is still out when a ends, so the queue moves to c.
const [a, b, c] = [post("a"), post("b"), post("c")];
const cWaitsAfterA: Step[] = [
  { type: "pick", post: a },
  checked(a, 206, 0),
  checked(b, 502, 0),
  { type: "ended" },
];

test("a track ending while the next is waking starts silence with loop on, and the wait goes on while files fail", () => {
  const states = run([a, b, c], false, [...cWaitsAfterA, checked(c, 502, 1_000), { type: "tick", now: 2_000 }]);
  expect(states[1]).toMatchObject({ src: file("a"), loop: false, paused: false });
  expect(states[2]).toMatchObject({ src: file("a"), loop: false, paused: false });
  expect(states.slice(3)).toMatchObject([silence, silence, silence]);
  // The stall the silence covers: c is waking too, with its retry 31 seconds away.
  expect(states.at(-1)!.queue.statuses.c).toMatchObject({ status: "waking" });
});

test("the check resolving ready swaps to the real file with loop off", () => {
  const states = run([a, b, c], false, [
    ...cWaitsAfterA,
    checked(c, 502, 1_000),
    { type: "tick", now: 32_000 },
    checked(c, 206, 33_000),
  ]);
  expect(states.at(-2)).toMatchObject(silence);
  expect(states.at(-1)).toMatchObject({ src: file("c"), loop: false, paused: false });
});

test("a pause during the wait leaves the real file paused when it arrives", () => {
  const states = run([a, b, c], false, [...cWaitsAfterA, { type: "listener pauses" }, checked(c, 206, 1_000)]);
  expect(states.at(-2)).toMatchObject({ src: SILENCE_SRC, loop: true, paused: true });
  expect(states.at(-1)).toMatchObject({ src: file("c"), loop: false, paused: true });
});

test("next after a pause during the wait plays what it moves to: the listener chose it", () => {
  const d = post("d");
  const states = run([a, b, c, d], false, [
    ...cWaitsAfterA,
    { type: "listener pauses" },
    { type: "next" },
    checked(d, 206, 1_000),
  ]);
  // Next moved on to d, whose check is out: the wait resumes, and d plays when it's ready.
  expect(states.at(-2)).toMatchObject(silence);
  expect(states.at(-1)).toMatchObject({ src: file("d"), loop: false, paused: false });
});

test("the queue ending with nothing ahead stops silence", () => {
  // c fails all 5 of its attempts while the element waits, and nothing is after it.
  const failing = [1, 2, 3, 4].flatMap((n): QueueEvent[] => [checked(c, 502, n * 31_000), { type: "tick", now: (n + 1) * 31_000 }]);
  const states = run([a, b, c], false, [...cWaitsAfterA, ...failing, checked(c, 502, 200_000)]);
  expect(states.at(-2)).toMatchObject(silence);
  expect(states.at(-1)).toMatchObject({ loop: false, paused: true });
  expect(states.at(-1)!.queue.statuses.c).toEqual({ status: "gave-up" });
});

test("waiting for another page plays silence, and a page with nothing to play ends it with the last track back, paused", () => {
  const page1 = [a, post("e1", "embed")];
  const page2 = [...page1, post("e2", "embed")];
  const states = run(page1, true, [
    { type: "pick", post: a },
    checked(a, 206, 0),
    { type: "ended" },
    { type: "posts", posts: page2, more: false },
  ]);
  expect(states[2]).toMatchObject(silence);
  expect(states[2].queue.waiting).toBe(true);
  // Playing it again works as it did before the wait: a is back in the element.
  expect(states[3]).toMatchObject({ src: file("a"), loop: false, paused: true });
});

test("a page that fails to load ends a wait for it, and one that had already failed never starts one", () => {
  const page1 = [a, post("e1", "embed")];
  const failsDuringWait = run(page1, true, [{ type: "pick", post: a }, checked(a, 206, 0), { type: "ended" }, { type: "page fails" }]);
  expect(failsDuringWait[2]).toMatchObject(silence);
  expect(failsDuringWait[3]).toMatchObject({ src: file("a"), loop: false, paused: true });

  const failedBefore = run(page1, true, [{ type: "pick", post: a }, checked(a, 206, 0), { type: "page fails" }, { type: "ended" }]);
  expect(failedBefore[3]).toMatchObject({ src: file("a"), loop: false });
});

test("silence starts only when a track ends or next is pressed: picking a track whose file is checked pauses, as before", () => {
  // b's file is being checked ahead of time while a plays.
  const states = run([a, b], false, [{ type: "pick", post: a }, checked(a, 206, 0), { type: "pick", post: b }]);
  expect(states.at(-1)).toMatchObject({ src: file("a"), loop: false, paused: true });
});

test("picking a track during the wait ends it, and the picked track plays once it's ready", () => {
  const d = post("d");
  const states = run([a, b, c, d], false, [...cWaitsAfterA, { type: "listener pauses" }, { type: "pick", post: d }, checked(d, 206, 1_000)]);
  expect(states.at(-2)).toMatchObject({ loop: false, paused: true });
  expect(states.at(-1)).toMatchObject({ src: file("d"), loop: false, paused: false });
});

test("the lock screen names what the wait is for, and the track itself once it plays", () => {
  const [, , , cChecking] = run([a, b, c], false, cWaitsAfterA).map((state) => state.queue);
  expect(mediaMetadata(cChecking, true)).toEqual({ title: "Waking up: c", artist: "c artist", album: undefined, artUrl: undefined });
  expect(mediaMetadata(cChecking, false)).toMatchObject({ title: "c", artist: "c artist" });

  const [, , waiting] = run([a, post("e1", "embed")], true, [{ type: "pick", post: a }, checked(a, 206, 0), { type: "ended" }]);
  expect(mediaMetadata(waiting.queue, true)).toEqual({ title: "Loading more posts…" });
});
