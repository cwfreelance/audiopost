// The player's side of the play queue: events go through the real queue, and the element is a plain
// object the actions are applied to the way the page applies them to the shared <audio> element.
import { expect, test } from "vitest";
import { playQueue, type PlayQueue, type QueueEvent } from "@/lib/play-queue";
import type { AudioPost } from "@/lib/posts";
import { playerAction, sessionMetadata, SILENCE } from "./player";

// Tumblr-hosted native tracks, so each is checked before it plays.
const post = (id: string): AudioPost => ({
  id,
  postUrl: `https://blog-1.tumblr.com/post/${id}`,
  publishedAt: 0,
  title: id,
  artist: "artist-1",
  bodyHtml: "",
  track: { kind: "native", fileUrl: `https://a.tumblr.com/${id}.mp3` },
});
const file = (post: AudioPost) => (post.track.kind === "native" ? post.track.fileUrl : "");
const checked = (post: AudioPost, status: number, now = 0): QueueEvent => ({ type: "checked", post, status, now });

// A page with these posts loaded, playing nothing yet.
function player(posts: AudioPost[], more = false) {
  let queue: PlayQueue = playQueue({ posts: [], more: false, statuses: {}, checks: [] }, { type: "posts", posts, more });
  const element = { src: "", loop: false, paused: true };
  return {
    element,
    queue: () => queue,
    send(event: QueueEvent) {
      const prev = queue;
      queue = playQueue(prev, event);
      const action = playerAction(prev, queue, event, { silent: element.src === SILENCE, paused: element.paused });
      // Loading a source pauses the element until it's played.
      if (action.do === "load") Object.assign(element, { src: action.src, loop: action.loop, paused: !action.play });
      if (action.do === "pause") Object.assign(element, { paused: true }, action.unload && { src: "", loop: false });
      return action;
    },
    // The listener pausing, from the bar or the lock screen.
    pause: () => void (element.paused = true),
  };
}

// a plays, and while it does, b's file is checked and turns out to be waking up.
function bWaking(...after: AudioPost[]) {
  const [a, b, c] = [post("a"), post("b"), post("c")];
  const page = player([a, b, c, ...after]);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));
  page.send(checked(b, 502));
  return { a, b, c, page };
}

test("a track ending while the next is waking starts the silent file, looping", () => {
  const { c, page } = bWaking();
  expect(page.element).toEqual({ src: file(page.queue().current!), loop: false, paused: false });

  // Auto-advance passes over b and checks c, which isn't back yet.
  expect(page.send({ type: "ended" })).toEqual({ do: "load", src: SILENCE, loop: true, play: true });
  expect(page.queue().current).toBe(c);
  expect(page.element).toEqual({ src: SILENCE, loop: true, paused: false });
});

test("the check coming back ready swaps the silent file for the real one, not looping", () => {
  const { c, page } = bWaking();
  page.send({ type: "ended" });

  expect(page.send(checked(c, 206))).toEqual({ do: "load", src: file(c), loop: false, play: true });
  expect(page.element).toEqual({ src: file(c), loop: false, paused: false });
});

test("silence keeps playing while the track waited for wakes up, and the retry swaps it in", () => {
  const { c, page } = bWaking();
  page.send({ type: "ended" });

  // c is waking too, with nothing after it: the queue stays on c and the silence goes on.
  expect(page.send(checked(c, 502, 1_000))).toEqual({ do: "nothing" });
  expect(page.queue().statuses.c).toEqual({ status: "waking", attempt: 1, retryAt: 32_000 });
  expect(page.send({ type: "tick", now: 32_000 })).toEqual({ do: "nothing" });
  expect(page.element).toEqual({ src: SILENCE, loop: true, paused: false });

  page.send(checked(c, 206, 33_000));
  expect(page.element).toEqual({ src: file(c), loop: false, paused: false });
});

test("a pause during the wait leaves the real file loaded but paused", () => {
  const { c, page } = bWaking();
  page.send({ type: "ended" });
  page.pause();

  expect(page.send(checked(c, 206))).toEqual({ do: "load", src: file(c), loop: false, play: false });
  expect(page.element).toEqual({ src: file(c), loop: false, paused: true });
});

