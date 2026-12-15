import { expect, test, type Locator } from "@playwright/test";

// Tumblr's CDN allows cross-origin reads, which the file check before playing relies on.
const cors = { "access-control-allow-origin": "*" };

const post = (n: number, title: string) => ({
  id: String(n),
  postUrl: `https://blog-1.tumblr.com/post/${n}`,
  publishedAt: 1262304000 - n,
  title,
  artist: "Some Artist",
  bodyHtml: `<p>Caption ${n}.</p>`,
  track: { kind: "native", fileUrl: `https://a.tumblr.com/tumblr_${n}.mp3` },
});

// What a locked iPhone needs: the shared element keeps playing between tracks.
const element = (audio: Locator) =>
  audio.evaluate((a: HTMLAudioElement) => ({ src: a.src, loop: a.loop, playing: !a.paused }));

test("a track ending while the next file wakes up loops a silent file until that file is ready", async ({ page }) => {
  // The page's clock is faked so the test can skip ahead to the 31-second retry.
  await page.clock.install();
  await page.route("**/api/blogs/*/posts*", (route) =>
    route.fulfill({
      json: {
        blog: { username: "blog-1", title: "", avatarUrl: null, blogUrl: "https://blog-1.tumblr.com/", totalAudioPosts: 2 },
        posts: [post(1, "First Track"), post(2, "Second Track")],
        nextCursor: null,
      },
    }),
  );
  // The second file is checked while the first track plays. That check is held until the first
  // track has ended, then answers 502: the file is waking up. Every request after it gets the file.
  let answer502!: () => void;
  const firstEnded = new Promise<void>((resolve) => (answer502 = resolve));
  let secondFileRequests = 0;
  await page.route("https://a.tumblr.com/**", async (route) => {
    if (route.request().url().endsWith("/tumblr_2.mp3") && secondFileRequests++ === 0) {
      await firstEnded;
      return route.fulfill({ status: 502, headers: cors });
    }
    return route.fulfill({ path: `${__dirname}/silence.mp3`, headers: cors });
  });

  await page.goto("/blog-1");
  const silence = new URL("/silence.wav", page.url()).href;
  await page.getByText("Caption 1.").click();
  const bar = page.getByRole("region", { name: "Now playing" });
  const audio = bar.locator("audio");
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > 0)).toBe(true);

  // Play the rest of the first track fast: the routed file can't be seeked.
  await audio.evaluate((a: HTMLAudioElement) => (a.playbackRate = 16));
  await expect.poll(() => element(audio)).toEqual({ src: silence, loop: true, playing: true });
  // The bar shows the track being waited for, and the silent file doesn't move its clock.
  await expect(bar).toContainText("Second Track — Some Artist");
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.played.length && a.played.end(0))).toBeGreaterThan(0.5);
  const seek = bar.getByRole("slider", { name: "Seek" });
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00 of 0:00");
  await expect(seek).toBeDisabled();
  expect(await page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe("Waking up: Second Track");

  answer502();
  await expect(page.getByText(/Waking this file up/)).toBeVisible();
  expect(await element(audio)).toEqual({ src: silence, loop: true, playing: true });

  await page.clock.fastForward(31_000);
  await expect
    .poll(() => element(audio))
    .toEqual({ src: "https://a.tumblr.com/tumblr_2.mp3", loop: false, playing: true });
  await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe("Second Track");
});
