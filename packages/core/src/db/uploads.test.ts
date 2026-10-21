import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import {
  claimUploadIntent,
  createAgent,
  createApiToken,
  createAsset,
  createCandidateSet,
  createProject,
  createUploadIntent,
  type Db,
  getUploadIntent,
  issuerConsistent,
  moveAsset,
  openDb,
  type RenditionInput,
  registerBlob,
  UPLOAD_INTENT_TTL_MS,
  uploadTargetProject,
} from "./index.ts";

let db: Db;
let project: string;
let other: string;
beforeEach(() => {
  db = openDb(join(mkdtempSync(join(tmpdir(), "kiste-uploads-")), "data"));
  project = createProject(db, { name: "Space Boys" }).id;
  other = createProject(db, { name: "Andere" }).id;
});

const issuer = { issuerKind: "admin" as const, issuedBy: null, tokenId: null };

describe("Upload-Absichten anlegen", () => {
  test("speichert Ziel, Angaben und Aussteller; gilt eine Stunde", () => {
    const now = new Date("2026-10-19T12:00:00Z");
    const thumb = "e".repeat(64);
    registerBlob(db, { sha256: thumb, size: 1, mime: "image/webp" });
    const intent = createUploadIntent(
      db,
      {
        target: { kind: "asset", project: "space-boys", name: "Rumpf", type: "image" },
        path: "skizzen/rumpf.png",
        mime: "image/png",
        note: "Notiz",
        metadata: { stil: "lowpoly" },
        provenance: { seed: 1 },
        renditions: [{ kind: "thumb-256", sha256: thumb }],
        ...issuer,
      },
      undefined,
      now,
    );
    expect(intent).toMatchObject({
      target: { kind: "asset", projectId: project, name: "Rumpf", type: "image" },
      path: "skizzen/rumpf.png",
      mime: "image/png",
      note: "Notiz",
      metadata: { stil: "lowpoly" },
      provenance: { seed: 1 },
      renditions: [{ kind: "thumb-256", sha256: thumb }],
      issuerKind: "admin",
      issuedBy: null,
      tokenId: null,
      usedAt: null,
    });
    expect(intent.expiresAt.getTime() - now.getTime()).toBe(UPLOAD_INTENT_TTL_MS);
    expect(UPLOAD_INTENT_TTL_MS).toBe(60 * 60 * 1000);
    expect(getUploadIntent(db, intent.id)).toEqual(intent);
  });

  test("unbekanntes Ziel oder eines außerhalb der erlaubten Projekte gilt als nicht gefunden", () => {
    const foreign = createAsset(db, { project: other, name: "Fremd" });
    const set = createCandidateSet(db, { project: other, name: "Lauf" });
    const create = (target: Parameters<typeof createUploadIntent>[1]["target"]) => () =>
      createUploadIntent(db, { target, path: "a.png", ...issuer }, [project]);
    expect(create({ kind: "version", assetId: foreign.id })).toThrow("Asset nicht gefunden");
    expect(create({ kind: "version", assetId: "x" })).toThrow("Asset nicht gefunden");
    expect(create({ kind: "asset", project: other, name: "X" })).toThrow("Projekt nicht gefunden");
    expect(create({ kind: "candidate", setId: set.id })).toThrow("Kandidaten-Set nicht gefunden");
    // Ohne Beschränkung geht es.
    expect(
      createUploadIntent(db, {
        target: { kind: "candidate", setId: set.id },
        path: "a.png",
        ...issuer,
      }).target,
    ).toEqual({ kind: "candidate", setId: set.id });
  });

  test("ungültiger Pfad, unbekannte Renditions und doppelte Arten sind ungültig", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const target = { kind: "version" as const, assetId: asset.id };
    const thumb = "e".repeat(64);
    registerBlob(db, { sha256: thumb, size: 1, mime: "image/webp" });
    const cases: [{ path: string; renditions?: RenditionInput[] }, RegExp][] = [
      [{ path: "../a.png" }, /Ungültiger Dateipfad/],
      [
        { path: "a.png", renditions: [{ kind: "thumb-256", sha256: "f".repeat(64) }] },
        /Unbekannte Blobs/,
      ],
      [
        {
          path: "a.png",
          renditions: [
            { kind: "thumb-256", sha256: thumb },
            { kind: "thumb-256", sha256: thumb },
          ],
        },
        /nur einmal/,
      ],
    ];
    for (const [input, message] of cases) {
      expect(() => createUploadIntent(db, { target, ...input, ...issuer })).toThrow(message);
    }
  });
});

