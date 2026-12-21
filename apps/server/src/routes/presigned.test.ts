// Presigned upload and download URLs (F-61, ADR 0009).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";
import { getSetting, openDb, removeMember, setSetting } from "@kiste/core/db";
import { pino } from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createApp } from "../app.ts";
import { createPresigner, PRESIGN_KEY_FILE, presignSecret } from "../presign.ts";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const png = readFileSync(
  new URL("../../../../packages/core/test/fixtures/comfyui.png", import.meta.url),
);
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const MINUTE = 60 * 1000;
const adminHash = createHash("sha256").update(TEST_TOKEN).digest();

/** Path and query of an absolute URL, for `app.request`. */
const local = (url: string) => {
  const { pathname, search } = new URL(url);
  return pathname + search;
};
const sigOf = (url: string) => new URL(url).searchParams.get("sig") ?? "";
/** The same URL with a different signature. */
const withSig = (url: string, sig: string) => {
  const u = new URL(url);
  u.searchParams.set("sig", sig);
  return u.href;
};

/** Apps of this file; their data directories (with files up to 3 MB) do not stay behind. */
const apps: ReturnType<typeof testApp>[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const t of apps.splice(0)) {
    t.db.$client.close();
    rmSync(dirname(t.dataDir), { recursive: true, force: true });
  }
});

async function setup(options: Parameters<typeof testApp>[0] = {}) {
  const t = testApp(options);
  apps.push(t);
  const project = (await t.api("POST", "/projects", { name: "Moonbase" })).body;
  const asset = (await t.api("POST", "/assets", { project: project.id, name: "Anchor" })).body;
  /** PUT like `curl -T`: without sign-in, without Content-Type. */
  const put = async (
    url: string,
    body: RequestInit["body"],
    headers: Record<string, string> = {},
  ) => t.app.request(local(url), { method: "PUT", body, headers });
  const get = async (url: string, headers: Record<string, string> = {}, method = "GET") =>
    t.app.request(local(url), { method, headers });
  const intent = async (body: Record<string, unknown>, client = t.api) => {
    const res = await client("POST", "/upload-intents", body);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; url: string; method: string; expiresAt: string };
  };
  const versionIntent = (extra: Record<string, unknown> = {}, client = t.api) =>
    intent({ target: { kind: "version", assetId: asset.id }, path: "image.png", ...extra }, client);
  /** PUT with a body stream (e.g. `gated`). */
  const send = async (
    url: string,
    body: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
  ) => t.app.request(local(url), { method: "PUT", body, headers, duplex: "half" } as RequestInit);
  const root = join(t.dataDir, "blobs");
  // The BlobStore creates the directory only on the first I/O pass; without an upload it may still be missing.
  /** SHA-256 of all files in the BlobStore, without the unfinished ones in `.tmp`. */
  const stored = () =>
    existsSync(root)
      ? readdirSync(root, { recursive: true, withFileTypes: true })
          .filter((e) => e.isFile() && !e.parentPath.startsWith(join(root, ".tmp")))
          .map((e) => e.name)
          .sort()
      : [];
  /** Unfinished files in `.tmp`. */
  const staging = () => (existsSync(join(root, ".tmp")) ? readdirSync(join(root, ".tmp")) : []);
  return { ...t, project, asset, put, get, intent, versionIntent, send, stored, staging };
}

/**
 * A body that only delivers once `release()` comes. `pulled` resolves as soon as the server starts reading, i.e. has
 * passed all checks before the upload; `started` says whether it ever did. `highWaterMark: 0`: `pull` only comes when
 * the server reads, not already on creation.
 */
function gated(data: Uint8Array | string) {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let release = () => {};
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  let onPull = () => {};
  const pulled = new Promise<void>((resolve) => {
    onPull = resolve;
  });
  const state = { started: false };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (state.started) return controller.close();
        state.started = true;
        onPull();
        await open;
        controller.enqueue(bytes);
      },
    },
    { highWaterMark: 0 },
  );
  return { body, release, pulled, state };
}

/** JSON of a response; tests read arbitrary fields. */
// biome-ignore lint/suspicious/noExplicitAny: tests read arbitrary JSON responses.
const json = async (res: Response): Promise<any> => res.json();

const errorCode = async (res: Response) =>
  [res.status, ((await res.json()) as { error: { code: string } }).error.code] as const;

