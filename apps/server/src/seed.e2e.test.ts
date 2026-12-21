// The demo seed as a user runs it: `node src/seed.ts` as its own process against a real server.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const script = fileURLToPath(new URL("./seed.ts", import.meta.url));

let server: ReturnType<typeof serve>;
let baseUrl: string;
let t: ReturnType<typeof testApp>;

beforeAll(async () => {
  t = testApp();
  server = serve({ fetch: t.app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  t?.db.$client.close();
  if (t) rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

/** Runs the seed with only the environment it needs, so no KISTE_* of the developer leaks in. */
function seed(env: Record<string, string>) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [script, "--url", baseUrl], {
      env: { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "", ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout, stderr }));
  });
}

test("without the admin token it explains itself and changes nothing", async () => {
  const run = await seed({});
  expect(run.code).toBe(2);
  expect(run.stderr).toContain("KISTE_ADMIN_TOKEN is not set");
  expect((await t.api("GET", "/projects")).body.items).toEqual([]);
});

test("fills an empty instance once and refuses the second time", async () => {
  const first = await seed({ KISTE_ADMIN_TOKEN: TEST_TOKEN });
  expect(first.stderr).toBe("");
  expect(first.code).toBe(0);
  expect(first.stdout).toContain(`${baseUrl}/p/moonbase`);

  const assets = (await t.api("GET", "/assets?project=moonbase&limit=100")).body.items as {
    name: string;
  }[];
  expect(assets.map((a) => a.name).sort()).toEqual([
    "Airlock hiss",
    "Crate",
    "Crystal",
    "Moon surface",
    "Moonbase lore",
    "Ringed planet",
  ]);
  const crate = (await t.api("GET", "/assets/by-ref?ref=moonbase/crate")).body;
  const versions = (await t.api("GET", `/assets/${crate.id}/versions`)).body.items as {
    status: string;
  }[];
  expect(versions.map((v) => v.status).sort()).toEqual(["approved", "rejected"]);

  const second = await seed({ KISTE_ADMIN_TOKEN: TEST_TOKEN });
  expect(second.code).toBe(1);
  expect(second.stderr).toContain("already has projects");
  expect((await t.api("GET", "/projects")).body.items).toHaveLength(1);
}, 60_000);
