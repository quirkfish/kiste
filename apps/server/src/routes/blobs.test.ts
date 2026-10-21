import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { getBlob } from "@kiste/core/db";
import { describe, expect, test, vi } from "vitest";
import { TEST_PUBLIC_URL, TEST_TOKEN, testApp } from "../testing.ts";

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const auth = { Authorization: `Bearer ${TEST_TOKEN}` };

describe("PUT /blobs", () => {
  test("gleiche Datei zweimal → ein Blob", async () => {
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

  test("der MIME-Typ wird normalisiert gespeichert und ausgeliefert: ohne Parameter, klein geschrieben", async () => {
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

    // Ohne brauchbaren Typ bleibt nur der allgemeine.
    expect(((await (await put(undefined, "ohne")).json()) as { mime: string }).mime).toBe(
      "application/octet-stream",
    );
    expect(((await (await put("kein mime", "kaputt")).json()) as { mime: string }).mime).toBe(
      "application/octet-stream",
    );
  });

  test("If-None-Match mit bekanntem Hash spart den Upload", async () => {
    const { app, upload } = testApp();
    const sha = await upload("schon da");
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "If-None-Match": `"${sha}"` },
      body: "würde nicht gelesen",
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sha256: string }).sha256).toBe(sha);
  });

  test("eine JSON-Datei über 2 MB ist kein JSON-Body", async () => {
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

  test("über 50 MB → 413", async () => {
    const { app } = testApp();
    const res = await app.request("/api/v1/blobs", {
      method: "PUT",
      headers: { ...auth, "Content-Length": String(51 * 1024 * 1024) },
      body: "x",
    });
    expect(res.status).toBe(413);
  });
});

describe("tus-Upload unter /uploads", () => {
  const tus = { ...auth, "Tus-Resumable": "1.0.0" };
  const b64 = (s: string) => Buffer.from(s).toString("base64");

  test("lässt sich nach Abbruch fortsetzen und landet als Blob im Speicher", async () => {
    const { app, db, blobs, dataDir } = testApp();
    const data = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) % 256);
    const half = 1024 * 1024 + 17;

    const created = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: {
        ...tus,
        "Upload-Length": String(data.length),
        "Upload-Metadata": `filename ${b64("bild.png")},filetype ${b64("image/png")}`,
      },
    });
    expect(created.status).toBe(201);
    const location = created.headers.get("location") ?? "";
    expect(location).toMatch(/^\/api\/v1\/uploads\/.+/);

    // Die Verbindung bricht ab, nachdem der Server den ersten Abschnitt abgenommen hat: `pull()` kommt erst wieder dran,
    // wenn der Leser ihn verbraucht hat, und wartet hier zusätzlich, bis davon etwas auf der Platte liegt. Ein Timer
    // bräche auch ab, bevor der Server etwas geschrieben hat; ein sofortiger Abbruch verwirft den Abschnitt im Puffer.
    // Die Teildatei liegt dort, wo `FileStore` sie anlegt; schon jetzt, leer. Fehlt sie (anderes Dateilayout), soll der
    // Test das sagen, statt still nur zu warten.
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
          return controller.error(new Error("Verbindung weg"));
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
      // Der Abbruch darf den Request scheitern lassen; entscheidend ist der Offset danach.
    }
    // Der Abbruch kam, nachdem Bytes in der Teildatei lagen, nicht nach Ablauf der Wartezeit.
    expect(wroteBytes).toBe(true);

    // Wie viel vom Abschnitt der Server behalten hat, entscheidet er: Es ist etwas da, aber nicht unbedingt alles.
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
    // Die unfertige Datei ist aufgeräumt.
    expect(readdirSync(join(dataDir, "uploads")).filter((f) => !f.endsWith(".json"))).toEqual([]);
  });

  test("der MIME-Typ aus `filetype` wird normalisiert gespeichert", async () => {
    const { app, db } = testApp();
    const data = new TextEncoder().encode("klein");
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

  test("ohne Token 401", async () => {
    const { app } = testApp();
    const res = await app.request("/api/v1/uploads", {
      method: "POST",
      headers: { "Tus-Resumable": "1.0.0", "Upload-Length": "1" },
    });
    expect(res.status).toBe(401);
  });
});

