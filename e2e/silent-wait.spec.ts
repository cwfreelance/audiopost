import { expect, test, type Route } from "@playwright/test";

const track = (id: string) => ({
  id,
  postUrl: `https://blog-1.tumblr.com/post/${id}`,
  publishedAt: 1262304000,
  title: `Track ${id}`,
  bodyHtml: `<p>Caption ${id}.</p>`,
  track: { kind: "native", fileUrl: `https://a.tumblr.com/tumblr_${id}.mp3` },
});

test("a track that ends while the next file wakes up loops silence until the one after it is ready", async ({ page }) => {
  await page.route("**/api/blogs/*/posts*", (route) =>
    route.fulfill({
      json: {
        blog: { username: "blog-1", title: "", avatarUrl: null, blogUrl: "https://blog-1.tumblr.com/", totalAudioPosts: 3 },
        posts: [track("1"), track("2"), track("3")],
        nextCursor: null,
      },
    }),
  );
  // The second file is dormant: its check is a 502, so auto-advance skips it and checks the third,
  // whose answer is held back until the first track has ended.
  const cors = { "access-control-allow-origin": "*" };
  let thirdCheck: (route: Route) => void;
  const thirdChecked = new Promise<Route>((resolve) => (thirdCheck = resolve));
  await page.route("https://a.tumblr.com/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (route.request().resourceType() === "fetch") {
      if (pathname === "/tumblr_2.mp3") return route.fulfill({ status: 502, headers: cors });
      if (pathname === "/tumblr_3.mp3") return thirdCheck(route);
    }
    return route.fulfill({ path: `${__dirname}/silence.mp3`, headers: cors });
  });

  await page.goto("/blog-1");
  await page.getByText("Caption 1.").click();
  const bar = page.getByRole("region", { name: "Now playing" });
  const audio = bar.locator("audio");
  const player = () =>
    audio.evaluate((audio: HTMLAudioElement) => ({
      src: audio.getAttribute("src"),
      loop: audio.loop,
      playing: !audio.paused,
      lockScreen: navigator.mediaSession.metadata?.title,
    }));
  await expect.poll(player).toMatchObject({ src: "https://a.tumblr.com/tumblr_1.mp3", playing: true });

  // Pre-warming has reached the third file; then the first track runs to its end, fast. (The faked
  // CDN doesn't serve byte ranges, so it can't seek there.)
  const third = await thirdChecked;
  await audio.evaluate((audio: HTMLAudioElement) => (audio.playbackRate = 16));
  await expect.poll(player).toEqual({ src: "/silence.wav", loop: true, playing: true, lockScreen: "Waking up: Track 3" });
  await expect(bar).toContainText("Track 3");
  await expect(bar.getByRole("slider", { name: "Seek" })).toHaveAttribute("aria-valuetext", "0:00 of 0:00");

  await third.fulfill({ path: `${__dirname}/silence.mp3`, headers: cors });
  await expect.poll(player).toEqual({
    src: "https://a.tumblr.com/tumblr_3.mp3",
    loop: false,
    playing: true,
    lockScreen: "Track 3",
  });
});