describe("Ziel blob (#182)", () => {
  test("ohne Projekt, auch für ein Token ohne erlaubte Projekte; path nennt nur die Datei", () => {
    const intent = createUploadIntent(
      db,
      { target: { kind: "blob" }, path: "vorschau.glb", mime: "model/gltf-binary", ...issuer },
      [],
    );
    expect(intent).toMatchObject({
      target: { kind: "blob" },
      path: "vorschau.glb",
      mime: "model/gltf-binary",
      renditions: [],
      versionId: null,
    });
    expect(uploadTargetProject(db, intent.target)).toBeUndefined();
    expect(() =>
      createUploadIntent(db, { target: { kind: "blob" }, path: "../a.glb", ...issuer }),
    ).toThrow(/Ungültiger Dateipfad/);
  });

  test("Notiz, Metadaten, Herkunft oder Renditions zusammen mit blob sind ungültig, nicht still verworfen", () => {
    const thumb = "e".repeat(64);
    registerBlob(db, { sha256: thumb, size: 1, mime: "image/webp" });
    for (const extra of [
      { note: "" },
      { metadata: {} },
      { provenance: { seed: 1 } },
      { renditions: [{ kind: "thumb-256", sha256: thumb }] },
    ]) {
      const create = () =>
        createUploadIntent(db, { target: { kind: "blob" }, path: "a.glb", ...extra, ...issuer });
      expect(create, JSON.stringify(extra)).toThrow(
        expect.objectContaining({ code: "invalid", message: expect.stringMatching(/blob/) }),
      );
    }
    expect(db.$client.prepare("select count(*) as n from upload_intents").get()).toEqual({ n: 0 });
  });
});

test("Aussteller: Benutzer und Token müssen zur Art passen", () => {
  const asset = createAsset(db, { project, name: "Anker" });
  const create =
    (kind: "admin" | "session" | "token", issuedBy: string | null, tokenId: string | null) => () =>
      createUploadIntent(db, {
        target: { kind: "version", assetId: asset.id },
        path: "a.png",
        issuerKind: kind,
        issuedBy,
        tokenId,
      });
  const user = createAgent(db, { handle: "comfy-bot", name: "Comfy" }).id;
  const token = createApiToken(db, { userId: user, name: "t", scopes: ["write"] }).apiToken.id;
  for (const [kind, userId, tokenId] of [
    ["admin", user, null],
    ["admin", null, token],
    ["session", null, null],
    ["session", user, token],
    ["token", user, null],
    ["token", null, token],
  ] as const) {
    expect(create(kind, userId, tokenId), `${kind} ${userId} ${tokenId}`).toThrow(/passt nicht/);
  }
  expect(create("admin", null, null)).not.toThrow();
  expect(create("session", user, null)).not.toThrow();
  expect(create("token", user, token)).not.toThrow();
  expect(issuerConsistent({ kind: "unbekannt", userId: null, tokenId: null })).toBe(false);
});

describe("Upload-Absichten einlösen", () => {
  test("claim gelingt genau einmal", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const { id } = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "a.png",
      ...issuer,
    });
    const now = new Date();
    expect(claimUploadIntent(db, id, now)?.usedAt).toEqual(now);
    expect(claimUploadIntent(db, id)).toBeUndefined();
    expect(claimUploadIntent(db, "gibts-nicht")).toBeUndefined();
  });

  test("das Projekt des Ziels ist das von jetzt", () => {
    const asset = createAsset(db, { project, name: "Anker" });
    const target = { kind: "version" as const, assetId: asset.id };
    expect(uploadTargetProject(db, target)).toBe(project);
    moveAsset(db, asset.id, other);
    expect(uploadTargetProject(db, target)).toBe(other);
    expect(uploadTargetProject(db, { kind: "version", assetId: "x" })).toBeUndefined();
  });
});
