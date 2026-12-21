import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { getBlob } from "@kiste/core/db";
import { describe, expect, test, vi } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const auth = { Authorization: `Bearer ${TEST_TOKEN}` };

describe("PUT /blobs", () => {
  test("the same file twice → one blob", async () => {
    const { app, db, blobs } = testApp();
    const put = () =>
      app.request("/api/v1/blobs", {
        method: "PUT",
        headers: { ...auth, "Content-Type": "image/png" },
        body: "PNG-Inhalt",
      });

    const first = await put();
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({
      sha256: sha256("PNG-Inhalt"),
      size: 10,
      mime: "image/png",
    });
    const second = await put();
    expect(second.status).toBe(200);
    expect(db.$client.prepare("select count(*) as n from blobs").get()).toEqual({ n: 1 });
    expect(await blobs.has(sha256("PNG-Inhalt"))).toBe(true);
  });

  test("the MIME type is stored and served normalized: without parameters, lowercase", async () => {
    const { app, db } = testApp();
    const put = (contentType?: string, body = "Inhalt") =>
      app.request("/api/v1/blobs", {
        method: "PUT",
        headers: contentType === undefined ? auth : { ...auth, "Content-Type": contentType },
        body: new TextEncoder().encode(body),
      });

    const res = await put("Image/PNG; charset=binary");
    expect(res.status).toBe(201);
    const blob = (await res.json()) as { sha256: string; mime: string };
    expect(blob.mime).toBe("image/png");
    expect(getBlob(db, blob.sha256)?.mime).toBe("image/png");
    const download = await app.request(`/api/v1/blobs/${blob.sha256}`, { headers: auth });
    expect(download.headers.get("content-type")).toBe("image/png");

    // Without a usable type only the general one remains.
    expect(((await (await put(undefined, "without")).json()) as { mime: string }).mime).toBe(
      "application/octet-stream",
    );
    expect(((await (await put("not a mime", "broken")).json()) as { mime: string }).mime).toBe(
      "application/octet-stream",
    );
  });

  test("If-None-Match with a known hash saves the upload", async () => {
    const { app, upload } = testApp();
    const sha = await upload("already there");
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "If-None-Match": `"${sha}"` },
      body: "would not be read",
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sha256: string }).sha256).toBe(sha);
  });

  test("a JSON file over 2 MB is not a JSON body", async () => {
    const { app } = testApp();
    const file = JSON.stringify({ werte: "x".repeat(3 * 1024 * 1024) });
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "Content-Type": "application/json" },
      body: file,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      sha256: sha256(file),
      size: file.length,
      mime: "application/json",
    });
  });

  test("over 50 MB → 413", async () => {
    const { app } = testApp();
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "Content-Length": String(51 * 1024 * 1024) },
      body: "x",
    });
    expect(res.status).toBe(413);
  });
});

