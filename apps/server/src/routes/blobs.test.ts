import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { getBlob } from "@kiste/core/db";
import { describe, expect, test, vi } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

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