describe("upload intents", () => {
  test("`curl -T`: PUT without sign-in creates the version including jobs; second use → 403", async () => {
    const { put, versionIntent, asset, api, drain } = await setup();
    const before = Date.now();
    const created = await versionIntent({
      mime: "image/png",
      note: "first draft",
      provenance: { tool: "comfyui", seed: 42 },
    });
    expect(created.method).toBe("PUT");
    expect(created.url).toBe(
      `${TEST_PUBLIC_URL}/api/v1/upload-intents/${created.id}?sig=${sigOf(created.url)}`,
    );
    expect(sigOf(created.url)).toMatch(/^[\w-]{43}$/);
    const expiresAt = Date.parse(created.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 60 * MINUTE);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);

    const res = await put(created.url, png);
    expect(res.status).toBe(201);
    const version = await json(res);
    expect(version).toMatchObject({
      assetId: asset.id,
      number: 1,
      note: "first draft",
      provenance: { tool: "comfyui", seed: 42 },
      creator: null,
      files: [{ path: "image.png", sha256: sha256(png), role: "main", mime: "image/png" }],
    });
    expect((await api("GET", `/assets/${asset.id}`)).body).toMatchObject({
      type: "image",
      currentVersion: 1,
    });
    // As with the REST routes, metadata and thumbnails come via job.
    await drain();
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.status).toBe("done");

    expect(await errorCode(await put(created.url, png))).toEqual([403, "url_used"]);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("response lost: a second PUT reports `url_used` with the created version or candidate", async () => {
    const { put, versionIntent, intent, asset, project, api, agent, token } = await setup();
    const created = await versionIntent({ mime: "image/png" });
    const version = await json(await put(created.url, png));
    const again = await put(created.url, png);
    expect(again.status).toBe(403);
    expect((await json(again)).error).toEqual({
      code: "url_used",
      message: "The URL has already been used",
      details: {
        kind: "version",
        versionId: version.id,
        assetId: asset.id,
        ref: `${project.slug}/${asset.slug}`,
        number: 1,
      },
    });
    // The second PUT creates nothing.
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);

    const set = (await api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Run" }))
      .body;
    const asCandidate = await intent({
      target: { kind: "candidate", setId: set.id },
      path: "1.png",
    });
    const candidate = await json(await put(asCandidate.url, png));
    expect((await json(await put(asCandidate.url, png))).error.details).toEqual({
      kind: "candidate",
      versionId: candidate.id,
      assetId: set.id,
      ref: `${project.slug}/${set.slug}`,
      number: 1,
    });

    // If the issuer may no longer (token revoked), it stays `url_used` without details.
    const bot = agent("comfy-bot");
    const client = token(bot.id);
    const botIntent = await versionIntent({}, client.request);
    expect((await put(botIntent.url, png)).status).toBe(201);
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect(await json(await put(botIntent.url, png))).toEqual({
      error: { code: "url_used", message: "The URL has already been used" },
    });
  });

  test("target new asset or candidate; renditions as already uploaded blobs", async () => {
    const { put, intent, project, api, upload } = await setup();
    const thumb = await upload("preview", "image/webp");
    const asNew = await intent({
      target: { kind: "asset", project: project.slug, name: "Hull", description: "Concept" },
      path: "hull.png",
      mime: "image/png",
      renditions: [{ kind: "thumb-256", sha256: thumb }],
      metadata: { style: "lowpoly" },
    });
    const version = await json(await put(asNew.url, png));
    const asset = (await api("GET", "/assets/by-ref?ref=moonbase/hull")).body;
    expect(asset).toMatchObject({ id: version.assetId, name: "Hull", description: "Concept" });
    expect(version.metadata).toEqual({ style: "lowpoly" });
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body.items;
    expect(renditions).toMatchObject([{ kind: "thumb-256", sha256: thumb, source: "uploaded" }]);

    const set = (await api("POST", `/projects/${project.slug}/candidate-sets`, { name: "Run" }))
      .body;
    const asCandidate = await intent({
      target: { kind: "candidate", setId: set.id },
      path: "1.png",
      provenance: { seed: 7 },
    });
    // Without `mime` the Content-Type of the upload counts.
    const res = await put(asCandidate.url, png, { "Content-Type": "image/png" });
    expect(res.status).toBe(201);
    const candidate = await json(res);
    expect(candidate).toMatchObject({
      assetId: set.id,
      number: 1,
      promoted: null,
      provenance: { seed: 7 },
      files: [{ path: "1.png", mime: "image/png" }],
    });
    expect((await api("GET", `/candidate-sets/${set.id}`)).body.counts.total).toBe(1);
  });

  test("the MIME type from `mime` or the Content-Type is stored normalized", async () => {
    const { put, versionIntent } = await setup();
    const named = await json(
      await put((await versionIntent({ mime: "Image/PNG; charset=binary" })).url, png),
    );
    expect(named.files[0].mime).toBe("image/png");
    const header = await json(
      await put((await versionIntent({ path: "b.png" })).url, png, {
        "Content-Type": "IMAGE/PNG;charset=binary",
      }),
    );
    expect(header.files[0].mime).toBe("image/png");
  });

  test("without mime and Content-Type the file becomes application/octet-stream", async () => {
    const { put, versionIntent } = await setup();
    // Bytes instead of text: `Request` itself would give a string `text/plain`.
    const bytes = new TextEncoder().encode("raw bytes");
    const res = await put((await versionIntent({ path: "data.bin" })).url, bytes);
    expect((await json(res)).files[0].mime).toBe("application/octet-stream");
  });

  test("bytes already known with another type: the version takes the type this upload declared (#31)", async () => {
    const { put, versionIntent, upload, api, asset, drain } = await setup();
    // Someone uploaded the same bytes first, without a usable type.
    const sha = await upload(png, "application/octet-stream");
    const created = await json(await put((await versionIntent({ mime: "image/png" })).url, png));
    expect(created.files[0]).toMatchObject({ sha256: sha, mime: "image/png" });
    await drain();
    expect((await api("GET", `/assets/${asset.id}`)).body.type).toBe("image");
    // The thumbnails come from the reference's type, too.
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.items.map((r: { kind: string }) => r.kind)).toContain("thumb-256");
  });

  test("target unknown or in another project → 404 as with the REST routes; without write 403", async () => {
    const { api, asset, project, agent, token } = await setup();
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    const foreign = (await api("POST", "/assets", { project: other.id, name: "Fremd" })).body;
    const set = (await api("POST", `/projects/${other.slug}/candidate-sets`, { name: "Run" })).body;
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id] });
    const create = (target: Record<string, unknown>, client = restricted.request) =>
      client("POST", "/upload-intents", { target, path: "a.png" });

    for (const [target, message] of [
      [{ kind: "version", assetId: foreign.id }, "Asset not found"],
      [{ kind: "version", assetId: "does-not-exist" }, "Asset not found"],
      [{ kind: "asset", project: other.slug, name: "X" }, "Project not found"],
      [{ kind: "candidate", setId: set.id }, "Candidate set not found"],
      // A regular asset is not a set.
      [{ kind: "candidate", setId: asset.id }, "Candidate set not found"],
    ] as const) {
      const res = await create(target);
      expect([res.status, res.body.error.message], JSON.stringify(target)).toEqual([404, message]);
    }
    expect((await create({ kind: "version", assetId: asset.id })).status).toBe(201);

    const reader = token(bot.id, { scopes: ["read"] });
    const denied = await create({ kind: "version", assetId: asset.id }, reader.request);
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
  });

  test("an invalid path or unknown rendition already shows up on creation", async () => {
    const { api, asset } = await setup();
    const target = { kind: "version", assetId: asset.id };
    for (const body of [
      { target, path: "../image.png" },
      { target, path: "a.png", renditions: [{ kind: "thumb-256", sha256: "f".repeat(64) }] },
    ]) {
      expect((await api("POST", "/upload-intents", body)).status).toBe(422);
    }
    expect(
      (await api("POST", "/upload-intents", { target, path: "a.png", mime: "not a mime" })).status,
    ).toBe(400);
    // Strict (UploadIntentCreate inherits from VersionCreate): an unknown field is an error, no intent is created.
    const unknown = await api("POST", "/upload-intents", { target, path: "a.png", seed: 42 });
    expect([unknown.status, unknown.body.error.code]).toEqual([400, "validation_failed"]);
  });

  test("expired or tampered URL → 403; without a signature 400", async () => {
    const { put, versionIntent, asset, api } = await setup();
    const first = await versionIntent();
    const second = await versionIntent();
    const sig = sigOf(first.url);
    const flipped = `${sig.slice(0, 10)}${sig[10] === "A" ? "B" : "A"}${sig.slice(11)}`;
    for (const url of [
      withSig(first.url, flipped),
      withSig(first.url, `${sig}A`),
      withSig(first.url, sig.slice(0, -1)),
      withSig(first.url, ""),
      // Signature of another intent
      withSig(first.url, sigOf(second.url)),
      `${TEST_PUBLIC_URL}/api/v1/upload-intents/${newIdLike(first.id)}?sig=${sig}`,
    ]) {
      expect(await errorCode(await put(url, png)), url).toEqual([403, "invalid_signature"]);
    }
    const missing = await put(first.url.split("?")[0] ?? "", png);
    expect(missing.status).toBe(400);
    expect(JSON.stringify(await missing.json())).not.toContain(sig);

    // Expired after an hour; the unchanged URL was valid until then.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(first.expiresAt));
    expect(await errorCode(await put(first.url, png))).toEqual([403, "url_expired"]);
    vi.setSystemTime(Date.parse(first.expiresAt) - 1);
    expect((await put(first.url, png)).status).toBe(201);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("revoked token of the issuer → 403, as are an expired token, a disabled agent, another project", async () => {
    const { put, versionIntent, asset, project, api, agent, token } = await setup();
    const bot = agent("comfy-bot");
    const issue = (client: { request: typeof api }) => versionIntent({}, client.request);
    const notAuthorized = [403, "issuer_not_authorized"];

    const revoked = token(bot.id);
    const fromRevoked = await issue(revoked);
    await api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect(await errorCode(await put(fromRevoked.url, png))).toEqual(notAuthorized);

    const expiring = token(bot.id, { expiresAt: new Date(Date.now() + 30 * MINUTE) });
    const fromExpiring = await issue(expiring);

    const fromDisabled = await issue(token(bot.id));
    await api("POST", `/agents/${bot.id}/disable`);
    expect(await errorCode(await put(fromDisabled.url, png))).toEqual(notAuthorized);
    // A failed attempt does not use up the URL: enabled again, it is valid.
    await api("POST", `/agents/${bot.id}/enable`);
    const ok = await put(fromDisabled.url, png);
    expect(ok.status).toBe(201);
    expect((await json(ok)).creator).toMatchObject({ handle: "comfy-bot", kind: "agent" });

    // The asset moves to a project the restricted token has no access to.
    const restricted = token(bot.id, { projects: [project.id] });
    const fromRestricted = await issue(restricted);
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect(await errorCode(await put(fromRestricted.url, png))).toEqual(notAuthorized);
    await api("POST", `/assets/${asset.id}/move`, { project: project.id });
    expect((await put(fromRestricted.url, png)).status).toBe(201);

    // The token expires after 30 minutes, the URL only after an hour.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    expect(await errorCode(await put(fromExpiring.url, png))).toEqual(notAuthorized);
  });

  test("if kind, user and token of the issuer do not fit together → 403, never admin rights", async () => {
    const { put, versionIntent, agent, token, db, stored } = await setup();
    const bot = agent("comfy-bot");
    const other = agent("other-bot");
    const client = token(bot.id);
    const foreign = token(other.id);
    const update = db.$client.prepare(
      "update upload_intents set issuer_kind = ?, issued_by = ?, token_id = ? where id = ?",
    );
    for (const [kind, userId, tokenId] of [
      // e.g. a later ON DELETE SET NULL: a token issuer must never become an admin.
      ["token", null, null],
      ["token", bot.id, null],
      ["session", null, null],
      ["admin", bot.id, null],
      ["admin", null, client.id],
      // Token of another user
      ["token", bot.id, foreign.id],
      ["unknown", null, null],
    ] as const) {
      const created = await versionIntent({}, client.request);
      update.run(kind, userId, tokenId, created.id);
      const label = `${kind} ${userId} ${tokenId}`;
      // A row turned into `admin` already fails the signature: admin URLs are signed over the admin token.
      expect(await errorCode(await put(created.url, png)), label).toEqual([
        403,
        kind === "admin" ? "invalid_signature" : "issuer_not_authorized",
      ]);
    }
    expect(stored()).toEqual([]);
  });

  test("if the target's project cannot be determined → 403, with a message about the target, not the token", async () => {
    const { put, versionIntent, db, api, agent, token, project, asset } = await setup();
    const created = await versionIntent();
    db.$client
      .prepare("update upload_intents set target = ? where id = ?")
      .run(JSON.stringify({ kind: "version", assetId: "does-not-exist" }), created.id);
    const gone = await json(await put(created.url, png));
    expect(gone.error).toEqual({
      code: "issuer_not_authorized",
      message:
        "The target of the URL no longer exists, or whoever issued it no longer has access to its project",
    });

    // A target in a project the token may no longer see looks exactly the same (ADR 0008).
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id] });
    const fromRestricted = await versionIntent({}, restricted.request);
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect((await json(await put(fromRestricted.url, png))).error).toEqual(gone.error);

    // If the token itself no longer applies, the message says so.
    const revoked = token(bot.id);
    const fromRevoked = await versionIntent({}, revoked.request);
    await api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect((await json(await put(fromRevoked.url, png))).error).toEqual({
      code: "issuer_not_authorized",
      message:
        "Whoever issued the URL may no longer do this (signed out, token revoked or expired, user disabled)",
    });
  });

  test("session as issuer: bound to that session; signing out ends the URL (issue #38)", async () => {
    const { put, asset, user } = await setup();
    const robin = user("robin", { projects: { moonbase: "editor" } });
    const intent = () =>
      robin.request("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "image.png",
      });
    const kept = await intent();
    expect(kept.status).toBe(201);
    const res = await put(kept.body.url, png);
    expect(res.status).toBe(201);
    expect((await json(res)).creator).toMatchObject({ handle: "robin" });

    const created = await intent();
    expect(created.status).toBe(201);
    await robin.request("POST", "/auth/logout");
    const after = await put(created.body.url, png);
    expect(await errorCode(after)).toEqual([403, "issuer_not_authorized"]);
  });

  test("over KISTE_MAX_UPLOAD_BYTES → 413 without a partial file; the URL stays usable", async () => {
    const { app, put, versionIntent, db, stored, staging } = await setup({ maxUploadBytes: 1024 });
    const created = await versionIntent();

    // Without Content-Length: the server counts along and aborts after the limit.
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(512).fill(pulled));
      },
    });
    const streamed = await app.request(local(created.url), {
      method: "PUT",
      body: endless,
      duplex: "half",
    } as RequestInit);
    expect(await errorCode(streamed)).toEqual([413, "too_large"]);
    expect(pulled).toBeLessThan(10);
    expect(staging()).toEqual([]);
    expect(stored()).toEqual([]);
    expect(db.$client.prepare("select count(*) as n from blobs").get()).toEqual({ n: 0 });

    // With a too large Content-Length: 413 before anything is read.
    const declared = await put(created.url, "x", { "Content-Length": "2048" });
    expect(await errorCode(declared)).toEqual([413, "too_large"]);

    expect((await put(created.url, new Uint8Array(1024))).status).toBe(201);
  });

  test("X-Content-SHA256: different → 422 without a file in the store, the URL stays usable; matching → 201", async () => {
    const { put, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    const wrong = await put(created.url, png, { "X-Content-SHA256": sha256("different") });
    expect(await errorCode(wrong)).toEqual([422, "sha256_mismatch"]);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
    const ok = await put(created.url, png, { "X-Content-SHA256": sha256(png).toUpperCase() });
    expect(ok.status).toBe(201);
    expect(stored()).toEqual([sha256(png)]);
  });

  test("a used URL reads and writes nothing", async () => {
    const { put, send, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    expect((await put(created.url, png)).status).toBe(201);
    const replay = gated("another file");
    expect(await errorCode(await send(created.url, replay.body))).toEqual([403, "url_used"]);
    expect(replay.state.started).toBe(false);
    expect(stored()).toEqual([sha256(png)]);
    expect(staging()).toEqual([]);
  });

  test("issuer's token revoked during the upload → 403, no file in the store", async () => {
    const { api, send, versionIntent, agent, token, stored, staging, db } = await setup();
    const bot = agent("comfy-bot");
    const client = token(bot.id);
    const created = await versionIntent({}, client.request);
    const upload = gated("content");
    const response = send(created.url, upload.body);
    await upload.pulled;
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    upload.release();
    expect(await errorCode(await response)).toEqual([403, "issuer_not_authorized"]);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
    const row = db.$client
      .prepare("select used_at from upload_intents where id = ?")
      .get(created.id);
    expect(row).toEqual({ used_at: null });
  });

  test("if creating fails after the upload (slug taken in the meantime) → 409, no file in the store", async () => {
    const { api, put, intent, project, stored, staging } = await setup();
    const created = await intent({
      target: { kind: "asset", project: project.id, name: "Hull", slug: "hull" },
      path: "hull.png",
    });
    await api("POST", "/assets", { project: project.id, name: "Hull", slug: "hull" });
    expect((await put(created.url, png)).status).toBe(409);
    expect(stored()).toEqual([]);
    expect(staging()).toEqual([]);
  });

  test("two concurrent uploads to the same URL: the second → 409 without reading, no orphaned file", async () => {
    const { send, versionIntent, asset, api, stored, staging } = await setup();
    const created = await versionIntent();
    const first = gated("one");
    const firstResponse = send(created.url, first.body);
    // The first has passed all checks and is reading; now the second comes.
    await first.pulled;
    const second = gated("two");
    expect(await errorCode(await send(created.url, second.body))).toEqual([
      409,
      "upload_in_progress",
    ]);
    expect(second.state.started).toBe(false);
    first.release();
    expect((await firstResponse).status).toBe(201);
    expect(stored()).toEqual([sha256("one")]);
    expect(staging()).toEqual([]);
    // Afterwards the URL is used.
    expect(await errorCode(await send(created.url, gated("three").body))).toEqual([
      403,
      "url_used",
    ]);
    expect((await api("GET", `/assets/${asset.id}/versions`)).body.items).toHaveLength(1);
  });

  test("if the running upload fails, the URL is free again", async () => {
    const { send, put, versionIntent, stored, staging } = await setup();
    const created = await versionIntent();
    const first = gated("one");
    const firstResponse = send(created.url, first.body, {
      "X-Content-SHA256": sha256("different"),
    });
    await first.pulled;
    expect((await send(created.url, gated("two").body)).status).toBe(409);
    first.release();
    expect(await errorCode(await firstResponse)).toEqual([422, "sha256_mismatch"]);
    expect((await put(created.url, png)).status).toBe(201);
    expect(stored()).toEqual([sha256(png)]);
    expect(staging()).toEqual([]);
  });

  test("a JSON file over 2 MB is not a JSON body", async () => {
    const { put, versionIntent } = await setup();
    const created = await versionIntent({ path: "data.json" });
    const file = JSON.stringify({ values: "x".repeat(3 * 1024 * 1024) });
    const res = await put(created.url, file, { "Content-Type": "application/json" });
    expect(res.status).toBe(201);
    expect((await json(res)).files[0]).toMatchObject({
      mime: "application/json",
      size: file.length,
    });
  });
});

