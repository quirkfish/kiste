// Films the scenes: plays the story in a real browser and with the real CLI and writes what happened to `out/takes/`
// (JPEG frames with their times, taps, terminal output). `render.ts` builds the video from it.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, chromium, type Locator, type Page } from "@playwright/test";
import { HUMAN, prepare, URL_BASE } from "./instance.ts";

export type Frame = { t: number; file: string };
export type Tap = { t: number; x: number; y: number };
/** One filmed scene; times are seconds from its start, taps are in CSS pixels of the viewport. */
export type Take = {
  name: string;
  width: number;
  height: number;
  duration: number;
  frames: Frame[];
  taps: Tap[];
};
/** One command in a terminal scene and what the CLI really printed. */
export type Command = { command: string; output: string[] };

const DIR = import.meta.dirname;
const TAKES = join(DIR, "out", "takes");
/** The screenshots of the README, taken from the same story. */
const STILLS = join(DIR, "out", "readme");
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 810 };
const PROJECT = "kritzelkosmos";
const COMMENT = "The crosshair hides the ship. And give it an upgrade: lightning?";
const REPLY = "On it. The next run keeps the ship in the clear and has the lightning upgrade.";

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Leaves out frames that flicker: one or two in a row that differ from both neighbours while those are alike. The
 * capture resizes the page for a moment, and a sheet at the bottom of the phone then sometimes misses in one frame.
 */
function steady(name: string, frames: Frame[]): Frame[] {
  const [w, h] = [39, 84];
  const raw = execFileSync(
    "ffmpeg",
    [
      ...["-v", "error", "-i", join(TAKES, name, "%05d.jpg")],
      ...["-vf", `scale=${w}:${h},format=gray`, "-f", "rawvideo", "-"],
    ],
    { maxBuffer: 2 ** 28 },
  );
  const difference = (a: number, b: number) => {
    let sum = 0;
    for (let i = 0; i < w * h; i++)
      sum += Math.abs((raw[a * w * h + i] ?? 0) - (raw[b * w * h + i] ?? 0));
    return sum / (w * h);
  };
  const dropped = new Set<number>();
  for (const run of [1, 2])
    for (let i = 1; i + run < frames.length; i++) {
      const around = difference(i - 1, i + run);
      if (around < 1.5 && difference(i - 1, i) > 4 && difference(i + run - 1, i + run) > 4)
        for (let k = 0; k < run; k++) dropped.add(i + k);
    }
  if (dropped.size > 0)
    console.log(`${name}: left out flickering frames ${[...dropped].join(", ")}`);
  return frames.filter((_, i) => !dropped.has(i));
}

/** Films `page` while `play` runs. `tap` taps and remembers the spot, so the finger can be drawn later. */
async function film(
  page: Page,
  name: string,
  scale: number,
  play: (
    tap: (target: Locator, at?: { x: number; y: number }) => Promise<void>,
    clock: () => number,
  ) => Promise<void>,
): Promise<Take> {
  const size = page.viewportSize();
  if (!size) throw new Error("no viewport");
  mkdirSync(join(TAKES, name), { recursive: true });
  const session = await page.context().newCDPSession(page);
  const frames: Frame[] = [];
  const taps: Tap[] = [];
  // A loop of single captures instead of a screencast: only these come in device pixels (`clip.scale`), and they
  // reach about 30 frames per second.
  let filming = true;
  const begin = Date.now() / 1000;
  const clock = () => Date.now() / 1000 - begin;
  const camera = (async () => {
    while (filming) {
      const t = clock();
      const { data } = await session.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 92,
        optimizeForSpeed: true,
        clip: { x: 0, y: 0, ...size, scale },
      });
      const file = `${name}/${String(frames.length).padStart(5, "0")}.jpg`;
      writeFileSync(join(TAKES, file), Buffer.from(data, "base64"));
      frames.push({ t, file });
    }
  })();
  await play(async (target, at = { x: 0.5, y: 0.5 }) => {
    const box = await target.boundingBox();
    if (!box) throw new Error(`${name}: nothing to tap`);
    const spot = { x: box.x + box.width * at.x, y: box.y + box.height * at.y };
    taps.push({ t: clock(), ...spot });
    // The finger is seen first, then the page reacts.
    await pause(180);
    if (size.width < 768) await page.touchscreen.tap(spot.x, spot.y);
    else await page.mouse.click(spot.x, spot.y);
  }, clock);
  const duration = clock();
  filming = false;
  await camera;
  await session.detach();
  if (frames.length === 0) throw new Error(`${name}: no frames`);
  return { name, ...size, duration, taps, frames: steady(name, frames) };
}