test("next or previous during a paused wait plays", () => {
  // next, with nothing after c, waits on c again, this time playing.
  const first = bWaking();
  first.page.send({ type: "ended" });
  first.page.pause();
  expect(first.page.send({ type: "next" })).toEqual({ do: "load", src: SILENCE, loop: true, play: true });
  first.page.send(checked(first.c, 206));
  expect(first.page.element).toEqual({ src: file(first.c), loop: false, paused: false });

  // previous passes over b, still waking, to a, which is ready.
  const second = bWaking();
  second.page.send({ type: "ended" });
  second.page.pause();
  expect(second.page.send({ type: "previous" })).toEqual({ do: "load", src: file(second.a), loop: false, play: true });
});

test("picking a track that isn't ready during the wait stops the silence, and it plays when ready", () => {
  const d = post("d");
  const { page } = bWaking(d);
  page.send({ type: "ended" });
  page.pause();

  expect(page.send({ type: "pick", post: d })).toEqual({ do: "pause", unload: true });
  expect(page.element).toEqual({ src: "", loop: false, paused: true });
  page.send(checked(d, 206));
  expect(page.element).toEqual({ src: file(d), loop: false, paused: false });
});

test("the queue ending with nothing ahead stops the silence", () => {
  // b's check is still out when a ends, then b turns out deleted.
  const [a, b] = [post("a"), post("b")];
  const page = player([a, b]);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));
  page.send({ type: "ended" });
  expect(page.element).toEqual({ src: SILENCE, loop: true, paused: false });

  expect(page.send(checked(b, 404))).toEqual({ do: "pause", unload: true });
  expect(page.element).toEqual({ src: "", loop: false, paused: true });
});

test("a track waited for that gives up, with nothing after it, stops the silence", () => {
  const [a, b] = [post("a"), post("b")];
  const page = player([a, b]);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));
  page.send({ type: "ended" });
  for (let attempt = 1; attempt < 5; attempt++) {
    expect(page.send(checked(b, 502, attempt * 31_000))).toEqual({ do: "nothing" });
    page.send({ type: "tick", now: (attempt + 1) * 31_000 });
  }

  expect(page.send(checked(b, 502, 155_000))).toEqual({ do: "pause", unload: true });
  expect(page.queue().statuses.b).toEqual({ status: "gave-up" });
  expect(page.element).toEqual({ src: "", loop: false, paused: true });
});

test("the end of the loaded posts plays silence until the next page, then its first track", () => {
  const [a, b] = [post("a"), post("b")];
  const page = player([a], true);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));

  expect(page.send({ type: "ended" })).toEqual({ do: "load", src: SILENCE, loop: true, play: true });
  expect(page.queue().waiting).toBe(true);
  expect(page.send({ type: "posts", posts: [a, b], more: false })).toEqual({ do: "nothing" });
  page.send(checked(b, 206));
  expect(page.element).toEqual({ src: file(b), loop: false, paused: false });
});

test("a next page with nothing playable and no more pages stops the silence", () => {
  const a = post("a");
  const page = player([a], true);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));
  page.send({ type: "ended" });

  expect(page.send({ type: "posts", posts: [a], more: false })).toEqual({ do: "pause", unload: true });
});

test("the last track ending with nothing coming doesn't start silence", () => {
  const a = post("a");
  const page = player([a]);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));

  expect(page.send({ type: "ended" })).toEqual({ do: "nothing" });
  expect(page.send({ type: "next" })).toEqual({ do: "nothing" });
});

test("while silence fills a wait, the lock screen names the track being waited for", () => {
  const { c, page } = bWaking();
  expect(sessionMetadata(page.queue(), false)).toEqual({ title: "a", artist: "artist-1", album: undefined, artUrl: undefined });

  page.send({ type: "ended" });
  expect(sessionMetadata(page.queue(), true)).toEqual({ title: "Waking up: c", artist: "artist-1", album: undefined, artUrl: undefined });
  page.send(checked(c, 502));
  expect(sessionMetadata(page.queue(), true)?.title).toBe("Waking up: c");
  // Without the silent file, it's the track's own info.
  expect(sessionMetadata(page.queue(), false)?.title).toBe("c");
});

test("while silence waits on the next page, the lock screen says so", () => {
  const a = post("a");
  const page = player([a], true);
  page.send({ type: "pick", post: a });
  page.send(checked(a, 206));
  page.send({ type: "ended" });

  expect(sessionMetadata(page.queue(), true)).toEqual({ title: "Loading more posts…" });
});
