// Ende-zu-Ende über echtes HTTP: Server starten und den Kern mit dem generierten Client durchspielen.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { createKisteClient, unwrap } from "@kiste/api";
import { afterAll, beforeAll, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "./testing.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../packages/core/test/fixtures/${name}`, import.meta.url));
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

let server: ReturnType<typeof serve>;
let baseUrl: string;
const { app, worker } = testApp();

beforeAll(async () => {
  worker.start();
  server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await worker.stop();
  await new Promise((resolve) => server.close(resolve));
});

async function waitFor<T>(check: () => Promise<T | undefined>, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const result = await check();
    if (result !== undefined) return result;
    if (Date.now() - start > timeoutMs) throw new Error("Zeitlimit beim Warten");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("Kern Ende-zu-Ende: Projekt, Upload, Versionen, Tags, Suche, Thumbnail, Download", {
  timeout: 60_000,
}, async () => {
  const kiste = createKisteClient({ baseUrl, token: TEST_TOKEN });
  const { api } = kiste;

  expect(unwrap(await api.GET("/health")).status).toBe("ok");
  const unauthorized = await createKisteClient({ baseUrl }).api.GET("/projects", {
    params: { query: {} },
  });
  expect(unauthorized.response.status).toBe(401);

  // Projekt und Asset mit erster Version aus einem ComfyUI-Bild
  const project = unwrap(await api.POST("/projects", { body: { name: "Space Boys" } }));
  const png = fixture("comfyui.png");
  const asset = unwrap(
    await api.POST("/assets", { body: { project: project.slug, name: "Rumpf-Konzept" } }),
  );
  const v1 = await kiste.uploadVersion(
    asset.id,
    [{ path: "konzept.png", data: new Blob([png], { type: "image/png" }) }],
    {
      provenance: { tool: "comfyui" },
    },
  );
  expect(v1.number).toBe(1);

  // Zweite Version: gleiches Bild (ein Blob) plus eine große Zusatzdatei, die per tus in Abschnitten hochgeht
  const big = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 13) % 256);
  const v2 = await kiste.uploadVersion(
    asset.id,
    [
      { path: "konzept.png", data: new Blob([png], { type: "image/png" }) },
      { path: "skizzen/gross.bin", data: new Blob([big]) },
    ],
    { note: "mit Skizzen" },
    { directLimit: 1024 * 1024, chunkSize: 512 * 1024 },
  );
  expect(v2.number).toBe(2);
  expect(v2.files.map((f) => [f.path, f.sha256])).toEqual([
    ["konzept.png", sha256(png)],
    ["skizzen/gross.bin", sha256(big)],
  ]);

  // Tags setzen
  const tagged = unwrap(
    await api.PUT("/assets/{id}/tags", {
      params: { path: { id: asset.id } },
      body: { tags: ["Stil/LowPoly", "schiff"] },
    }),
  );
  expect(tagged.tags).toEqual(["schiff", "stil/lowpoly"]);

  // Suche nach einem Wort aus dem ComfyUI-Prompt (kommt über den Metadaten-Job)
  const hits = await waitFor(async () => {
    const result = unwrap(
      await api.GET("/search", { params: { query: { q: "spaceship", tag: "stil" } } }),
    );
    return result.items.length > 0 ? result.items : undefined;
  });
  expect(hits.map((a) => a.ref)).toEqual(["space-boys/rumpf-konzept"]);
  expect(hits[0]?.highlights?.prompt).toContain("<mark>spaceship</mark>");

  // Thumbnail der aktuellen Version abrufen
  const renditions = await waitFor(async () => {
    const r = unwrap(
      await api.GET("/assets/{id}/versions/{n}/renditions", {
        params: { path: { id: asset.id, n: 2 } },
      }),
    );
    return r.status === "done" ? r : undefined;
  });
  const thumb = renditions.items.find((r) => r.kind === "thumb-256");
  expect(thumb?.mime).toBe("image/webp");
  const thumbBytes = new Uint8Array(
    await (await kiste.downloadBlob(thumb?.sha256 ?? "")).arrayBuffer(),
  );
  expect(new TextDecoder().decode(thumbBytes.slice(8, 12))).toBe("WEBP");

  // Dateien herunterladen und Hash prüfen, auch mit Range
  const downloaded = new Uint8Array(
    await (await kiste.downloadFile(asset.id, 2, "skizzen/gross.bin")).arrayBuffer(),
  );
  expect(sha256(downloaded)).toBe(sha256(big));
  const part = await kiste.downloadBlob(sha256(big), "bytes=100-199");
  expect(part.status).toBe(206);
  expect(new Uint8Array(await part.arrayBuffer())).toEqual(big.slice(100, 200));

  // Metadaten der Version stammen aus dem Bild
  const version = unwrap(
    await api.GET("/assets/{id}/versions/{n}", { params: { path: { id: asset.id, n: 2 } } }),
  );
  expect(version.metadata).toMatchObject({ auto: { image: { width: 64, height: 48 } } });
});
