import sharp from "sharp";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#08f" } })
    .png()
    .toBuffer()
    .then((b) => new Uint8Array(b));

describe("Renditions", () => {
  test("after uploading an image both thumbnails are there within a few seconds", async () => {
    const { app, api, upload, worker } = testApp();
    worker.start();
    try {
      await api("POST", "/projects", { name: "P" });
      const sha = await upload(await png(1600, 900), "image/png");
      const { body: asset } = await api("POST", "/assets", {
        project: "p",
        name: "Image",
        version: { files: [{ path: "image.png", sha256: sha, role: "main" }] },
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

  test("supplied thumbnails stay; regenerating only replaces generated ones", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(400, 300), "image/png");
    const own = await upload(await png(10, 10), "image/webp");

    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Image",
      version: {
        files: [{ path: "image.png", sha256: sha, role: "main" }],
        renditions: [{ kind: "thumb-256", sha256: own }],
      },
    });
    await drain();

    const regenerated = await api("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`);
    expect(regenerated.status).toBe(202);
    expect(regenerated.body.status).toBe("pending");
    // The generated rows stay until the job replaces them in place (#23).
    expect(regenerated.body.items.map((r: { kind: string }) => r.kind)).toEqual([
      "thumb-1024",
      "thumb-256",
    ]);
    await drain();

    const { body } = await api("GET", `/assets/${asset.id}/versions/1/renditions`);
    expect(body.status).toBe("done");
    expect(body.items.map((r: { kind: string; source: string }) => [r.kind, r.source])).toEqual([
      ["thumb-1024", "generated"],
      ["thumb-256", "uploaded"],
    ]);
    expect(body.items[1].sha256).toBe(own);
  });

  test("#23: nobody can swap the thumbnails of an approved version; every rendition change is audited", async () => {
    const { api, upload, drain, user } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(400, 300), "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Image",
      version: { files: [{ path: "image.png", sha256: sha, role: "main" }] },
    });
    await drain();
    expect(
      (await api("POST", `/assets/${asset.id}/versions/1/status`, { status: "approved" })).status,
    ).toBe(200);
    const thumbs = async () =>
      (await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body.items.map(
        (r: { kind: string; sha256: string; source: string }) => [r.kind, r.sha256, r.source],
      );
    const searchThumb = async () =>
      (await api("GET", "/search")).body.items.find((a: { id: string }) => a.id === asset.id)
        ?.thumbnailSha256;
    const before = await thumbs();
    const beforeSearch = await searchThumb();
    expect(beforeSearch).toBeTruthy();

    // The proof: regenerate, then supply both thumbnails before the job runs, then let the job run. A human editor,
    // since an agent may not touch the renditions of a judged version at all (see the next test).
    const bot = user("ed", { projects: { p: "editor" } });
    const lure = await upload(await png(16, 16), "image/png", bot);
    expect(
      (await bot.request("POST", `/assets/${asset.id}/versions/1/renditions/regenerate`)).status,
    ).toBe(202);
    for (const kind of ["thumb-256", "thumb-1024"]) {
      const res = await bot.request("POST", `/assets/${asset.id}/versions/1/renditions`, {
        kind,
        sha256: lure,
      });
      expect([kind, res.status, res.body.error?.code]).toEqual([kind, 409, "rendition_generated"]);
    }
    await drain();

    expect(await thumbs()).toEqual(before);
    expect(await searchThumb()).toBe(beforeSearch);
    const audit = (await api("GET", `/audit?project=p`)).body.items.map(
      (i: { action: string }) => i.action,
    );
    expect(audit).toContain("version.renditions_regenerated");

    // Other kinds can still be attached, and that is in the audit log as well.
    const preview = await upload("glTF", "model/gltf-binary", bot);
    expect(
      (
        await bot.request("POST", `/assets/${asset.id}/versions/1/renditions`, {
          kind: "preview-glb",
          sha256: preview,
        })
      ).status,
    ).toBe(201);
    const after = (await api("GET", `/audit?project=p`)).body.items.map(
      (i: { action: string }) => i.action,
    );
    expect(after).toContain("version.rendition_added");
  });

  test("#23 follow-up: an agent changes no renditions, note or metadata of a judged version; humans may", async () => {
    const { api, upload, agent, token, user } = testApp();
    await api("POST", "/projects", { name: "P" });
    const bot = token(agent("comfy-bot").id);
    const ed = user("ed", { projects: { p: "editor" } });
    const wav = await upload("RIFF", "audio/wav", bot);
    const thumb = await upload(await png(16, 16), "image/png", bot);
    const { body: asset } = await bot.request("POST", "/assets", {
      project: "p",
      name: "Tone",
      version: { files: [{ path: "tone.wav", sha256: wav, role: "main" }] },
    });
    const version = `/assets/${asset.id}/versions/1`;
    const attempts = () => [
      bot.request("POST", `${version}/renditions`, { kind: "thumb-256", sha256: thumb }),
      bot.request("POST", `${version}/renditions/regenerate`),
      bot.request("PATCH", version, { note: "better" }),
      bot.request("PATCH", version, { metadata: { bpm: 120 } }),
    ];
    for (const status of ["approved", "rejected"]) {
      await api("POST", `${version}/status`, { status });
      for (const res of await Promise.all(attempts())) {
        expect([status, res.status, res.body.error?.code]).toEqual([
          status,
          403,
          "agent_verdict_locked",
        ]);
      }
    }
    // Humans still may (ed uploads the same bytes himself: the agent's fresh blob is not his to attach, #34); and
    // before a verdict the agent may too.
    expect(await upload(await png(16, 16), "image/png", ed)).toBe(thumb);
    expect((await ed.request("PATCH", version, { note: "by ed" })).status).toBe(200);
    expect(
      (await ed.request("POST", `${version}/renditions`, { kind: "thumb-256", sha256: thumb }))
        .status,
    ).toBe(201);
    await api("POST", `${version}/status`, { status: "review" });
    expect((await bot.request("PATCH", version, { note: "again" })).status).toBe(200);
  });

  test("a supplied thumbnail for audio stays possible (the server makes none)", async () => {
    const { api, upload } = testApp();
    await api("POST", "/projects", { name: "P" });
    const wav = await upload("RIFF", "audio/wav");
    const thumb = await upload(await png(16, 16), "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Tone",
      version: { files: [{ path: "tone.wav", sha256: wav, role: "main" }] },
    });
    const res = await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
      kind: "thumb-256",
      sha256: thumb,
    });
    expect(res.status).toBe(201);
  });

  test("no images → status none; unknown rendition blobs → 422", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const txt = await upload("hello", "text/plain");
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

  test("failed generation: error as a code with parameters, not a sentence", async () => {
    const { api, upload, drain } = testApp();
    await api("POST", "/projects", { name: "P" });
    const broken = await upload("not an image", "image/png");
    const { body: asset } = await api("POST", "/assets", {
      project: "p",
      name: "Kaputt",
      version: { files: [{ path: "broken.png", sha256: broken, role: "main" }] },
    });
    await drain(); // backoff 0: all attempts right away
    expect((await api("GET", `/assets/${asset.id}/versions/1/renditions`)).body).toEqual({
      status: "failed",
      error: { code: "job_failed", params: { detail: expect.any(String) } },
      items: [],
    });
  });

  test("file missing in the store: notice and error as `blob_missing`, without a sentence", async () => {
    const { api, upload, drain, blobs } = testApp();
    await api("POST", "/projects", { name: "P" });
    const sha = await upload(await png(20, 20), "image/png");
    await blobs.delete(sha); // the row in `blobs` stays, the file is gone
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
    expect(JSON.stringify([renditions, version.metadata])).not.toMatch(/not found|missing from/);
  });

  test("attached later: audio gets a `thumb-256`, a second run changes nothing (ADR 0022)", async () => {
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
    // The server generates nothing from audio: without this route the tile stays a type icon forever.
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

    // Second run: the kind already exists, so 200 and unchanged — attaching later must be repeatable.
    const zweiter = await upload(await png(256, 32), "image/png");
    const again = await api("POST", `/assets/${asset.id}/versions/1/renditions`, {
      kind: "thumb-256",
      sha256: zweiter,
    });
    expect(again.status).toBe(200);
    expect(again.body.items.map((r: { sha256: string }) => r.sha256)).toEqual([welle]);

    // Unknown blob and unknown version are rejected.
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
