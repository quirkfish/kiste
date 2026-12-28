// The Kiste the demo video is filmed in: a fresh container of the published image, filled with a handful of assets from
// `art/`. Nothing else is in it, so no other project can end up in the video. Everything goes through the public API and
// the real CLI; the terminal scenes replay what the CLI really printed.
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const PORT = 3000;
export const URL_BASE = `http://localhost:${PORT}`;
const CONTAINER = "kiste-demo-video";
const IMAGE = process.env.KISTE_DEMO_IMAGE ?? "ghcr.io/quirkfish/kiste:0.3.0";
const ENGINE = process.env.KISTE_DEMO_ENGINE ?? "podman";
/** Only for this throwaway container, which listens on 127.0.0.1 alone. */
const ADMIN_TOKEN = "demo-video-local-admin-token-000001";
export const HUMAN = { name: "Alex", handle: "alex", password: "demo-video-local-1234" };

/** No request takes longer; a refused upload would otherwise hang instead of failing. */
const TIMEOUT_MS = 15_000;

const MIME: Record<string, string> = {
  png: "image/png",
  webp: "image/webp",
  ogg: "audio/ogg",
  mp4: "video/mp4",
};

async function api<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${URL_BASE}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/** Removes the container of an earlier run, with its data. */
export async function stopInstance() {
  await run(ENGINE, ["rm", "-f", "-v", CONTAINER]).catch(() => {});
}

async function startInstance() {
  await stopInstance();
  await run(ENGINE, [
    "run",
    "-d",
    "--name",
    CONTAINER,
    "-p",
    `127.0.0.1:${PORT}:3000`,
    "-e",
    `KISTE_PUBLIC_URL=${URL_BASE}`,
    "-e",
    `KISTE_ADMIN_TOKEN=${ADMIN_TOKEN}`,
    IMAGE,
  ]);
  for (let i = 0; i < 40; i++) {
    const ok = await fetch(`${URL_BASE}/api/v1/health`).then(
      (res) => res.ok,
      () => false,
    );
    if (ok) return;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`Kiste did not start; see \`${ENGINE} logs ${CONTAINER}\``);
}

export type Agent = {
  token: string;
  /** Runs the real CLI as the agent, in `art/`, and returns what it printed. */
  kiste: (...args: string[]) => Promise<string>;
};

/** Starts the instance and fills it up to the point where the video begins. */
export async function prepare(dir: string): Promise<Agent> {
  await startInstance();
  const art = join(dir, "art");
  await api(ADMIN_TOKEN, "POST", "/setup", HUMAN);
  const project = await api<{ slug: string }>(ADMIN_TOKEN, "POST", "/projects", {
    name: "Kritzelkosmos",
    description: "A roguelite space shooter drawn as school-notebook doodles",
  });
  const agent = await api<{ id: string }>(ADMIN_TOKEN, "POST", "/agents", {
    name: "Claude",
    handle: "claude",
  });
  const { token } = await api<{ token: string }>(
    ADMIN_TOKEN,
    "POST",
    `/agents/${agent.id}/tokens`,
    {
      name: "demo video",
      scopes: ["read", "write", "comment"],
    },
  );

  const cli = join(dir, "out", "kiste.mjs");
  writeFileSync(cli, await (await fetch(`${URL_BASE}/cli/kiste.mjs`)).text());
  const kiste = async (...args: string[]) => {
    const { stdout, stderr } = await run(process.execPath, [cli, ...args], {
      cwd: art,
      // Both overridden: the environment may hold the server and token of a real Kiste.
      env: { ...process.env, KISTE_SERVER: URL_BASE, KISTE_TOKEN: token, NO_COLOR: "1" },
    });
    // Progress goes to stderr and comes first on a real terminal.
    return `${stderr}${stdout}`.trimEnd();
  };

  const upload = async (file: string) => {
    const mime = MIME[file.split(".").pop() ?? ""];
    const res = await fetch(`${URL_BASE}/api/v1/blobs`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": mime ?? "" },
      body: new Uint8Array(readFileSync(join(art, file))),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`${file}: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { sha256: string }).sha256;
  };
  const asset = async (
    name: string,
    file: string,
    description: string,
    tags: string[],
    thumb?: string,
  ) => {
    const created = await api<{ id: string }>(token, "POST", "/assets", {
      project: project.slug,
      name,
      description,
      tags,
      version: {
        files: [{ path: basename(file), sha256: await upload(file), role: "main" }],
        ...(thumb
          ? {
              renditions: [
                { kind: "thumb-256", sha256: await upload(thumb) },
                { kind: "thumb-1024", sha256: await upload(thumb) },
              ],
            }
          : {}),
      },
    });
    await api(ADMIN_TOKEN, "POST", `/assets/${created.id}/versions/1/status`, {
      status: "approved",
    });
  };
  await asset(
    "Launch trailer",
    "trailer.mp4",
    "33 s, out now on itch.io",
    ["marketing", "video"],
    "trailer-thumb.png",
  );
  await asset("Raptor twins, boss music", "boss_music.ogg", "Loop for the volcano boss", [
    "music",
    "boss",
  ]);
  await asset("Page banner", "banner.png", "Header of the store page", ["store"]);
  await asset("Screenshot: Deep sea", "shot_sea.webp", "Page 8 of 9", ["screenshot"]);
  await asset("Screenshot: The jelly queen", "shot_boss.webp", "Boss of the deep sea", [
    "screenshot",
    "boss",
  ]);
  await asset("Screenshot: T-Rex", "shot_trex.webp", "Boss of the volcano", ["screenshot", "boss"]);
  return { token, kiste };
}

/** A stable address of the current state for debugging by hand. */
export const signInHint = () => `${URL_BASE} as ${HUMAN.handle} / ${HUMAN.password}`;