describe("target blob", () => {
  /** Rows in a table, for "nothing was created". */
  const count = (t: Awaited<ReturnType<typeof setup>>, table: string) =>
    (t.db.$client.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
  const blobIntent = (
    t: Awaited<ReturnType<typeof setup>>,
    client = t.api,
    extra: Record<string, unknown> = {},
  ) => t.intent({ target: { kind: "blob" }, path: "preview.glb", ...extra }, client);

  test("PUT only creates the blob: 201 with sha256, size, mime; readable via GET /blobs; no version, no job, no audit row", async () => {
    const t = await setup();
    const tables = ["versions", "jobs", "audit_events", "assets"];
    const before = tables.map((table) => count(t, table));
    const created = await blobIntent(t, t.api, { mime: "model/gltf-binary" });
    expect(created.method).toBe("PUT");
    const res = await t.put(created.url, png);
    expect(res.status).toBe(201);
    expect(await json(res)).toEqual({
      sha256: sha256(png),
      size: png.length,
      mime: "model/gltf-binary",
    });
    const blob = await t.app.request(`/api/v1/blobs/${sha256(png)}`, {
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(blob.status).toBe(200);
    expect(Buffer.from(await blob.arrayBuffer()).equals(png)).toBe(true);
    expect(tables.map((table) => count(t, table))).toEqual(before);
    expect(t.stored()).toEqual([sha256(png)]);
  });

  test("valid once: second PUT 403 url_used without details, expired url_expired; sha256_mismatch uses nothing up", async () => {
    const t = await setup();
    const created = await blobIntent(t);
    const wrong = await t.put(created.url, png, { "X-Content-SHA256": "0".repeat(64) });
    expect(await errorCode(wrong)).toEqual([422, "sha256_mismatch"]);
    expect(t.stored()).toEqual([]);
    expect((await t.put(created.url, png, { "X-Content-SHA256": sha256(png) })).status).toBe(201);
    expect(await json(await t.put(created.url, png))).toEqual({
      error: { code: "url_used", message: "The URL has already been used" },
    });

    const later = await blobIntent(t);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(later.expiresAt));
    expect(await errorCode(await t.put(later.url, "late"))).toEqual([403, "url_expired"]);
  });

  test("note, metadata, provenance or renditions together with blob → 422 invalid, no intent", async () => {
    const t = await setup();
    const thumb = await t.upload("preview", "image/webp");
    for (const extra of [
      { note: "x" },
      { metadata: { a: 1 } },
      { provenance: { seed: 1 } },
      { renditions: [{ kind: "thumb-256", sha256: thumb }] },
    ]) {
      const res = await t.api("POST", "/upload-intents", {
        target: { kind: "blob" },
        path: "a.glb",
        ...extra,
      });
      expect([res.status, res.body.error.code], JSON.stringify(extra)).toEqual([422, "invalid"]);
    }
    // Strict: a target blob with further fields is not a valid target.
    const extraField = await t.api("POST", "/upload-intents", {
      target: { kind: "blob", assetId: t.asset.id },
      path: "a.glb",
    });
    expect([extraField.status, extraField.body.error.code]).toEqual([400, "validation_failed"]);
    expect(count(t, "upload_intents")).toBe(0);
  });

  test("role of the issuer: editor anywhere may; viewer, without membership, token without an editor project → 403 insufficient_role", async () => {
    const t = await setup();
    const other = (await t.api("POST", "/projects", { name: "Other" })).body;
    const anna = t.user("anna", { projects: { [other.id]: "editor" } });
    const vera = t.user("vera", { projects: { moonbase: "viewer" } });
    const nobody = t.user("nobody");
    // Editor in "Other", viewer in Moonbase; her token only reaches Moonbase.
    const mixed = t.user("mia", { projects: { [other.id]: "editor", moonbase: "viewer" } });
    const mixedToken = t.token(mixed.id, { projects: [t.project.id] });
    const bot = t.agent("comfy-bot");

    for (const client of [
      anna.request,
      t.token(anna.id).request,
      t.token(bot.id, { projects: [t.project.id] }).request,
      t.token(bot.id).request,
      t.api,
    ]) {
      const created = await blobIntent(t, client);
      expect((await t.put(created.url, `from ${created.id}`)).status).toBe(201);
    }

    for (const [label, client] of [
      ["viewer", vera.request],
      ["without membership", nobody.request],
      ["token without an editor project", mixedToken.request],
    ] as const) {
      const res = await client("POST", "/upload-intents", {
        target: { kind: "blob" },
        path: "a.glb",
      });
      expect([res.status, res.body.error.code], label).toEqual([403, "insufficient_role"]);
    }
    const reader = t.token(bot.id, { scopes: ["read"] });
    const denied = await reader.request("POST", "/upload-intents", {
      target: { kind: "blob" },
      path: "a.glb",
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
    expect(count(t, "upload_intents")).toBe(5);
  });

  test("on redemption the issuer at that time counts: demoted, token revoked or expired, user disabled → 403 issuer_not_authorized", async () => {
    const t = await setup();
    const notAuthorized = [403, "issuer_not_authorized"];
    const anna = t.user("anna", { projects: { moonbase: "editor" } });
    const annaToken = t.token(anna.id);
    const fromSession = await blobIntent(t, anna.request);
    const fromToken = await blobIntent(t, annaToken.request);
    t.join(anna, "moonbase", "viewer");
    for (const { url } of [fromSession, fromToken]) {
      const res = await t.put(url, png);
      expect(await errorCode(res.clone())).toEqual(notAuthorized);
      expect((await json(res)).error.message).toBe(
        "Whoever issued the URL no longer has the required role in any reachable project",
      );
    }
    expect(t.stored()).toEqual([]);
    // Editor again: the failed attempts did not use up the URLs.
    t.join(anna, "moonbase", "editor");
    expect((await t.put(fromSession.url, png)).status).toBe(201);

    const bot = t.agent("comfy-bot");
    const revoked = t.token(bot.id);
    const fromRevoked = await blobIntent(t, revoked.request);
    await t.api("POST", `/agents/${bot.id}/tokens/${revoked.id}/revoke`);
    expect(await errorCode(await t.put(fromRevoked.url, png))).toEqual(notAuthorized);

    const fromDisabled = await blobIntent(t, t.token(bot.id).request);
    await t.api("POST", `/agents/${bot.id}/disable`);
    expect(await errorCode(await t.put(fromDisabled.url, png))).toEqual(notAuthorized);
    await t.api("POST", `/agents/${bot.id}/enable`);

    const expiring = t.token(bot.id, { expiresAt: new Date(Date.now() + 30 * MINUTE) });
    const fromExpiring = await blobIntent(t, expiring.request);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * MINUTE);
    expect(await errorCode(await t.put(fromExpiring.url, png))).toEqual(notAuthorized);
  });

  test("repetition with Idempotency-Key: the same URL as long as the issuer is editor somewhere", async () => {
    const t = await setup();
    const anna = t.user("anna", { projects: { moonbase: "editor" } });
    const client = t.token(anna.id);
    const send = () =>
      t.app.request("/api/v1/upload-intents", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${client.token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "blob-1",
        },
        body: JSON.stringify({ target: { kind: "blob" }, path: "a.glb" }),
      });
    const first = await json(await send());
    expect((await json(await send())).url).toBe(first.url);
    t.join(anna, "moonbase", "viewer");
    expect(await errorCode(await send())).toEqual([403, "insufficient_role"]);
  });
});

describe("Download-URLs", () => {
  async function withVersion() {
    const t = await setup();
    const shaTxt = await t.upload("0123456789", "text/plain");
    const shaHtml = await t.upload("<script>alert(1)</script>", "text/html");
    const shaPng = await t.upload(png, "image/png");
    await t.api("POST", `/assets/${t.asset.id}/versions`, {
      files: [
        { path: "image.png", sha256: shaPng, role: "main" },
        { path: "texts/numbers.txt", sha256: shaTxt, role: "extra" },
        { path: "page.html", sha256: shaHtml, role: "extra" },
      ],
    });
    const downloadUrl = async (body: Record<string, unknown>, client = t.api) => {
      const res = await client("POST", "/download-urls", {
        assetId: t.asset.id,
        version: 1,
        ...body,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as { url: string; method: string; expiresAt: string };
    };
    return { ...t, downloadUrl };
  }

  test("file without sign-in, 15 minutes, multiple times, with range, ETag and safe headers", async () => {
    const { get, downloadUrl } = await withVersion();
    const before = Date.now();
    const created = await downloadUrl({ path: "texts/numbers.txt" });
    expect(created.method).toBe("GET");
    expect(created.url).toMatch(
      new RegExp(`^${TEST_PUBLIC_URL}/api/v1/downloads/[\\w-]+\\?sig=[\\w-]{43}$`),
    );
    const expiresAt = Date.parse(created.expiresAt);
    expect(expiresAt).toBeGreaterThanOrEqual(before + 15 * MINUTE);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 15 * MINUTE);

    const whole = await get(created.url);
    expect(whole.status).toBe(200);
    expect(await whole.text()).toBe("0123456789");
    expect(whole.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(whole.headers.get("content-disposition")).toContain('inline; filename="numbers.txt"');
    expect(whole.headers.get("content-security-policy")).toContain("sandbox");
    expect(whole.headers.get("x-content-type-options")).toBe("nosniff");
    expect(whole.headers.get("etag")).toBe(`"${sha256("0123456789")}"`);

    const part = await get(created.url, { Range: "bytes=2-5" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part.text()).toBe("2345");
    const head = await get(created.url, {}, "HEAD");
    expect([head.status, head.headers.get("content-length")]).toEqual([200, "10"]);
    expect((await get(created.url, { "If-None-Match": `"${sha256("0123456789")}"` })).status).toBe(
      304,
    );
  });

  test("HTML comes as an attachment, never as a document", async () => {
    const { get, downloadUrl } = await withVersion();
    const res = await get((await downloadUrl({ path: "page.html" })).url);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="page.html"/);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
  });

  test("rendition of a version", async () => {
    const { get, downloadUrl, drain } = await withVersion();
    await drain();
    const res = await get((await downloadUrl({ rendition: "thumb-256" })).url);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).slice(8, 12))).toBe(
      "WEBP",
    );
  });

  test("unknown or someone else's → 404 when issuing; exactly one of path and rendition", async () => {
    const { api, asset, project, agent, token } = await withVersion();
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    const foreign = (await api("POST", "/assets", { project: other.id, name: "Fremd" })).body;
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id], scopes: ["read"] });
    const create = (body: Record<string, unknown>) =>
      restricted.request("POST", "/download-urls", { assetId: asset.id, version: 1, ...body });

    for (const [body, message] of [
      [{ assetId: foreign.id, path: "image.png" }, "Asset not found"],
      [{ assetId: "does-not-exist", path: "image.png" }, "Asset not found"],
      [{ version: 9, path: "image.png" }, "Version 9 not found"],
      [{ path: "missing.png" }, 'File "missing.png" not found'],
      [{ rendition: "thumb-256" }, 'Rendition "thumb-256" not found'],
    ] as const) {
      const res = await create(body);
      expect([res.status, res.body.error.message], JSON.stringify(body)).toEqual([404, message]);
    }
    expect((await create({})).status).toBe(400);
    expect((await create({ path: "image.png", rendition: "thumb-256" })).status).toBe(400);
    expect((await create({ path: "image.png" })).status).toBe(200);

    const writer = token(bot.id, { scopes: ["write"] });
    const denied = await writer.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "image.png",
    });
    expect([denied.status, denied.body.error.code]).toEqual([403, "insufficient_scope"]);
  });

  test("expired, tampered, upload signature or revoked token → 403", async () => {
    const { get, downloadUrl, versionIntent, api, agent, token } = await withVersion();
    const created = await downloadUrl({ path: "image.png" });
    const sig = sigOf(created.url);
    const id = new URL(created.url).pathname.split("/").at(-1) ?? "";
    // Another target in the ID, the signature stays: no longer fits.
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...grant, p: "page.html" })).toString("base64url");
    const upload = await versionIntent();
    for (const url of [
      withSig(created.url, `${sig.slice(0, -2)}xx`),
      `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${sig}`,
      // The signature of an upload URL does not apply to a download with the same ID.
      `${TEST_PUBLIC_URL}/api/v1/downloads/${upload.id}?sig=${sigOf(upload.url)}`,
      `${TEST_PUBLIC_URL}/api/v1/downloads/not-json?sig=${sig}`,
    ]) {
      expect(await errorCode(await get(url)), url).toEqual([403, "invalid_signature"]);
    }

    const bot = agent("comfy-bot");
    const client = token(bot.id, { scopes: ["read"] });
    const fromToken = await downloadUrl({ path: "image.png" }, client.request);
    expect((await get(fromToken.url)).status).toBe(200);
    await api("POST", `/agents/${bot.id}/tokens/${client.id}/revoke`);
    expect(await errorCode(await get(fromToken.url))).toEqual([403, "issuer_not_authorized"]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(created.expiresAt) - 1);
    expect((await get(created.url)).status).toBe(200);
    vi.setSystemTime(Date.parse(created.expiresAt));
    expect(await errorCode(await get(created.url))).toEqual([403, "url_expired"]);
  });
});

