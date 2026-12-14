import { expect, test } from "@playwright/test";

const track = (id: string, title: string) => ({
  id,
  postUrl: `https://blog-1.tumblr.com/post/${id}`,
  publishedAt: 1262304000 - Number(id),
  title,
  bodyHtml: `<p>Caption ${id}.</p>`,
  track: { kind: "native", fileUrl: `https://a.tumblr.com/tumblr_${id}.mp3` },
});

test("a track that ends while the next file wakes up plays looping silence, until the file plays", async ({ page }) => {
  // The file check's 31-second retry runs off the page's clock.
  await page.clock.install();
  await page.route("**/api/blogs/*/posts*", (route) =>
    route.fulfill({
      json: {
        blog: { username: "blog-1", title: "", avatarUrl: null, blogUrl: "https://blog-1.tumblr.com/", totalAudioPosts: 2 },
        posts: [track("1", "First Track"), track("2", "Second Track")],
        nextCursor: null,
      },
    }),
  );
  // The second file's first check, made while the first track plays, is held until that track has
  // ended, then answers 502: the file is waking up. Every later request is served.
  let wake!: () => void;
  const woken = new Promise<void>((resolve) => (wake = resolve));
  let secondRequests = 0;
  await page.route("https://a.tumblr.com/**", async (route) => {
    const headers = { "access-control-allow-origin": "*" };
    if (route.request().url().includes("tumblr_2") && secondRequests++ === 0) {
      await woken;
      return route.fulfill({ status: 502, headers });
    }
    return route.fulfill({ path: `${__dirname}/silence.mp3`, headers });
  });

  await page.goto("/blog-1");
  await page.getByText("Caption 1.").click();
  const bar = page.getByRole("region", { name: "Now playing" });
  const audio = bar.locator("audio");
  const element = () =>
    audio.evaluate((el: HTMLAudioElement) => ({ src: el.getAttribute("src"), loop: el.loop, playing: !el.paused }));
  await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.currentTime > 0)).toBe(true);

  // Finish the first track sooner. The routed file can't be seeked: the route doesn't serve ranges.
  await audio.evaluate((el: HTMLAudioElement) => (el.playbackRate = 16));
  await expect.poll(element).toEqual({ src: "/silence.wav", loop: true, playing: true });
  await expect(bar).toContainText("Second Track");
  await expect(bar).toContainText("0:00");

  // The 502 arrives: the wait goes on through the retry's countdown.
  wake();
  await expect(page.getByText(/Waking this file up/)).toBeVisible();
  expect(await element()).toEqual({ src: "/silence.wav", loop: true, playing: true });

  // The retry's check succeeds, and the real file replaces the silence.
  await page.clock.fastForward(32_000);
  await expect
    .poll(element)
    .toEqual({ src: "https://a.tumblr.com/tumblr_2.mp3", loop: false, playing: true });
  expect(secondRequests).toBeGreaterThanOrEqual(2);
});
