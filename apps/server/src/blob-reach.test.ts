// #34 (D-1, ADR 0008 amendment): a blob can be read or attached by its SHA-256 only if a version in a project the
// actor can see references it, or the actor's user uploaded it. Any other blob answers like an unknown one.
import { describe, expect, test } from "vitest";
import { TEST_PUBLIC_URL, testApp } from "./testing.ts";

const b64 = (s: string) => Buffer.from(s).toString("base64");

/** Projects A and B; `secret` lies only in B. Ed is editor in A, Vera viewer in A, Bea editor in B. */
async function setup() {
  const t = testApp();
  const a = (await t.api("POST", "/projects", { name: "A" })).body;
  const b = (await t.api("POST", "/projects", { name: "B" })).body;
  const secret = await t.upload("secret", "text/plain");
  const vault = (
    await t.api("POST", "/assets", {
      project: b.id,
      name: "Vault",
      version: { files: [{ path: "s.txt", sha256: secret, role: "main" }] },
    })
  ).body;
  const ed = t.user("ed", { projects: { [a.id]: "editor" } });
  const vera = t.user("vera", { projects: { [a.id]: "viewer" } });
  const bea = t.user("bea", { projects: { [b.id]: "editor" } });
  const own = (await t.api("POST", "/assets", { project: a.id, name: "Anchor" })).body;
  const files = (sha256: string) => [{ path: "s.txt", sha256, role: "main" }];
  return { ...t, a, b, secret, vault, ed, vera, bea, own, files };
}

const unknown = (res: { status: number; body: { error: { message: string } } }, sha: string) => {
  expect(res.status).toBe(422);
  expect(res.body.error.message).toContain(sha);
};

