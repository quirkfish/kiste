import { expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

test("marks with a purpose; --clear removes it; without a purpose a usage error", async () => {
  const { fetch, requests } = recordingFetch({
    [`GET ${API}/assets/by-ref`]: () => json(ASSET),
    [`PUT ${API}/assets/a1/needed`]: () => json(ASSET),
    [`DELETE ${API}/assets/a1/needed`]: () => json(ASSET),
  });
  const marked = await kiste(["needed", "space/anchor", "itch"], { env, fetch });
  expect(marked.stdout).toBe("Marked space/anchor as needed for itch.\n");
  expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({ purpose: "itch" });
  const cleared = await kiste(["needed", "space/anchor", "--clear"], { env, fetch });
  expect(cleared.code).toBe(0);
  expect(requests.at(-1)?.method).toBe("DELETE");
  expect((await kiste(["needed", "space/anchor"], { env, fetch })).code).toBe(2);
});
