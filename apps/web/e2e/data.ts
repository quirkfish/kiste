// Testdaten über die API, wie ein Agent oder die CLI sie anlegen würde (Bearer-Token des Test-Servers).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createKisteClient, unwrap } from "@kiste/api";
import { expect, type Page } from "@playwright/test";
import { ADMIN_TOKEN } from "./fixtures.ts";

/** Zugangsdaten des ersten Admins nur für den Wegwerf-Server eines Tests. */
export const ADMIN = { name: "E2E Admin", handle: "e2e-admin", password: "e2e-password-1234" };

/**
 * ComfyUI-Bild aus den Core-Tests. Der Prompt in seinen Metadaten („lowpoly spaceship hull, orange paint,
 * studio light“) landet per Job in der Suche; Thumbnails entstehen ebenfalls per Job.
 */
export const COMFY_PNG = readFileSync(
  fileURLToPath(new URL("../../../packages/core/test/fixtures/comfyui.png", import.meta.url)),
);

/** Richtet den ersten Admin per API ein; die Antwort setzt das Session-Cookie im Browser der Seite. */
export async function setupAdmin(page: Page) {
  const res = await page.request.post("/api/v1/setup", {
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
    data: ADMIN,
  });
  expect(res.status()).toBe(201);
}

export function seed(baseUrl: string) {
  const client = createKisteClient({ baseUrl, token: ADMIN_TOKEN });

  async function createAsset(
    project: string,
    name: string,
    file: { path: string; data: Blob },
    tags: string[] = [],
  ) {
    const blob = await client.uploadBlob(file.data);
    const asset = unwrap(
      await client.api.POST("/assets", {
        body: {
          project,
          name,
          version: { files: [{ path: file.path, sha256: blob.sha256, role: "main" }] },
        },
      }),
    );
    if (tags.length > 0) {
      await client.api.PUT("/assets/{id}/tags", {
        params: { path: { id: asset.id } },
        body: { tags },
      });
    }
    return asset;
  }

  return {
    client,
    /** Asset mit einer beliebigen Hauptdatei; der Asset-Typ folgt aus ihrem MIME-Typ (`file.data.type`). */
    createFile: createAsset,
    async createProject(name: string) {
      return unwrap(await client.api.POST("/projects", { body: { name } }));
    },
    /** Bild mit ComfyUI-Metadaten: nach den Jobs mit Thumbnail und durchsuchbarem Prompt. */
    createImage: (project: string, name: string, tags?: string[]) =>
      createAsset(
        project,
        name,
        { path: `${name.toLowerCase()}.png`, data: new Blob([COMFY_PNG], { type: "image/png" }) },
        tags,
      ),
    /** Weitere Version eines Assets (wird zur aktuellen): dasselbe ComfyUI-Bild unter anderem Dateinamen. */
    addImageVersion: (assetId: string, path: string, note: string) =>
      client.uploadVersion(
        assetId,
        [{ path, data: new Blob([COMFY_PNG], { type: "image/png" }) }],
        { note },
      ),
    createNote: (project: string, name: string, tags?: string[]) =>
      createAsset(
        project,
        name,
        { path: `${name.toLowerCase()}.txt`, data: new Blob(["Notiz"], { type: "text/plain" }) },
        tags,
      ),
    /** Treffer der Suche (`GET /search`), z. B. um auf die Hintergrund-Jobs zu warten. */
    async search(query: Record<string, string>) {
      return unwrap(await client.api.GET("/search", { params: { query } })).items;
    },
  };
}