describe("#34: blobs by SHA-256 only with access", () => {
  test("GET /blobs: 404 for a blob only another project references, 200 in that project", async () => {
    const s = await setup();
    const fromEd = await s.app.request(`/api/v1/blobs/${s.secret}`, {
      headers: { Cookie: s.ed.cookie },
    });
    expect(fromEd.status).toBe(404);
    expect(((await fromEd.json()) as { error: { code: string } }).error.code).toBe("not_found");
    const fromBea = await s.app.request(`/api/v1/blobs/${s.secret}`, {
      headers: { Cookie: s.bea.cookie },
    });
    expect([fromBea.status, await fromBea.text()]).toEqual([200, "secret"]);
    // A restricted token of an unrestricted agent sees only its projects.
    const bot = s.agent("comfy-bot");
    const onlyA = s.token(bot.id, { projects: [s.a.id] });
    expect((await onlyA.raw(`/blobs/${s.secret}`)).status).toBe(404);
    expect((await s.token(bot.id).raw(`/blobs/${s.secret}`)).status).toBe(200);
  });

  test("attaching a foreign blob is refused like an unknown one on every route that takes a hash", async () => {
    const s = await setup();
    const { ed, secret, own, files, a } = s;
    unknown(
      await ed.request("POST", "/assets", {
        project: a.id,
        name: "Copy",
        version: { files: files(secret) },
      }),
      secret,
    );
    unknown(
      await ed.request("POST", `/assets/${own.id}/versions`, { files: files(secret) }),
      secret,
    );
    const mine = await s.upload("mine", "text/plain", ed);
    unknown(
      await ed.request("POST", `/assets/${own.id}/versions`, {
        files: files(mine),
        renditions: [{ kind: "preview-glb", sha256: secret }],
      }),
      secret,
    );
    const set = (await ed.request("POST", `/projects/${a.slug}/candidate-sets`, { name: "Run" }))
      .body;
    unknown(
      await ed.request("POST", `/candidate-sets/${set.id}/candidates`, {
        candidates: [{ files: files(secret) }],
      }),
      secret,
    );
    unknown(
      await ed.request("POST", "/upload-intents", {
        target: { kind: "version", assetId: own.id },
        path: "a.png",
        renditions: [{ kind: "preview-glb", sha256: secret }],
      }),
      secret,
    );
    // Supplied rendition on an existing version.
    expect(
      (await ed.request("POST", `/assets/${own.id}/versions`, { files: files(mine) })).status,
    ).toBe(201);
    unknown(
      await ed.request("POST", `/assets/${own.id}/versions/1/renditions`, {
        kind: "preview-glb",
        sha256: secret,
      }),
      secret,
    );
    // The same bytes uploaded by ed himself are his to use; storage keeps one blob.
    expect(await s.upload("secret", "text/plain", ed)).toBe(secret);
    expect(
      (await ed.request("POST", `/assets/${own.id}/versions`, { files: files(secret) })).status,
    ).toBe(201);
    const count = s.db.$client
      .prepare("SELECT count(*) AS n FROM blobs WHERE sha256 = ?")
      .get(secret) as { n: number };
    expect(count.n).toBe(1);
  });

  test("PUT /blobs with If-None-Match: a foreign blob counts as missing, the body is read and the uploader recorded", async () => {
    const s = await setup();
    const put = (sha: string) =>
      s.app.request("/api/v1/blobs", {
        method: "PUT",
        headers: {
          Cookie: s.ed.cookie,
          Origin: TEST_PUBLIC_URL,
          "Content-Type": "text/plain",
          "If-None-Match": `"${sha}"`,
        },
        body: "secret",
      });
    // No existence oracle: 201 like a new file, not 200 "already existed".
    expect((await put(s.secret)).status).toBe(201);
    expect((await put(s.secret)).status).toBe(200);
    const read = await s.app.request(`/api/v1/blobs/${s.secret}`, {
      headers: { Cookie: s.ed.cookie },
    });
    expect(read.status).toBe(200);
  });

  test("tus and presigned uploads record the uploader; others see the blob only once a version in their project names it", async () => {
    const s = await setup();
    const ed = { Cookie: s.ed.cookie, Origin: TEST_PUBLIC_URL };
    const created = await s.app.request("/api/v1/uploads", {
      method: "POST",
      headers: {
        ...ed,
        "Tus-Resumable": "1.0.0",
        "Upload-Length": "3",
        "Upload-Metadata": `filetype ${b64("text/plain")}`,
      },
    });
    expect(created.status).toBe(201);
    const done = await s.app.request(created.headers.get("location") ?? "", {
      method: "PATCH",
      headers: {
        ...ed,
        "Tus-Resumable": "1.0.0",
        "Upload-Offset": "0",
        "Content-Type": "application/offset+octet-stream",
      },
      body: "tus",
    });
    const viaTus = done.headers.get("kiste-blob-sha256") ?? "";
    expect(viaTus).toMatch(/^[0-9a-f]{64}$/);

    const intent = await s.ed.request("POST", "/upload-intents", {
      target: { kind: "blob" },
      path: "preview.glb",
    });
    expect(intent.status).toBe(201);
    const redeemed = await s.app.request(intent.body.url.replace(TEST_PUBLIC_URL, ""), {
      method: "PUT",
      body: "presigned",
    });
    expect(redeemed.status).toBe(201);
    const viaIntent = ((await redeemed.json()) as { sha256: string }).sha256;

    const reads = async (who: { cookie: string }, sha: string) =>
      (await s.app.request(`/api/v1/blobs/${sha}`, { headers: { Cookie: who.cookie } })).status;
    for (const sha of [viaTus, viaIntent]) {
      expect([await reads(s.ed, sha), await reads(s.vera, sha)]).toEqual([200, 404]);
    }
    expect(
      (
        await s.ed.request("POST", `/assets/${s.own.id}/versions`, {
          files: s.files(viaTus),
          renditions: [{ kind: "preview-glb", sha256: viaIntent }],
        })
      ).status,
    ).toBe(201);
    for (const sha of [viaTus, viaIntent]) expect(await reads(s.vera, sha)).toBe(200);
  });

  test("an upload answers with the caller's own MIME type for a blob it could not read before (review of #66/#71)", async () => {
    const s = await setup();
    const put = (mime: string) =>
      s.app.request("/api/v1/blobs", {
        method: "PUT",
        headers: { Cookie: s.ed.cookie, Origin: TEST_PUBLIC_URL, "Content-Type": mime },
        body: "secret",
      });
    // `secret` exists as text/plain; the answer must look like that of a new file.
    const first = await put("Image/PNG; x=y");
    expect([first.status, ((await first.json()) as { mime: string }).mime]).toEqual([
      201,
      "image/png",
    ]);

    // The same for a presigned upload with target `blob`, by someone who never had the file.
    const fred = s.user("fred", { projects: { [s.a.id]: "editor" } });
    const freds = await fred.request("POST", "/upload-intents", {
      target: { kind: "blob" },
      path: "s.bin",
      mime: "audio/wav",
    });
    const redeemed = await s.app.request(freds.body.url.replace(TEST_PUBLIC_URL, ""), {
      method: "PUT",
      body: "secret",
    });
    expect(redeemed.status).toBe(201);
    expect(((await redeemed.json()) as { mime: string }).mime).toBe("audio/wav");
  });

  test("a token restricted to projects reads only what it uploaded itself, not its human's other uploads (review of #66/#71)", async () => {
    const s = await setup();
    const anna = s.user("anna", { projects: { [s.a.id]: "editor", [s.b.id]: "editor" } });
    const viaSession = await s.upload("anna's session upload", "text/plain", anna);
    const onlyA = s.token(anna.id, { projects: [s.a.id] });
    const otherOnlyA = s.token(anna.id, { projects: [s.a.id] });
    const unrestricted = s.token(anna.id);
    expect((await onlyA.raw(`/blobs/${viaSession}`)).status).toBe(404);
    unknown(
      await onlyA.request("POST", `/assets/${s.own.id}/versions`, { files: s.files(viaSession) }),
      viaSession,
    );
    expect((await unrestricted.raw(`/blobs/${viaSession}`)).status).toBe(200);

    const viaToken = await s.upload("uploaded with the A token", "text/plain", onlyA);
    expect((await onlyA.raw(`/blobs/${viaToken}`)).status).toBe(200);
    expect((await otherOnlyA.raw(`/blobs/${viaToken}`)).status).toBe(404);
    // The human and their unrestricted token still count every upload of theirs.
    expect((await unrestricted.raw(`/blobs/${viaToken}`)).status).toBe(200);
    expect(
      (await onlyA.request("POST", `/assets/${s.own.id}/versions`, { files: s.files(viaToken) }))
        .status,
    ).toBe(201);
  });
});
