// Seam 4, the player: the play queue's steps in, what the shared <audio> element does out. Events
// run through the real play queue, and a stand-in element follows each action the way `send` does.
import { expect, test } from "vitest";
import { playQueue, type PlayQueue, type QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";
import { playerAction, SILENCE, silenceMetadata } from "./player";

const file = (id: string) => `https://a.tumblr.com/${id}.mp3`;

// A native track's file is on Tumblr's CDN unless another host is given.
function post(id: string, kind: "native" | "embed" = "native", host = "a.tumblr.com"): AudioPost {
  const track =
    kind === "native"
      ? { kind, fileUrl: `https://${host}/${id}.mp3` }
      : { kind, provider: "soundcloud", embedUrl: `https://w.soundcloud.com/player/?url=${id}` };
  return { id, postUrl: `https://blog-1.tumblr.com/post/${id}`, publishedAt: 0, title: id, bodyHtml: "", track };
}

const checked = (post: AudioPost, status: number, now: number): QueueEvent => ({ type: "checked", post, status, now });
const silence = { type: "load", src: SILENCE, loop: true, play: true };
const stopped = { src: "", loop: false, paused: true };

// The player over the view's posts. `send` steps the queue and returns what the element was told to
// do; `element` is the element after it, and `pause` is the listener pausing it.
function player(posts: AudioPost[], more = false) {
  let queue: PlayQueue = playQueue({ posts: [], more: false, statuses: {}, checks: [] }, { type: "posts", posts, more });
  const element = { ...stopped };
  return {
    element,
    queue: () => queue,
    pause: () => void (element.paused = true),
    send(event: QueueEvent) {
      const prev = queue;
      queue = playQueue(prev, event);
      // A track that ends leaves the element paused.
      if (event.type === "ended") element.paused = true;
      const action = playerAction(event, prev, queue, { silent: element.src === SILENCE, paused: element.paused });
      if (action?.type === "load") Object.assign(element, { src: action.src, loop: action.loop, paused: !action.play });
      if (action?.type === "pause") Object.assign(element, action.unload ? stopped : { paused: true });
      return action;
    },
  };
}

// a plays, and b's pre-warming check is sent but not back yet.
function playing(posts: AudioPost[], more = false) {
  const p = player(posts, more);
  p.send({ type: "pick", post: posts[0] });
  p.send(checked(posts[0], 206, 0));
  return p;
}

test("a track that ends while the next one is waking up starts silence, looped, and it holds through the retries", () => {
  const [a, b] = [post("a"), post("b")];
  const p = playing([a, b]);
  expect(p.send({ type: "ended" })).toEqual(silence);
  // b turns out cold, and is checked again 31 seconds later.
  const waking = [p.send(checked(b, 502, 1_000)), p.send({ type: "tick", now: 2_000 }), p.send({ type: "tick", now: 32_000 })];
  expect(waking).toEqual([undefined, undefined, undefined]);
  expect(p.queue().statuses.b).toEqual({ status: "checking", attempt: 2 });
  expect(p.element).toEqual({ src: SILENCE, loop: true, paused: false });
});

test("auto-advance passing a waking track for one still being checked starts silence too", () => {
  const [a, b, c] = [post("a"), post("b"), post("c")];
  const p = playing([a, b, c]);
  // b is cold, so c is checked next, and a ends before c's check is back.
  p.send(checked(b, 502, 1_000));
  expect(p.send({ type: "ended" })).toEqual(silence);
  expect(p.queue().current?.id).toBe("c");
});

test("the check coming back ready swaps the silence for the track's file, with loop off", () => {
  const [a, b] = [post("a"), post("b")];
  const p = playing([a, b]);
  p.send({ type: "ended" });
  p.send(checked(b, 502, 1_000));
  p.send({ type: "tick", now: 32_000 });
  expect(p.send(checked(b, 206, 33_000))).toEqual({ type: "load", src: file("b"), loop: false, play: true });
  expect(p.element).toEqual({ src: file("b"), loop: false, paused: false });
});

test("a pause during the wait leaves the track's file loaded but paused when it arrives", () => {
  const [a, b] = [post("a"), post("b")];
  const p = playing([a, b]);
  p.send({ type: "ended" });
  p.pause();
  expect(p.send(checked(b, 206, 1_000))).toEqual({ type: "load", src: file("b"), loop: false, play: false });
  expect(p.element).toEqual({ src: file("b"), loop: false, paused: true });
});

test("what the listener asks for plays, even if they paused the silence", () => {
  const [a, b, c] = [post("a"), post("b"), post("c", "native", "files.example.com")];
  const p = playing([a, b, c]);
  p.send({ type: "ended" });
  p.pause();
  // c isn't on Tumblr's CDN, so it plays without a check.
  expect(p.send({ type: "next" })).toEqual({ type: "load", src: "https://files.example.com/c.mp3", loop: false, play: true });
});

test("the queue ending with nothing ahead stops the silence and unloads it", () => {
  const [a, b] = [post("a"), post("b")];
  const p = playing([a, b]);
  p.send({ type: "ended" });
  // b was deleted, and nothing comes after it.
  expect(p.send(checked(b, 404, 1_000))).toEqual({ type: "pause", unload: true });
  expect(p.element).toEqual(stopped);
});

test("a track that ends past the loaded posts plays silence while the next page loads", () => {
  const page1 = [post("1"), post("2", "embed")];
  const next = post("3");
  const p = playing(page1, true);
  expect(p.send({ type: "ended" })).toEqual(silence);
  // The next page's track is checked first.
  expect(p.send({ type: "posts", posts: [...page1, next], more: false })).toBeUndefined();
  expect(p.send(checked(next, 206, 1_000))).toEqual({ type: "load", src: file("3"), loop: false, play: true });
});

test("a page that arrives with nothing to play, at the end of the view, stops the silence", () => {
  const page1 = [post("1"), post("2", "embed")];
  const p = playing(page1, true);
  p.send({ type: "ended" });
  expect(p.send({ type: "posts", posts: [...page1, post("3", "embed")], more: false })).toEqual({ type: "pause", unload: true });
  expect(p.element).toEqual(stopped);
});

test("next to a track that isn't ready starts silence, but picking one pauses as before, and stops the silence", () => {
  const [a, b, c] = [post("a"), post("b"), post("c")];
  const p = playing([a, b, c]);
  expect(p.send({ type: "next" })).toEqual(silence);
  expect(p.send({ type: "pick", post: c })).toEqual({ type: "pause", unload: true });
  expect(p.element).toEqual(stopped);
  // c plays once it's ready, as a picked track always has.
  expect(p.send(checked(c, 206, 1_000))).toEqual({ type: "load", src: file("c"), loop: false, play: true });
  // Away from silence, picking a track still being checked pauses the one playing.
  expect(p.send({ type: "pick", post: b })).toEqual({ type: "pause", unload: false });
});

test("with no wait, tracks play back to back, and the end of the view leaves the player alone", () => {
  const [a, b] = [post("a"), post("b")];
  const p = playing([a, b]);
  p.send(checked(b, 206, 1_000));
  expect(p.send({ type: "ended" })).toEqual({ type: "load", src: file("b"), loop: false, play: true });
  expect(p.send({ type: "ended" })).toBeUndefined();
  expect(p.send({ type: "next" })).toBeUndefined();
});

test("while silence plays, the lock screen names the track waking up, or says more posts are loading", () => {
  const a = post("a");
  const b = { ...post("b"), title: "Second", artist: "Some Artist", album: "Some Album", artUrl: "https://64.media.tumblr.com/b.jpg" };
  const waking = playing([a, b]);
  waking.send({ type: "ended" });
  expect(silenceMetadata(waking.queue())).toEqual({
    title: "Waking up: Second",
    artist: "Some Artist",
    album: "Some Album",
    artUrl: "https://64.media.tumblr.com/b.jpg",
  });
  const loading = playing([b], true);
  loading.send({ type: "ended" });
  expect(silenceMetadata(loading.queue())).toEqual({ title: "Loading more posts…" });
});
