// Security review of #66/#71, finding 1: a human's token without the scope `verdict` must not undo or change what a
// human judged. Status changes on an approved or rejected version, edits of a judged version (#23 rule) and making a
// rejected version current again (D-4) need a session, the admin token or a token with `verdict`.
import { describe, expect, test } from "vitest";
import { testApp } from "../testing.ts";

async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "P" });
  const anna = t.user("anna", { projects: { p: "editor" } });
  const plain = t.token(anna.id, { scopes: ["read", "write", "comment"] });
  const judge = t.token(anna.id, { scopes: ["read", "write", "comment", "verdict"] });
  const sha = await t.upload("RIFF", "audio/wav", anna);
  const version = { files: [{ path: "tone.wav", sha256: sha, role: "main" }] };
  const { body: asset } = await t.api("POST", "/assets", { project: "p", name: "Tone", version });
  await t.api("POST", `/assets/${asset.id}/versions`, version);
  const path = (n: number) => `/assets/${asset.id}/versions/${n}`;
  const statusOf = async (n: number) => (await t.api("GET", path(n))).body.status;
  return { ...t, anna, plain, judge, asset, path, statusOf };
}

const refusedForScope = (res: {
  status: number;
  body: { error?: { code?: string; details?: unknown } };
}) =>
  expect([res.status, res.body.error?.code, res.body.error?.details]).toEqual([
    403,
    "insufficient_scope",
    { scope: "verdict" },
  ]);

describe("a human's token without `verdict` does not touch a judged version", () => {
  test("no status change on an approved or rejected version; with `verdict` or a session it works", async () => {
    const { api, plain, judge, anna, path, statusOf } = await setup();
    await api("POST", `${path(2)}/status`, { status: "approved" });
    const undo = await plain.request("POST", `${path(2)}/status`, { status: "draft" });
    refusedForScope(undo);
    expect(undo.res.headers.get("www-authenticate")).toContain('scope="verdict"');
    expect(await statusOf(2)).toBe("approved");

    await api("POST", `${path(2)}/status`, { status: "rejected" });
    refusedForScope(await plain.request("POST", `${path(2)}/status`, { status: "review" }));
    expect(await statusOf(2)).toBe("rejected");

    expect((await judge.request("POST", `${path(2)}/status`, { status: "review" })).status).toBe(
      200,
    );
    await api("POST", `${path(2)}/status`, { status: "approved" });
    expect((await anna.request("POST", `${path(2)}/status`, { status: "draft" })).status).toBe(200);
    // An unjudged version stays open to the token: draft and review are not verdicts.
    expect((await plain.request("POST", `${path(2)}/status`, { status: "review" })).status).toBe(
      200,
    );
  });

  test("no note, metadata or rendition changes on a judged version (#23 rule)", async () => {
    const { api, plain, judge, path } = await setup();
    for (const status of ["approved", "rejected"]) {
      await api("POST", `${path(2)}/status`, { status });
      refusedForScope(await plain.request("PATCH", path(2), { note: "changed" }));
      refusedForScope(await plain.request("PATCH", path(2), { metadata: { bpm: 1 } }));
      refusedForScope(await plain.request("POST", `${path(2)}/renditions/regenerate`));
    }
    expect((await judge.request("PATCH", path(2), { note: "by judge" })).status).toBe(200);
    // Before a verdict the token may.
    expect((await plain.request("PATCH", path(1), { note: "draft note" })).status).toBe(200);
  });

  test("no rejected version made current again (D-4 rule)", async () => {
    const { api, plain, judge, asset, path } = await setup();
    await api("POST", `${path(1)}/status`, { status: "rejected" });
    refusedForScope(await plain.request("POST", `${path(1)}/make-current`));
    expect((await api("GET", `/assets/${asset.id}`)).body.currentVersion).toBe(2);
    expect((await judge.request("POST", `${path(1)}/make-current`)).status).toBe(200);
    expect((await api("GET", `/assets/${asset.id}`)).body.currentVersion).toBe(1);
  });
});
