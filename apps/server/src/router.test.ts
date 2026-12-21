// The router and the path handling that Kiste's access checks rely on (S-27).
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const { app } = testApp();
let server: ReturnType<typeof serve>;
let port: number;

beforeAll(async () => {
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

/** A GET with the path exactly as given: `fetch` would turn `\` into `/` before sending. */
function rawGet(path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, headers: { Authorization: `Bearer ${TEST_TOKEN}` } },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("the top-level app matches with the TrieRouter, chosen on purpose", () => {
  expect(app.router.name).toBe("TrieRouter");
});

test("backslashes and encoded dot segments do not reach another route behind a proxy rule", async () => {
  expect(await rawGet("/api/v1/assets")).toBe(200);
  for (const path of [
    "/api/v1/shared/x/files/..\\..\\..\\assets",
    "/api/v1/shared/x/files/%5c..%5c..%5c..%5cassets",
    "/api/v1/shared/x/files/%2e%2e/%2e%2e/%2e%2e/assets",
  ]) {
    expect([400, 404], path).toContain(await rawGet(path));
  }
});
