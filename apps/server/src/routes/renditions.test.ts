import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#08f" } })
    .png()
    .toBuffer()
    .then((b) => new Uint8Array(b));

describe("Renditions", () => {
  test("nach dem Upload eines Bildes liegen beide Thumbnails innerhalb weniger Sekunden vor", async () => {
    const { app, api, upload, worker } = testApp();
    worker.start();
    try {
      await api("POST", "/projects", { name: "P" });
      const sha = await upload(await png(1600, 900), "image/png");
      const { body: asset } = await api("POST", "/assets", {
        project: "p",
        name: "Bild",
        version: { files: [{ path: "bild.png", sha256: sha, role: "main" }] },
      });

      const started = Date.now();
      let body = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
      while (body.status === "pending" && Date.now() - started < 5000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        body = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
      }

      expect(body.status).toBe("done");
      expect(body.items.map((r: { kind: string }) => r.kind)).toEqual(["thumb-1024", "thumb-256"]);
      const thumb = await app.request(`/api/v1/blobs/${body.items[1].sha256}`, {
        headers: { Authorization: `Bearer ${TEST_TOKEN}` },
      });
      expect(thumb.headers.get("content-type")).toBe("image/webp");
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await worker.stop();
    }
  });

  test("mitgelieferte Thumbnails bleiben; Neu-Erzeugen ersetzt nur erzeugte", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(400, 300), "image/png");
    const own = await upload(await png(10, 10), "image/webp");

    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Bild",
      version: {
        files: [{ path: "bild.png", sha256: sha, role: "main" }],
        renditions: [{ kind: "thumb-256", sha256: own }],
      },
    });
    await drain();

    const regenerated = await api("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`);
    expect(regenerated.status).toBe(202);
    expect(regenerated.body.status).toBe("pending");
    expect(regenerated.body.items.map((r: { kind: string }) => r.kind)).toEqual(["thumb-256"]);
    await drain();

    const { body } = await api("GET", `/assets/${asset.id}/versions/1/renditions`);
    expect(body.status).toBe("done");
    expect(body.items.map((r: { kind: string; source: string }) => [r.kind, r.source])).toEqual([
      ["thumb-1024", "generated"],
      ["thumb-256", "uploaded"],
    ]);
    expect(body.items[1].sha256).toBe(own);
  });

  test("keine Bilder → status none; unbekannte Rendition-Blobs → 422", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const txt = await upload("hallo", "text/plain");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Text",
      version: { files: [{ path: "a.txt", sha256: txt, role: "main" }] },
    });
    await drain();
    expect((await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body).toEqual({
      status: "none",
      items: [],
    });

    const bad = await api("POST", `/assets/${asset.id}/versions`, {
      files: [{ path: "a.txt", sha256: txt, role: "main" }],
      renditions: [{ kind: "thumb-256", sha256: "a".repeat(64) }],
    });
    expect(bad.status).toBe(422);
  });

  test("gescheiterte Erzeugung: Fehler als Code mit Parametern, kein Satz", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const broken = await upload("kein bild", "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Kaputt",
      version: { files: [{ path: "kaputt.png", sha256: broken, role: "main" }] },
    });
    await drain(); // Backoff 0: alle Versuche sofort
    expect((await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body).toEqual({
      status: "failed",
      error: { code: "job_failed", params: { detail: expect.any(String) } },
      items: [],
    });
  });

  test("Datei fehlt im Speicher: Hinweis und Fehler als `blob_missing`, ohne deutschen Satz", async () => {
    const { api, upload, drain, blobs } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(20, 20), "image/png");
    await blobs.delete(sha); // die Zeile in `blobs` bleibt, die Datei ist weg
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Weg",
      version: { files: [{ path: "weg.png", sha256: sha, role: "main" }] },
    });
    await drain();
    const renditions = (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    const version = (await api("GET", `/assets/${asset.id}/versions/1`)).body;
    expect(renditions.error).toEqual({ code: "blob_missing" });
    expect(version.metadata.auto).toEqual({ warnings: [{ code: "blob_missing" }] });
    expect(JSON.stringify([renditions, version.metadata])).not.toMatch(/nicht gefunden|fehlt/);
  });

  test("nachträglich angehängt: Audio bekommt ein `thumb-256`, ein zweiter Lauf ändert nichts (ADR 0022)", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const wav = await upload(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]), "audio/wav");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Ton",
      version: { files: [{ path: "ton.wav", sha256: wav, role: "main" }] },
    });
    await drain();
    const list = () => api("GET", `/assets/${asset.id}/versions/1/renditions`);
    // Der Server erzeugt aus Audio nichts: ohne diese Route bleibt die Kachel für immer ein Typ-Symbol.
    expect((await list()).body).toMatchObject({ status: "none", items: [] });

    const welle = await upload(await png(256, 64), "image/png");
    const added = await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
      kind: "thumb-256",
      sha256: welle,
    });
    expect(added.status).toBe(201);
    expect(added.body.items).toEqual([
      {
        kind: "thumb-256",
        sha256: welle,
        source: "uploaded",
        size: expect.any(Number),
        mime: "image/png",
      },
    ]);

    // Zweiter Lauf: Die Art gibt es schon, also 200 und unverändert — ein Nachtrag darf wiederholbar sein.
    const zweiter = await upload(await png(256, 32), "image/png");
    const again = await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
      kind: "thumb-256",
      sha256: zweiter,
    });
    expect(again.status).toBe(200);
    expect(again.body.items.map((r: { sha256: string }) => r.sha256)).toEqual([welle]);

    // Unbekannter Blob und unbekannte Version werden abgewiesen.
    expect(
      (
        await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
          kind: "peaks",
          sha256: "f".repeat(64),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await api("POST", `/assets/${asset.id}/versions/9/renditions`, {
          kind: "thumb-1024",
          sha256: welle,
        })
      ).status,
    ).toBe(404);
  });
});