describe("Rollen für Dateien und Uploads: Boden-Regel (ADR 0016, #178)", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const tusHeaders = { "Tus-Resumable": "1.0.0" };
  type Who = { headers: Record<string, string> };

  /** Projekte A und B, ein Blob, und Akteure mit Session-Cookie oder Token als Header. */
  async function setup() {
    const t = testApp();
    const a = (await t.api("POST", "/projects", { name: "A" })).body;
    const b = (await t.api("POST", "/projects", { name: "B" })).body;
    const sha = await t.upload("vorhanden", "text/plain");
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
      globalAdmin: session(t.user("rainer", { isAdmin: true })),
      adminToken: bearer(TEST_TOKEN),
      agentToken: bearer(t.token(t.agent("comfy-bot").id).token),
    };
    const send = (who: Who, path: string, init: RequestInit = {}) =>
      t.app.request(`/api/v1${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), ...who.headers },
      });
    const put = (who: Who, body = "neu") =>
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

  /** 403 `insufficient_role` mit der nötigen Rolle; HEAD hat keinen Body, dort zählt der Status. */
  async function denied(res: Response, required: string) {
    expect(res.status).toBe(403);
    const text = await res.text();
    if (!text) return;
    const body = JSON.parse(text) as { error: { code: string; details: { required: string } } };
    expect(body.error.code).toBe("insufficient_role");
    expect(body.error.details.required).toBe(required);
  }

  test("GET /blobs/{sha256}: ab Betrachter in irgendeinem Projekt, ohne jede Rolle 403", async () => {
    const s = await setup();
    await denied(await s.send(s.actors.none, `/blobs/${s.sha}`), "viewer");
    for (const [name, who] of Object.entries(s.actors)) {
      if (name === "none") continue;
      const res = await s.send(who, `/blobs/${s.sha}`);
      expect(res.status, name).toBe(200);
      expect(await res.text(), name).toBe("vorhanden");
    }
  });

  test("PUT /blobs und tus: ab Bearbeiter in irgendeinem Projekt; ohne Rolle, nur Betrachter und deren Token 403", async () => {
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

  test("tus ohne Bearbeiter-Rolle: HEAD, PATCH und DELETE auf einen fremden Upload 403", async () => {
    const s = await setup();
    const created = await s.create(s.actors.editor);
    const location = created.headers.get("location") ?? "";
    for (const name of ["none", "viewerEverywhere", "viewerToken"] as const) {
      const who = s.actors[name];
      await denied(await s.head(who, location), "editor");
      await denied(await s.patch(who, location, "hallo"), "editor");
      await denied(await s.remove(who, location), "editor");
    }
    // Der Upload ist unberührt.
    const head = await s.head(s.actors.editor, location);
    expect([head.status, head.headers.get("upload-offset")]).toEqual([200, "0"]);
  });

  test("tus: Rolle nach dem Anlegen entzogen, das nächste PATCH 403; mit Rolle geht es weiter", async () => {
    const s = await setup();
    const ed = s.actors.editor;
    const created = await s.create(ed, 10);
    const location = created.headers.get("location") ?? "";
    expect((await s.patch(ed, location, "hallo")).status).toBe(204);

    s.join(s.editorUser.id, s.b.id, "viewer");
    await denied(await s.patch(ed, location, "welt!", 5), "editor");
    await denied(await s.head(ed, location), "editor");

    s.join(s.editorUser.id, s.b.id, "editor");
    expect((await s.head(ed, location)).headers.get("upload-offset")).toBe("5");
    const done = await s.patch(ed, location, "welt!", 5);
    expect([done.status, done.headers.get("kiste-blob-sha256")]).toEqual([
      204,
      sha256("hallowelt!"),
    ]);
  });

  test("tus: zwei Anlagen ergeben verschiedene IDs aus 32 Hex-Zeichen (@tus/server ohne namingFunction)", async () => {
    const s = await setup();
    const uploadIds: string[] = [];
    for (const _ of [1, 2]) {
      const location = (await s.create(s.actors.editor)).headers.get("location") ?? "";
      uploadIds.push(location.replace(/^\/api\/v1\/uploads\//, ""));
    }
    for (const id of uploadIds) expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(uploadIds[0]).not.toBe(uploadIds[1]);
  });

  test("bekannte Lücke (#109): tus-Uploads sind nicht an den Akteur gebunden; ein anderer Bearbeiter mit der ID bekommt bei HEAD 200", async () => {
    const s = await setup();
    const created = await s.create(s.actors.editor);
    const location = created.headers.get("location") ?? "";
    // Ist-Zustand, kein Soll: Wer die 128-Bit-Kennung kennt und irgendwo Bearbeiter ist, erreicht den Upload.
    const other = await s.head(s.actors.projectAdmin, location);
    expect(other.status).toBe(200);
    expect(other.headers.get("upload-length")).toBe("5");
  });
});
