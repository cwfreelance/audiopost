import { expect, test } from "@playwright/test";

const post = (id: string) => ({
  id,
  postUrl: `https://blog-1.tumblr.com/post/${id}`,
  publishedAt: 1262304000,
  title: `Track ${id}`,
  bodyHtml: `<p>Caption ${id}.</p>`,
  track: { kind: "native", fileUrl: `https://a.tumblr.com/tumblr_${id}.mp3` },
});

test("a track ending while the next file wakes up loops silence until the retry plays it", async ({ page }) => {
  // The page's clock is faked, so the retry 31 seconds after a 502 can be skipped to.
  await page.clock.install();
  await page.route("**/api/blogs/*/posts*", (route) =>
    route.fulfill({
      json: {
        blog: { username: "blog-1", title: "", avatarUrl: null, blogUrl: "https://blog-1.tumblr.com/", totalAudioPosts: 2 },
        posts: [post("1"), post("2")],
        nextCursor: null,
      },
    }),
  );
  // The second file's first check is held until the first track has ended, then it 502s. Every
  // other request, checks and playback alike, gets a real file.
  let answerFirstCheck!: () => void;
  const firstCheckAnswered = new Promise<void>((resolve) => (answerFirstCheck = resolve));
  let secondFileRequests = 0;
  await page.route("https://a.tumblr.com/**", async (route) => {
    const headers = { "access-control-allow-origin": "*" };
    if (route.request().url().endsWith("/tumblr_2.mp3") && ++secondFileRequests === 1) {
      await firstCheckAnswered;
      return route.fulfill({ status: 502, headers });
    }
    return route.fulfill({ path: `${__dirname}/silence.mp3`, headers });
  });

  await page.goto("/blog-1");
  await page.getByText("Caption 1.").click();
  const audio = page.getByRole("region", { name: "Now playing" }).locator("audio");
  const element = () =>
    audio.evaluate((a: HTMLAudioElement) => ({ src: a.src.replace(location.origin, ""), loop: a.loop, playing: !a.paused }));

  // The first track plays, at 16 times speed so its 10 seconds pass quickly. (A fulfilled route
  // can't be seeked.)
  await expect.poll(element).toEqual({ src: "https://a.tumblr.com/tumblr_1.mp3", loop: false, playing: true });
  await audio.evaluate((a: HTMLAudioElement) => (a.playbackRate = 16));

  // It ends while the second file is still being checked: silence loops in its place.
  const silence = { src: "/silence.wav", loop: true, playing: true };
  await expect.poll(element).toEqual(silence);
  answerFirstCheck();
  await expect(page.getByText("Waking this file up.")).toBeVisible();
  expect(await element()).toEqual(silence);
  // The bar names the track coming up, at 0:00, and the lock screen says it's waking up.
  const bar = page.getByRole("region", { name: "Now playing" });
  await expect(bar).toContainText("Track 2");
  await expect(bar.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuetext", "0:00 of 0:00");
  const lockScreenTitle = () => page.evaluate(() => navigator.mediaSession.metadata?.title);
  await expect.poll(lockScreenTitle).toBe("Waking up: Track 2");

  // The retry, 31 seconds after the 502, succeeds and swaps in the real file.
  await page.clock.fastForward(31_000);
  await expect.poll(element).toEqual({ src: "https://a.tumblr.com/tumblr_2.mp3", loop: false, playing: true });
  expect(secondFileRequests).toBeGreaterThanOrEqual(2);
  await expect.poll(lockScreenTitle).toBe("Track 2");
});