describe("download URLs: the issuer's permissions", () => {
  test("issued via a session: bound to that session; signing out ends it (issue #38)", async () => {
    const { api, asset, get, upload, user } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const issue = async (browser: ReturnType<typeof user>) => {
      const created = await browser.request("POST", "/download-urls", {
        assetId: asset.id,
        version: 1,
        path: "a.txt",
      });
      expect(created.status).toBe(200);
      return created.body.url as string;
    };
    const robin = user("robin", { projects: { moonbase: "viewer" } });
    const url = await issue(robin);
    const grant = JSON.parse(
      Buffer.from(new URL(url).pathname.split("/").at(-1) ?? "", "base64url").toString(),
    );
    // The session is named by a value derived from its hash, never the cookie or the stored hash.
    expect(grant).toMatchObject({
      k: "session",
      t: null,
      s: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(robin.cookie).not.toContain(grant.s);
    expect((await get(url)).status).toBe(200);
    expect((await robin.request("POST", "/auth/logout")).status).toBe(204);
    expect(await errorCode(await get(url))).toEqual([403, "issuer_not_authorized"]);
  });

  test("asset moves out of the restricted token's projects → 403; back → 200", async () => {
    const { api, asset, project, agent, token, get, upload } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const bot = agent("comfy-bot");
    const restricted = token(bot.id, { projects: [project.id], scopes: ["read"] });
    const created = await restricted.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "a.txt",
    });
    expect(created.status).toBe(200);
    expect((await get(created.body.url)).status).toBe(200);
    const other = (await api("POST", "/projects", { name: "Other" })).body;
    await api("POST", `/assets/${asset.id}/move`, { project: other.id });
    expect(await errorCode(await get(created.body.url))).toEqual([403, "issuer_not_authorized"]);
    await api("POST", `/assets/${asset.id}/move`, { project: project.id });
    expect((await get(created.body.url)).status).toBe(200);
  });

  test("if kind, user and token in the signed data do not fit together → 403", async () => {
    const { api, asset, agent, token, get, upload, db, dataDir } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const bot = agent("comfy-bot");
    const client = token(bot.id, { scopes: ["read"] });
    const created = await client.request("POST", "/download-urls", {
      assetId: asset.id,
      version: 1,
      path: "a.txt",
    });
    const id = new URL(created.body.url).pathname.split("/").at(-1) ?? "";
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    expect(grant).toMatchObject({ k: "token", u: bot.id, t: client.id });
    // Signed with the server's secret, so genuine: it is only about checking the data.
    const presigner = createPresigner(presignSecret(dataDir, db).secret, adminHash);
    const signed = (changes: Record<string, unknown>) => {
      const claims = { ...grant, ...changes };
      const forged = Buffer.from(JSON.stringify(claims)).toString("base64url");
      return `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${presigner.sign("download", forged, claims.k)}`;
    };
    expect((await get(signed({}))).status).toBe(200);
    for (const changes of [
      { t: null },
      { k: "admin" },
      { k: "admin", u: null },
      { k: "session", u: null, t: null },
      // A session grant needs its session (issue #38): without one, or with one that does not exist.
      { k: "session", t: null },
      { k: "session", t: null, s: "0".repeat(64) },
      { s: "0".repeat(64) },
      { u: null, t: null },
      { k: "unknown" },
    ]) {
      expect(await errorCode(await get(signed(changes))), JSON.stringify(changes)).toEqual([
        403,
        "issuer_not_authorized",
      ]);
    }
  });
});