describe("tus upload under /uploads", () => {
  const tus = { ...auth, "Tus-Resumable": "1.0.0" };
  const b64 = (s: string) => Buffer.from(s).toString("base64");

  test("can be resumed after an abort and ends up as a blob in the store", async () => {
    const { app, db, blobs, dataDir } = testApp();
    const data = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) % 256);
    const half = 1024 * 1024 + 17;

    const created = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: {
        ...tus,
        "Upload-Length": String(data.length),
        "Upload-Metadata": `filename ${b64("image.png")},filetype ${b64("image/png")}`,
      },
    });
    expect(created.status).toBe(201);
    const location = created.headers.get("location") ?? "";
    expect(location).toMatch(/^\/api\/v1\/uploads\/.+/);

    // The connection breaks after the server has taken the first chunk: `pull()` only gets its turn again once the
    // reader has consumed it, and additionally waits here until some of it is on disk. A timer could also abort before
    // the server has written anything; an immediate abort discards the chunk in the buffer.
    // The partial file is where `FileStore` creates it; already now, empty. If it is missing (another file layout), the
    // test should say so instead of just silently waiting.
    const partial = join(dataDir, "uploads", location.split("/").at(-1) ?? "");
    expect(statSync(partial).size).toBe(0);
    let sent = false;
    let wroteBytes = false;
    const aborted = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (sent) {
          await vi.waitFor(() => expect(statSync(partial).size).toBeGreaterThan(0), {
            timeout: 2000,
            interval: 5,
          });
          wroteBytes = true;
          return controller.error(new Error("connection gone"));
        }
        sent = true;
        controller.enqueue(data.slice(0, half));
      },
    });
    try {
      await app.request(location, {
        method: "PATCH",
        headers: {
          ...tus,
          "Upload-Offset": "0",
          "Content-Type": "application/offset+octet-stream",
        },
        body: aborted,
        duplex: "half",
      } as RequestInit);
    } catch {
      // The abort may make the request fail; what matters is the offset afterwards.
    }
    // The abort came after bytes were in the partial file, not after the waiting time ran out.
    expect(wroteBytes).toBe(true);

    // How much of the chunk the server kept is up to it: something is there, but not necessarily everything.
    const head = await app.request(location, { method: "HEAD", headers: tus });
    const offset = Number(head.headers.get("upload-offset"));
    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThanOrEqual(half);

    const rest = await app.request(location, {
      method: "PATCH",
      headers: {
        ...tus,
        "Upload-Offset": String(offset),
        "Content-Type": "application/offset+octet-stream",
      },
      body: data.slice(offset),
    });
    expect(rest.status).toBe(204);
    const sha = rest.headers.get("kiste-blob-sha256");
    expect(sha).toBe(sha256(data));

    expect(getBlob(db, sha ?? "")).toEqual({ sha256: sha, size: data.length, mime: "image/png" });
    expect(await blobs.stat(sha ?? "")).toEqual({ size: data.length });
    // The unfinished file is cleaned up.
    expect(readdirSync(join(dataDir, "uploads")).filter((f) => !f.endsWith(".json"))).toEqual([]);
  });

  test("the MIME type from `filetype` is stored normalized", async () => {
    const { app, db } = testApp();
    const data = new TextEncoder().encode("small");
    const created = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: {
        ...tus,
        "Upload-Length": String(data.length),
        "Upload-Metadata": `filetype ${b64("Image/PNG; charset=binary")}`,
      },
    });
    const done = await app.request(created.headers.get("location") ?? "", {
      method: "PATCH",
      headers: { ...tus, "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" },
      body: data,
    });
    expect(done.status).toBe(204);
    expect(getBlob(db, done.headers.get("kiste-blob-sha256") ?? "")?.mime).toBe("image/png");
  });

  test("without a token 401", async () => {
    const { app } = testApp();
    const res = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: { "Tus-Resumable": "1.0.0", "Upload-Length": "1" },
    });
    expect(res.status).toBe(401);
  });
});

