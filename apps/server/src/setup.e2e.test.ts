// The setup command as an agent runs it inside the container: `node src/setup.ts` as its own process on the database of
// a running server.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { setupCode } from "@kiste/core/db";
import { afterAll, beforeAll, expect, test } from "vitest";
import { testApp } from "./testing.ts";

const script = fileURLToPath(new URL("./setup.ts", import.meta.url));
const NAS = "http://192.168.1.5:3000";
const ADMIN = { handle: "robin", name: "Robin", password: "secret-enough" };

let server: ReturnType<typeof serve>;
let port: number;
let t: ReturnType<typeof testApp>;

beforeAll(async () => {
  t = testApp({ publicUrl: null });
  server = serve({ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  t?.db.$client.close();
  if (t) rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

/** Runs the command with only the environment it needs, so no KISTE_* of the developer leaks in. */
function setup(...args: string[]) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        SYSTEMROOT: process.env.SYSTEMROOT ?? "",
        KISTE_PORT: String(port),
        KISTE_DATA_DIR: t.dataDir,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

// Several process starts; next to the other test files each can take a second or two.
test("from an empty Kiste to a connected agent and a signed-in human", {
  timeout: 30_000,
}, async () => {
  const code = setupCode(t.db) ?? "";
  const plain = await setup();
  expect(plain).toMatchObject({ code: 0, stderr: "" });
  expect(plain.stdout).toContain(`Setup code  ${code}`);
  const link = await setup("--url", `${NAS}/`);
  expect(link.stdout).toContain(`${NAS}/setup#${code}\n`);

  // The agent first: only the token on stdout, so `$(…)` takes it in as it is.
  // As it arrives when the quotes around the name got lost on the way through ssh.
  const agent = await setup("token", "Claude", "Code");
  expect(agent).toMatchObject({ code: 0, stderr: "" });
  expect(agent.stdout).toMatch(/^kiste_[\w-]{43}\n$/);
  const as = (token: string, path: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  const me = (await (await as(agent.stdout.trim(), "/auth/me")).json()) as {
    user: { handle: string };
  };
  expect(me.user.handle).toBe("claude-code");

  // The code signs in to the setup and nothing else.
  expect((await as(code, "/auth/me")).status).toBe(401);
  expect((await as(code, "/agents", { handle: "x", name: "X" })).status).toBe(401);
  expect((await as("AAAA-AAAA-AAAA", "/setup", ADMIN)).status).toBe(401);
  expect((await as(code.toLowerCase(), "/setup", ADMIN)).status).toBe(201);
  expect((await as(code, "/setup", { ...ADMIN, handle: "second" })).status).toBe(401);

  const done = await setup("--url", NAS);
  expect(done.stdout).toBe(`Kiste is already set up. Sign in at ${NAS}\n`);
});

test.each([
  [["tokn", "Claude"], "Usage:"],
  [["token"], "Usage:"],
  [["--url", "192.168.1.5"], "Invalid URL"],
  [["token", "Admin"], "No username"],
])("%j explains the mistake", { timeout: 30_000 }, async (args, message) => {
  const run = await setup(...args);
  expect(run).toMatchObject({ code: 1, stdout: "" });
  expect(run.stderr).toContain(message);
});
