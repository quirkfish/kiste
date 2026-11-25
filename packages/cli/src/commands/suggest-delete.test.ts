import { expect, test } from "vitest";
import { ASSET, json, kiste, recordingFetch, SERVER, TOKEN } from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

test("schlägt vor, mit Grund; --withdraw nimmt zurück; ohne Grund ein Aufruffehler", async () => {
  const { fetch, requests } = recordingFetch({
    [`GET ${API}/assets/by-ref`]: () => json(ASSET),
    [`PUT ${API}/assets/a1/deletion-suggestion`]: () => json(ASSET),
    [`DELETE ${API}/assets/a1/deletion-suggestion`]: () => json(ASSET),
  });
  const suggested = await kiste(["suggest-delete", "space/anker", "--reason", "doppelt"], {
    env,
    fetch,
  });
  expect(suggested.stdout).toBe("Suggested deleting space/anker (doppelt). A human decides.\n");
  expect(JSON.parse(requests[1]?.body.toString() ?? "")).toEqual({ reason: "doppelt" });
  const withdrawn = await kiste(["suggest-delete", "space/anker", "--withdraw"], { env, fetch });
  expect(withdrawn.code).toBe(0);
  expect(requests.at(-1)?.method).toBe("DELETE");
  expect((await kiste(["suggest-delete", "space/anker"], { env, fetch })).code).toBe(2);
});