describe("roles for files and uploads: floor rule (ADR 0016)", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const tusHeaders = { "Tus-Resumable": "1.0.0" };
  type Who = { headers: Record<string, string> };

  /** Projects A and B, a blob, and actors with a session cookie or token as header. */
  async function setup() {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    const b = (await t.api("POST", "/projects", { name: "B" })).body;
    const sha = await t.upload("present", "text/plain");
    // Referenced in A, so everyone with a role in A may read it (#34).
    await t.api("POST", "/assets", {
      project: a.id,
      name: "Note",
      version: { files: [{ path: "note.txt", sha256: sha, role: "main" }] },
    });
    const session = (u: { cookie: string }): Who => ({
      headers: { Cookie: u.cookie, Origin: TEST_PUBLIC_URL },
    });
    const bearer = (token: string): Who => ({ headers: { Authorization: `Bearer ${token}` } });
    const viewerEverywhere = t.user("vera", { projects: { [a.id]: "viewer", [b.id]: "viewer" } });
    const editorUser = t.user("ed", { projects: { [a.id]: "viewer", [b.id]: "editor" } });
    const actors = {
      none: session(t.user("nora")),
      viewerEverywhere: session(viewerEverywhere),
      viewerToken: bearer(t.token(viewerEverywhere.id).token),
      editor: session(editorUser),
      projectAdmin: session(t.user("pia", { projects: { [a.id]: "project_admin" } })),
      globalAdmin: session(t.user("robin", { isAdmin: true })),
      adminToken: bearer(TEST_TOKEN),
      agentToken: bearer(t.token(t.agent("comfy-bot").id).token),
    };
    const send = (who: Who, path: string, init: RequestInit = {}) =>
      t.app.request(`/api/v1${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), ...who.headers },
      });
    const put = (who: Who, body = "new") =>
      send(who, "/blobs", { method: "PUT", headers: { "Content-Type": "text/plain" }, body });
    const create = (who: Who, length = 5) =>
      send(who, "/uploads", {
        method: "POST",
        headers: {
          ...tusHeaders,
          "Upload-Length": String(length),
          "Upload-Metadata": `filetype ${b64("text/plain")}`,
        },
      });
    const patch = (who: Who, location: string, data: string, offset = 0) =>
      t.app.request(location, {
        method: "PATCH",
        headers: {
          ...tusHeaders,
          ...who.headers,
          "Upload-Offset": String(offset),
          "Content-Type": "application/offset+octet-stream",
        },
        body: data,
      });
    const head = (who: Who, location: string) =>
      t.app.request(location, { method: "HEAD", headers: { ...tusHeaders, ...who.headers } });
    const remove = (who: Who, location: string) =>
      t.app.request(location, { method: "DELETE", headers: { ...tusHeaders, ...who.headers } });
    return { ...t, a, b, sha, actors, editorUser, send, put, create, patch, head, remove };
  }

  /** 403 `insufficient_role` with the required role; HEAD has no body, there the status counts. */
  async function denied(res: Response, required: string) {
    expect(res.status).toBe(403);
    const text = await res.text();
    if (!text) return;
    const body = JSON.parse(text) as { error: { code: string; details: { required: string } } };
    expect(body.error.code).toBe("insufficient_role");
    expect(body.error.details.required).toBe(required);
  }

  test("GET /blobs/{sha256}: from viewer in any project, without any role 403", async () => {
    const s = await setup();
    await denied(await s.send(s.actors.none, `/blobs/${s.sha}`), "viewer");
    for (const [name, who] of Object.entries(s.actors)) {
      if (name === "none") continue;
      const res = await s.send(who, `/blobs/${s.sha}`);
      expect(res.status, name).toBe(200);
      expect(await res.text(), name).toBe("present");
    }
  });

  test("PUT /blobs and tus: from editor in any project; without a role, only viewers and their tokens 403", async () => {
    const s = await setup();
    const blobCount = () =>
      (s.db.$client.prepare("SELECT count(*) AS n FROM blobs").get() as { n: number }).n;
    const before = blobCount();
    for (const name of ["none", "viewerEverywhere", "viewerToken"] as const) {
      await denied(await s.put(s.actors[name]), "editor");
      await denied(await s.create(s.actors[name]), "editor");
    }
    expect(blobCount()).toBe(before);
    expect(readdirSync(join(s.dataDir, "uploads"))).toEqual([]);

    for (const name of [
      "editor",
      "projectAdmin",
      "globalAdmin",
      "adminToken",
      "agentToken",
    ] as const) {
      const who = s.actors[name];
      expect((await s.put(who, `direkt ${name}`)).status, name).toBe(201);
      const created = await s.create(who, name.length);
      expect(created.status, name).toBe(201);
      const done = await s.patch(who, created.headers.get("location") ?? "", name);
      expect(done.status, name).toBe(204);
      expect(done.headers.get("kiste-blob-sha256"), name).toBe(sha256(name));
    }
  });

  test("tus without the editor role: HEAD, PATCH and DELETE on someone else's upload 403", async () => {
    const s = await setup();
    const created = await s.create(s.actors.editor);
    const location = created.headers.get("location") ?? "";
    for (const name of ["none", "viewerEverywhere", "viewerToken"] as const) {
      const who = s.actors[name];
      await denied(await s.head(who, location), "editor");
      await denied(await s.patch(who, location, "hello"), "editor");
      await denied(await s.remove(who, location), "editor");
    }
    // The upload is untouched.
    const head = await s.head(s.actors.editor, location);
    expect([head.status, head.headers.get("upload-offset")]).toEqual([200, "0"]);
  });

  test("tus: role withdrawn after creating, the next PATCH 403; with the role it continues", async () => {
    const s = await setup();
    const ed = s.actors.editor;
    const created = await s.create(ed, 10);
    const location = created.headers.get("location") ?? "";
    expect((await s.patch(ed, location, "hello")).status).toBe(204);

    s.join(s.editorUser.id, s.b.id, "viewer");
    await denied(await s.patch(ed, location, "world", 5), "editor");
    await denied(await s.head(ed, location), "editor");

    s.join(s.editorUser.id, s.b.id, "editor");
    expect((await s.head(ed, location)).headers.get("upload-offset")).toBe("5");
    const done = await s.patch(ed, location, "world", 5);
    expect([done.status, done.headers.get("kiste-blob-sha256")]).toEqual([
      204,
      sha256("helloworld"),
    ]);
  });

  test("tus: two creations give different IDs of 32 hex characters (@tus/server without namingFunction)", async () => {
    const s = await setup();
    const uploadIds: string[] = [];
    for (const _ of [1, 2]) {
      const location = (await s.create(s.actors.editor)).headers.get("location") ?? "";
      uploadIds.push(location.replace(/^\/api\/v1\/uploads\//, ""));
    }
    for (const id of uploadIds) expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(uploadIds[0]).not.toBe(uploadIds[1]);
  });

  test("tus uploads are bound to their creator: another editor with the ID gets 404 on HEAD (S-08)", async () => {
    const s = await setup();
    const created = await s.create(s.actors.editor);
    const location = created.headers.get("location") ?? "";
    const other = await s.head(s.actors.projectAdmin, location);
    expect(other.status).toBe(404);
    expect(other.headers.get("upload-length")).toBeNull();
    const own = await s.head(s.actors.editor, location);
    expect(own.status).toBe(200);
    expect(own.headers.get("upload-length")).toBe("5");
  });
});

describe("tus uploads belong to their creator (S-08)", () => {
  const tusHeaders = { "Tus-Resumable": "1.0.0" };
  const b64 = (s: string) => Buffer.from(s).toString("base64");

  function setup(options: Parameters<typeof testApp>[0] = {}) {
    const t = testApp(options);
    const owner = { Authorization: `Bearer ${TEST_TOKEN}` };
    const send = (headers: Record<string, string>, path: string, init: RequestInit = {}) =>
      t.app.request(path, {
        ...init,
        headers: { ...tusHeaders, ...(init.headers as Record<string, string>), ...headers },
      });
    const create = (headers: Record<string, string>, extra: Record<string, string> = {}) =>
      send(headers, "/api/v1/uploads", {
        method: "POST",
        headers: {
          "Upload-Length": "5",
          "Upload-Metadata": `filetype ${b64("text/plain")}`,
          ...extra,
        },
      });
    return { ...t, owner, send, create };
  }

  test("a second actor gets 404 on HEAD, PATCH and DELETE; the creator continues; GET is 405", async () => {
    const t = setup();
    await t.api("POST", "/projects", { name: "Moonbase" });
    const other = {
      Authorization: `Bearer ${t.token(t.agent("comfy-bot").id).token}`,
    };
    const created = await t.create(t.owner, {
      // A client cannot claim someone else's upload through the metadata.
      "Upload-Metadata": `filetype ${b64("text/plain")},kisteOwner ${b64("token::")}`,
    });
    expect(created.status).toBe(201);
    const location = created.headers.get("location") ?? "";
    expect(created.headers.get("access-control-allow-origin")).toBeNull();

    const patch = (headers: Record<string, string>, body: string) =>
      t.send(headers, location, {
        method: "PATCH",
        headers: { "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" },
        body,
      });
    expect((await t.send(other, location, { method: "HEAD" })).status).toBe(404);
    expect((await patch(other, "evil!")).status).toBe(404);
    expect((await t.send(other, location, { method: "DELETE" })).status).toBe(404);
    expect((await t.send(other, location)).status).toBe(405);
    expect((await t.send(t.owner, location)).status).toBe(405);
    expect((await t.send(t.owner, "/api/v1/uploads")).status).toBe(405);
    // An ID that is not one (path traversal, other form) is unknown, not an error.
    expect((await t.send(t.owner, "/api/v1/uploads/..%2Fkiste", { method: "HEAD" })).status).toBe(
      404,
    );

    const head = await t.send(t.owner, location, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("upload-offset")).toBe("0");
    const done = await patch(t.owner, "hello");
    expect(done.status).toBe(204);
    expect(done.headers.get("kiste-blob-sha256")).toBe(sha256("hello"));
  });

  test("KISTE_MAX_UPLOAD_BYTES: refused at creation and while streaming (deferred length)", async () => {
    const t = setup({ maxUploadBytes: 10 });
    expect((await t.create(t.owner, { "Upload-Length": "11" })).status).toBe(413);
    expect((await t.create(t.owner, { "Upload-Length": "10" })).status).toBe(201);

    const deferred = await t.send(t.owner, "/api/v1/uploads", {
      method: "POST",
      headers: { "Upload-Defer-Length": "1" },
    });
    expect(deferred.status).toBe(201);
    const location = deferred.headers.get("location") ?? "";
    const tooMuch = await t.send(t.owner, location, {
      method: "PATCH",
      headers: { "Upload-Offset": "0", "Content-Type": "application/offset+octet-stream" },
      body: "x".repeat(11),
    });
    expect(tooMuch.status).toBe(413);
  });
});
