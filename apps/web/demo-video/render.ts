// Builds the video from `out/takes/`: renders `stage.html` frame by frame and encodes the frames with ffmpeg.
// `node render.ts --stills 1,5,12` only writes single frames to `out/stills/`, to check a change quickly.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

const DIR = import.meta.dirname;
const OUT = join(DIR, "out");
const FPS = 30;
/** Browser pages that render side by side; more than this only fights for the processor. */
const PAGES = 6;

const { values } = parseArgs({ options: { stills: { type: "string" } } });
const data = JSON.parse(readFileSync(join(OUT, "takes", "takes.json"), "utf8"));
const startedAt = Date.now();
const browser = await chromium.launch({ executablePath: process.env.KISTE_DEMO_BROWSER });

const openStage = async () => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on("pageerror", (err) => console.error(err.message));
  await page.goto(pathToFileURL(join(DIR, "stage.html")).href);
  const length = await page.evaluate(
    (takes) => (window as never as { setup: (d: unknown) => Promise<number> }).setup(takes),
    data,
  );
  const shoot = async (t: number, path: string) => {
    await page.evaluate(
      (at) => (window as never as { seek: (t: number) => Promise<void> }).seek(at),
      t,
    );
    await page.screenshot({ path, type: "jpeg", quality: 95 });
  };
  return { length, shoot };
};

if (values.stills) {
  mkdirSync(join(OUT, "stills"), { recursive: true });
  const { length, shoot } = await openStage();
  console.log(`length ${length.toFixed(1)} s`);
  for (const [i, t] of values.stills.split(",").map(Number).entries())
    await shoot(t, join(OUT, "stills", `${String(i).padStart(2, "0")}.jpg`));
} else {
  const frames = join(OUT, "frames");
  rmSync(frames, { recursive: true, force: true });
  mkdirSync(frames, { recursive: true });
  const stages = await Promise.all(Array.from({ length: PAGES }, openStage));
  const length = stages[0]?.length ?? 0;
  const total = Math.floor(length * FPS);
  let next = 0;
  await Promise.all(
    stages.map(async ({ shoot }) => {
      while (next < total) {
        const i = next++;
        await shoot(i / FPS, join(frames, `${String(i).padStart(5, "0")}.jpg`));
      }
    }),
  );
  const file = join(OUT, "kiste-demo.mp4");
  const ffmpeg = spawn(
    "ffmpeg",
    [
      ...["-y", "-v", "error", "-framerate", String(FPS), "-i", join(frames, "%05d.jpg")],
      ...["-c:v", "libx264", "-preset", "slow", "-crf", "19", "-pix_fmt", "yuv420p"],
      ...["-colorspace", "bt709", "-movflags", "+faststart", file],
    ],
    { stdio: "inherit" },
  );
  const code = await new Promise((done) => ffmpeg.once("close", done));
  if (code !== 0) throw new Error(`ffmpeg: exit code ${code}`);
  // GitHub shows no video from the repository in a README, but it plays an animated image.
  execFileSync("ffmpeg", [
    ...["-y", "-v", "error", "-i", file, "-vf", "fps=10,scale=800:-1:flags=lanczos"],
    ...["-c:v", "libwebp_anim", "-quality", "35", "-loop", "0", join(OUT, "demo.webp")],
  ]);
  console.log(
    `${file}: ${length.toFixed(1)} s, built in ${((Date.now() - startedAt) / 1000).toFixed(0)} s`,
  );
}
await browser.close();