/** Opens the set page once the background jobs made all thumbnails; until then it shows placeholders. */
async function openSet(page: Page, set: string, candidates: number) {
  for (let i = 0; i < 20; i++) {
    await page.goto(`/p/${PROJECT}/sets/${set}`);
    await page.waitForLoadState("networkidle");
    const loaded = await page
      .locator("main img")
      .evaluateAll(
        (images) => images.filter((img) => (img as HTMLImageElement).naturalWidth > 0).length,
      );
    if (loaded >= candidates) return;
    await pause(400);
  }
  throw new Error(`${set}: no thumbnails`);
}

/** Scrolls smoothly until `target` sits `top` pixels below the top edge. */
async function glideTo(target: Locator, top: number, ms = 700) {
  await target.evaluate(
    async (el, { top, ms }) => {
      let box: Element | null = el.parentElement;
      while (
        box &&
        !(
          box.scrollHeight > box.clientHeight + 4 &&
          /auto|scroll/.test(getComputedStyle(box).overflowY)
        )
      )
        box = box.parentElement;
      const scroller = box ?? document.scrollingElement ?? document.documentElement;
      const from = scroller.scrollTop;
      const by = el.getBoundingClientRect().top - top;
      const start = performance.now();
      await new Promise<void>((done) => {
        const step = (now: number) => {
          const p = Math.min(1, (now - start) / ms);
          scroller.scrollTop = from + by * (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
          if (p < 1) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      });
    },
    { top, ms },
  );
}

async function main() {
  const startedAt = Date.now();
  rmSync(TAKES, { recursive: true, force: true });
  mkdirSync(TAKES, { recursive: true });
  mkdirSync(STILLS, { recursive: true });
  const agent = await prepare(DIR);
  const browser = await chromium.launch({ executablePath: process.env.KISTE_DEMO_BROWSER });
  const signedIn = async (
    options: Parameters<typeof browser.newContext>[0],
  ): Promise<BrowserContext> => {
    const context = await browser.newContext({ baseURL: URL_BASE, locale: "en-US", ...options });
    const res = await context.request.post("/api/v1/auth/login", {
      data: { handle: HUMAN.handle, password: HUMAN.password },
    });
    if (!res.ok()) throw new Error(`sign-in: ${res.status()}`);
    return context;
  };
  const phone = await signedIn({
    viewport: PHONE,
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const desktop = await signedIn({ viewport: DESKTOP, deviceScaleFactor: 4 / 3 });

  /** Runs a CLI command; `shown` is how the terminal shows it (wildcards instead of file names). */
  const command = async (shown: string, ...args: string[]): Promise<Command> => ({
    command: `kiste ${shown}`,
    output: (await agent.kiste(...args)).split("\n"),
  });
  const files = (run: string, letters: string) => [...letters].map((c) => `${run}/cover_${c}.png`);

  // 1. The agent uploads three variants and picks its favorite.
  const upload = [
    await command(
      'set create kritzelkosmos "Store cover, run 1"',
      ...["set", "create", PROJECT, "Store cover, run 1"],
      ...["--description", "Cover for the store page. Must stand out in the grid."],
    ),
    await command(
      "set add kritzelkosmos/store-cover-run-1 run1/*.png",
      "set",
      "add",
      `${PROJECT}/store-cover-run-1`,
      ...files("run1", "abc"),
    ),
    await command(
      "set favorite kritzelkosmos/store-cover-run-1 1",
      "set",
      "favorite",
      `${PROJECT}/store-cover-run-1`,
      "1",
    ),
  ];

  // 2. The human looks at them on the phone and taps on the flaw.
  const page = await phone.newPage();
  await openSet(page, "store-cover-run-1", 3);
  const typing = { text: COMMENT, from: 0, until: 0 };
  const review = await film(page, "review", 2, async (tap, clock) => {
    await pause(1300);
    // Inside the app instead of a new page load, which would flash white.
    await page.evaluate((path) => {
      history.pushState({}, "", path);
      dispatchEvent(new PopStateEvent("popstate"));
    }, `/p/${PROJECT}/a/store-cover`);
    const image = page.getByRole("img", { name: "Store cover", exact: true });
    await image.waitFor();
    await pause(900);
    await tap(page.getByRole("button", { name: "Place a point" }));
    await pause(500);
    await tap(image, { x: 0.33, y: 0.52 });
    const comments = page.getByRole("region", { name: "Comments", exact: true });
    const editor = comments.getByRole("textbox", { name: "New comment" });
    await editor.waitFor();
    await pause(400);
    typing.from = clock();
    await editor.pressSequentially(COMMENT, { delay: 24 });
    typing.until = clock();
    await pause(350);
    await tap(comments.getByRole("button", { name: "Comment", exact: true }));
    await editor.waitFor({ state: "hidden" });
    await pause(300);
    await glideTo(image, 150);
    await pause(1100);
  });

  // 3. The agent reads the comment, makes the next run and resolves the thread.
  const feedback = await command(
    "feedback --project kritzelkosmos",
    "feedback",
    "--project",
    PROJECT,
  );
  const thread = /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(feedback.output.join("\n"))?.[0];
  if (!thread) throw new Error(`no thread in the feedback:\n${feedback.output.join("\n")}`);
  await agent.kiste("comment", "--reply", thread, REPLY);
  const still = await signedIn({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5 });
  const readme = await still.newPage();
  await readme.goto(`/p/${PROJECT}/a/store-cover`);
  await readme.getByRole("tab", { name: /^Comments/ }).click();
  await readme.getByText(REPLY).waitFor();
  await readme.waitForLoadState("networkidle");
  await readme.mouse.move(0, 0);
  await readme.screenshot({ path: join(STILLS, "anchored-comments.png") });
  await agent.kiste(
    ...["set", "create", PROJECT, "Store cover, run 2", "--target", `${PROJECT}/store-cover`],
    ...["--derived-from", `${PROJECT}/store-cover-run-1#1`],
    ...["--description", "Ship in the clear, with the lightning upgrade."],
  );
  const answer = [
    feedback,
    await command(
      "set add kritzelkosmos/store-cover-run-2 run2/*.png",
      "set",
      "add",
      `${PROJECT}/store-cover-run-2`,
      ...files("run2", "def"),
    ),
    await command(
      "set favorite kritzelkosmos/store-cover-run-2 1",
      "set",
      "favorite",
      `${PROJECT}/store-cover-run-2`,
      "1",
    ),
    await command(
      `comment --resolve ${thread} --fixed-in 2`,
      "comment",
      "--resolve",
      thread,
      "--fixed-in",
      "2",
    ),
  ];

  await openSet(readme, "store-cover-run-2", 3);
  await readme.screenshot({ path: join(STILLS, "candidate-set.png") });

  // 4. The human confirms the new favorite.
  await openSet(page, "store-cover-run-2", 3);
  const confirm = await film(page, "confirm", 2, async (tap) => {
    await pause(1900);
    await tap(page.getByRole("button", { name: /^Looks good/ }));
    await pause(1700);
  });

  // "Looks good" is held back for a few seconds (undo); from then on version 2 is approved everywhere.
  while (!/^Status:\s+approved/m.test(await agent.kiste("show", `${PROJECT}/store-cover`)))
    await pause(300);

  // 5. Both versions side by side, then the library.
  const wide = await desktop.newPage();
  await wide.goto(`/p/${PROJECT}/a/store-cover/compare?a=1&b=2`);
  await wide.waitForLoadState("networkidle");
  await wide.getByRole("radio", { name: "Slider" }).click();
  const slider = wide.getByRole("slider");
  await slider.waitFor();
  await glideTo(wide.getByRole("radio", { name: "Slider" }), 14, 1);
  const compare = await film(wide, "compare", 4 / 3, async () => {
    const box = await slider.boundingBox();
    if (!box) throw new Error("no slider");
    const y = box.y + box.height / 2;
    const x = box.x + box.width / 2;
    await pause(300);
    await wide.mouse.move(x, y);
    await wide.mouse.down();
    // Once to the right (all of version 1), then to the left, where it stays on version 2.
    const path = (p: number) =>
      p < 0.35 ? Math.sin((p / 0.35) * (Math.PI / 2)) : Math.cos(((p - 0.35) / 0.65) * Math.PI);
    for (let i = 0; i <= 110; i++) {
      await wide.mouse.move(x + path(i / 110) * 235, y);
      await pause(18);
    }
    await wide.mouse.up();
    await pause(300);
  });
  const library = await desktop.newPage();
  await library.goto("/library");
  await library.waitForLoadState("networkidle");
  const shelf = await film(library, "library", 4 / 3, async () => {
    await pause(400);
    await library.mouse.move(800, 500);
    for (let i = 0; i < 26; i++) {
      await library.mouse.wheel(0, 14);
      await pause(30);
    }
    await pause(1700);
  });

  await browser.close();
  writeFileSync(
    join(TAKES, "takes.json"),
    JSON.stringify(
      { upload, answer, review: { ...review, typing }, confirm, compare, library: shelf },
      null,
      1,
    ),
  );
  for (const take of [review, confirm, compare, shelf])
    console.log(`${take.name}: ${take.duration.toFixed(1)} s, ${take.frames.length} frames`);
  console.log(`filmed in ${((Date.now() - startedAt) / 1000).toFixed(0)} s`);
}

await main();