describe("role of the issuer on redemption", () => {
  test("upload URL of an editor, role lowered to commenter → 403 without version and file; back → 201", async () => {
    const { put, asset, api, user, token, join, stored } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const viaToken = token(anna.id);
    const issue = async (request: typeof anna.request) => {
      const res = await request("POST", "/upload-intents", {
        target: { kind: "version", assetId: asset.id },
        path: "image.png",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      return res.body.url as string;
    };
    const fromSession = await issue(anna.request);
    const fromToken = await issue(viaToken.request);
    const used = await issue(anna.request);
    expect((await put(used, png)).status).toBe(201);
    const versions = async () => (await api("GET", `/assets/${asset.id}/versions`)).body.items;
    const before = stored();

    join(anna, "moonbase", "commenter");
    for (const url of [fromSession, fromToken]) {
      expect(await errorCode(await put(url, png))).toEqual([403, "issuer_not_authorized"]);
    }
    expect(await versions()).toHaveLength(1);
    expect(stored()).toEqual(before);
    // Already used: `url_used`, but without `details` as long as the issuer may not write.
    expect(await json(await put(used, png))).toEqual({
      error: { code: "url_used", message: "The URL has already been used" },
    });

    join(anna, "moonbase", "editor");
    expect((await json(await put(used, png))).error.details).toMatchObject({ kind: "version" });
    expect((await put(fromSession, png)).status).toBe(201);
    expect((await put(fromToken, png)).status).toBe(201);
    expect(await versions()).toHaveLength(3);
  });

  test("download URL: viewer suffices, without membership 403; a demoted global admin needs one", async () => {
    const { api, asset, user, join, get, upload, db } = await setup();
    const sha = await upload("0123456789", "text/plain");
    await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const downloadUrl = async (request: ReturnType<typeof user>["request"]) => {
      const res = await request("POST", "/download-urls", {
        assetId: asset.id,
        version: 1,
        path: "a.txt",
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.url as string;
    };
    const notAuthorized = [403, "issuer_not_authorized"];

    const vera = user("vera", { projects: { moonbase: "viewer" } });
    const fromViewer = await downloadUrl(vera.request);
    expect((await get(fromViewer)).status).toBe(200);
    removeMember(db, asset.projectId, vera.id);
    expect(await errorCode(await get(fromViewer))).toEqual(notAuthorized);

    const boss = user("boss", { isAdmin: true });
    const fromAdmin = await downloadUrl(boss.request);
    expect((await get(fromAdmin)).status).toBe(200);
    db.$client.prepare("update users set is_admin = 0 where id = ?").run(boss.id);
    expect(await errorCode(await get(fromAdmin))).toEqual(notAuthorized);
    join(boss, "moonbase", "viewer");
    expect((await get(fromAdmin)).status).toBe(200);
  });
});

test("signatures appear neither in the request log nor in error messages", async () => {
  let log = "";
  const sink = new Writable({
    write(chunk, _encoding, done) {
      log += chunk;
      done();
    },
  });
  const { put, get, versionIntent, api, asset } = await setup({
    logger: pino({ level: "trace" }, sink),
  });
  const upload = await versionIntent();
  const bodies: string[] = [];
  const send = async (res: Promise<Response>) => bodies.push(await (await res).text());
  await send(put(upload.url, png));
  await send(put(upload.url, png));
  await send(put(withSig(upload.url, `${sigOf(upload.url).slice(0, -1)}x`), png));
  await send(put(upload.url.split("?")[0] ?? "", png));
  const download = (
    await api("POST", "/download-urls", { assetId: asset.id, version: 1, path: "image.png" })
  ).body;
  await send(get(download.url));
  await send(get(download.url, { Range: "bytes=0-9" }));
  await send(get(withSig(download.url, `${sigOf(download.url).slice(0, -1)}x`)));

  expect(log).toContain("/api/v1/upload-intents/");
  expect(log).toContain("/api/v1/downloads/");
  for (const sig of [sigOf(upload.url), sigOf(download.url)]) {
    expect(log).not.toContain(sig);
    expect(log).not.toContain(sig.slice(0, -1));
    for (const body of bodies) expect(body).not.toContain(sig.slice(0, -1));
  }
  expect(log).not.toContain("sig=");
});

/** Another valid-looking ID of the same form. */
function newIdLike(id: string) {
  return `${id.slice(0, -1)}${id.endsWith("0") ? "1" : "0"}`;
}

describe("signing key and admin binding (S-07)", () => {
  /** A download URL issued with the admin token (`api` is the admin token in `testApp`). */
  async function adminDownloadUrl(t: Awaited<ReturnType<typeof setup>>) {
    const sha = await t.upload("0123456789", "text/plain");
    await t.api("POST", `/assets/${t.asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: sha, role: "main" }],
    });
    const res = await t.api("POST", "/download-urls", {
      assetId: t.asset.id,
      version: 1,
      path: "a.txt",
    });
    expect(res.status).toBe(200);
    return res.body.url as string;
  }

  test("the key is not in the database: a grant forged with anything a database copy contains → 403", async () => {
    const t = await setup();
    const url = await adminDownloadUrl(t);
    const id = new URL(url).pathname.split("/").at(-1) ?? "";
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...grant, e: Date.UTC(2036, 0, 1) })).toString(
      "base64url",
    );
    const settings = t.db.$client.prepare("SELECT value FROM settings").all() as {
      value: string;
    }[];
    // Nowhere in the database files, in any encoding.
    const key = presignSecret(t.dataDir, t.db).secret;
    const files = ["kiste.db", "kiste.db-wal"]
      .map((f) => join(t.dataDir, f))
      .filter(existsSync)
      .map((f) => readFileSync(f));
    for (const file of files) {
      for (const encoded of [
        key,
        Buffer.from(key.toString("base64url")),
        Buffer.from(key.toString("hex")),
      ]) {
        expect(file.includes(encoded)).toBe(false);
      }
    }
    for (const { value } of settings) {
      for (const key of [
        Buffer.from(value, "base64url"),
        Buffer.from(value, "hex"),
        Buffer.from(value),
      ]) {
        const sig = createPresigner(key, adminHash).sign("download", forged, "admin");
        const forgedUrl = `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${sig}`;
        expect(await errorCode(await t.get(forgedUrl))).toEqual([403, "invalid_signature"]);
      }
    }
    expect((await t.get(url)).status).toBe(200);
  });

  test("a grant whose expiry lies beyond the maximum lifetime → 403, even with the real key", async () => {
    const t = await setup();
    const url = await adminDownloadUrl(t);
    const id = new URL(url).pathname.split("/").at(-1) ?? "";
    const grant = JSON.parse(Buffer.from(id, "base64url").toString());
    const presigner = createPresigner(presignSecret(t.dataDir, t.db).secret, adminHash);
    const signed = (e: number) => {
      const forged = Buffer.from(JSON.stringify({ ...grant, e })).toString("base64url");
      return `${TEST_PUBLIC_URL}/api/v1/downloads/${forged}?sig=${presigner.sign("download", forged, "admin")}`;
    };
    expect((await t.get(signed(Date.now() + 10 * MINUTE))).status).toBe(200);
    expect(await errorCode(await t.get(signed(Date.now() + 60 * MINUTE)))).toEqual([
      403,
      "invalid_signature",
    ]);
  });

  test("after changing the admin token, URLs issued with the old one → 403; others stay valid", async () => {
    const t = await setup();
    const download = await adminDownloadUrl(t);
    const upload = await t.versionIntent();
    const anna = t.user("anna", { projects: { moonbase: "editor" } });
    const annas = await t.versionIntent({}, anna.request);
    // The same data directory, restarted with another KISTE_ADMIN_TOKEN.
    const restarted = createApp({
      logger: pino({ level: "silent" }),
      db: t.db,
      blobs: t.blobs,
      uploadDir: join(t.dataDir, "uploads"),
      adminTokenHash: createHash("sha256").update("another-admin-token-0123456789").digest(),
      presignSecret: presignSecret(t.dataDir, t.db).secret,
      publicUrl: TEST_PUBLIC_URL,
      auditPrune: false,
    });
    const request = (url: string, init: RequestInit = {}) => restarted.request(local(url), init);
    expect(await errorCode(await request(download))).toEqual([403, "invalid_signature"]);
    expect(await errorCode(await request(upload.url, { method: "PUT", body: png }))).toEqual([
      403,
      "invalid_signature",
    ]);
    expect((await request(annas.url, { method: "PUT", body: png })).status).toBe(201);
    // The old token's app still accepts its own URL: only the binding changed.
    expect((await t.get(download)).status).toBe(200);
  });
});

describe("presignSecret", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const fresh = () => {
    const dir = mkdtempSync(join(tmpdir(), "kiste-presign-"));
    dirs.push(dir);
    const db = openDb(join(dir, "data"));
    return { dataDir: join(dir, "data"), db };
  };

  test("generates the key once into presign.key (0600) and reads it on the next start", () => {
    const { dataDir, db } = fresh();
    const first = presignSecret(dataDir, db);
    expect(first.secret).toHaveLength(32);
    expect(first.replacedLegacy).toBe(false);
    expect(presignSecret(dataDir, db).secret.equals(first.secret)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(join(dataDir, PRESIGN_KEY_FILE)).mode & 0o777).toBe(0o600);
    }
    db.$client.close();
  });

  test("an older instance: the key in settings is deleted and replaced, not moved", () => {
    const { dataDir, db } = fresh();
    const legacy = randomBytes(32);
    setSetting(db, "presign_hmac_secret", legacy.toString("base64url"));
    const migrated = presignSecret(dataDir, db);
    expect(migrated.replacedLegacy).toBe(true);
    expect(migrated.secret.equals(legacy)).toBe(false);
    expect(getSetting(db, "presign_hmac_secret")).toBeUndefined();
    expect(readFileSync(join(dataDir, PRESIGN_KEY_FILE), "utf8").trim()).toBe(
      migrated.secret.toString("base64url"),
    );
    // The next start finds nothing to replace and keeps the key.
    const again = presignSecret(dataDir, db);
    expect(again.replacedLegacy).toBe(false);
    expect(again.secret.equals(migrated.secret)).toBe(true);
    db.$client.close();
  });
});
