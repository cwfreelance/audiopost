import { expect, test } from "@playwright/test";

// Tumblr's CDN allows cross-origin reads, which the file check before playing relies on.
const cors = { "access-control-allow-origin": "*" };
const post = (id: string, title: string) => ({
  id,
  postUrl: `https://blog-1.tumblr.com/post/${id}`,
  publishedAt: 1262304000,
  title,
  bodyHtml: `<p>Caption ${id}.</p>`,
  track: { kind: "native", fileUrl: `https://a.tumblr.com/tumblr_${id}.mp3` },
});

test("a track that ends while the next file wakes up loops silence, then plays the next track once it's ready", async ({ page }) => {
  // The waking file's retry is 31 seconds out: the test moves the clock instead of waiting.
  await page.clock.install();
  await page.route("**/api/blogs/*/posts*", (route) =>
    route.fulfill({
      json: {
        blog: { username: "blog-1", title: "", avatarUrl: null, blogUrl: "https://blog-1.tumblr.com/", totalAudioPosts: 2 },
        posts: [post("1", "First Track"), post("2", "Second Track")],
        nextCursor: null,
      },
    }),
  );
  await page.route("https://a.tumblr.com/tumblr_1.mp3", (route) =>
    route.fulfill({ path: `${__dirname}/silence.mp3`, headers: cors }),
  );
  // The second file is dormant: its first check, sent while the first track plays, comes back 502
  // only after that track has ended. Every request after it gets the file.
  let answerFirstCheck!: () => void;
  const firstTrackEnded = new Promise<void>((resolve) => (answerFirstCheck = resolve));
  let requests = 0;
  await page.route("https://a.tumblr.com/tumblr_2.mp3", async (route) => {
    if (requests++ > 0) return route.fulfill({ path: `${__dirname}/silence.mp3`, headers: cors });
    await firstTrackEnded;
    return route.fulfill({ status: 502, headers: cors });
  });

  await page.goto("/blog-1");
  await page.getByText("Caption 1.").click();
  const audio = page.getByRole("region", { name: "Now playing" }).locator("audio");
  const player = () =>
    audio.evaluate((el: HTMLAudioElement) => ({ src: el.getAttribute("src"), loop: el.loop, playing: !el.paused }));
  await expect.poll(player).toEqual({ src: "https://a.tumblr.com/tumblr_1.mp3", loop: false, playing: true });

  // The first track plays through, fast: the faked file can't be seeked in, and it's 10 seconds long.
  await audio.evaluate((el: HTMLAudioElement) => (el.playbackRate = 16));
  await expect.poll(player).toEqual({ src: "/silence.wav", loop: true, playing: true });
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe("Waking up: Second Track");

  answerFirstCheck();
  await expect(page.getByText(/Waking this file up/)).toBeVisible();
  expect(await player()).toEqual({ src: "/silence.wav", loop: true, playing: true });
  await page.clock.runFor(31_000);
  await expect.poll(player).toEqual({ src: "https://a.tumblr.com/tumblr_2.mp3", loop: false, playing: true });
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe("Second Track");
});
