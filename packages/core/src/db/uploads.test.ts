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
  project = createProject(db, { name: "Moonbase" }).id;
  other = createProject(db, { name: "Other" }).id;
});

const issuer = { issuerKind: "admin" as const, issuedBy: null, tokenId: null };

describe("Creating upload intents", () => {
  test("stores target, values and issuer; valid for one hour", () => {
    const now = new Date("2026-10-19T12:00:00Z");
    const thumb = "e".repeat(64);
    registerBlob(db, { sha256: thumb, size: 1, mime: "image/webp" });
    const intent = createUploadIntent(
      db,
      {
        target: { kind: "asset", project: "moonbase", name: "Hull", type: "image" },
        path: "sketches/hull.png",
        mime: "image/png",
        note: "Note",
        metadata: { stil: "lowpoly" },
        provenance: { seed: 1 },
        renditions: [{ kind: "thumb-256", sha256: thumb }],
        ...issuer,
      },
      undefined,
      now,
    );
    expect(intent).toMatchObject({
      target: { kind: "asset", projectId: project, name: "Hull", type: "image" },
      path: "sketches/hull.png",
      mime: "image/png",
      note: "Note",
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

  test("an unknown target or one outside the allowed projects counts as not found", () => {
    const foreign = createAsset(db, { project: other, name: "Fremd" });
    const set = createCandidateSet(db, { project: other, name: "Run" });
    const create = (target: Parameters<typeof createUploadIntent>[1]["target"]) => () =>
      createUploadIntent(db, { target, path: "a.png", ...issuer }, [project]);
    expect(create({ kind: "version", assetId: foreign.id })).toThrow("Asset not found");
    expect(create({ kind: "version", assetId: "x" })).toThrow("Asset not found");
    expect(create({ kind: "asset", project: other, name: "X" })).toThrow("Project not found");
    expect(create({ kind: "candidate", setId: set.id })).toThrow("Candidate set not found");
    // Without a restriction it works.
    expect(
      createUploadIntent(db, {
        target: { kind: "candidate", setId: set.id },
        path: "a.png",
        ...issuer,
      }).target,
    ).toEqual({ kind: "candidate", setId: set.id });
  });

  test("an invalid path, unknown renditions and duplicate kinds are invalid", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const target = { kind: "version" as const, assetId: asset.id };
    const thumb = "e".repeat(64);
    registerBlob(db, { sha256: thumb, size: 1, mime: "image/webp" });
    const cases: [{ path: string; renditions?: RenditionInput[] }, RegExp][] = [
      [{ path: "../a.png" }, /Invalid file path/],
      [
        { path: "a.png", renditions: [{ kind: "thumb-256", sha256: "f".repeat(64) }] },
        /Unknown blobs/,
      ],
      [
        {
          path: "a.png",
          renditions: [
            { kind: "thumb-256", sha256: thumb },
            { kind: "thumb-256", sha256: thumb },
          ],
        },
        /only once/,
      ],
    ];
    for (const [input, message] of cases) {
      expect(() => createUploadIntent(db, { target, ...input, ...issuer })).toThrow(message);
    }
  });
});

describe("Target blob", () => {
  test("without a project, also for a token without allowed projects; path only names the file", () => {
    const intent = createUploadIntent(
      db,
      { target: { kind: "blob" }, path: "preview.glb", mime: "model/gltf-binary", ...issuer },
      [],
    );
    expect(intent).toMatchObject({
      target: { kind: "blob" },
      path: "preview.glb",
      mime: "model/gltf-binary",
      renditions: [],
      versionId: null,
    });
    expect(uploadTargetProject(db, intent.target)).toBeUndefined();
    expect(() =>
      createUploadIntent(db, { target: { kind: "blob" }, path: "../a.glb", ...issuer }),
    ).toThrow(/Invalid file path/);
  });

  test("note, metadata, provenance or renditions together with blob are invalid, not silently dropped", () => {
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

test("issuer: user, token and session must match the kind", () => {
  const asset = createAsset(db, { project, name: "Anchor" });
  const create =
    (
      kind: "admin" | "session" | "token",
      issuedBy: string | null,
      tokenId: string | null,
      sessionRef: string | null = kind === "session" ? "s" : null,
    ) =>
    () =>
      createUploadIntent(db, {
        target: { kind: "version", assetId: asset.id },
        path: "a.png",
        issuerKind: kind,
        issuedBy,
        tokenId,
        sessionRef,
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
    expect(create(kind, userId, tokenId), `${kind} ${userId} ${tokenId}`).toThrow(/does not fit/);
  }
  // A session issuer needs its session (issue #38), the others none.
  expect(create("session", user, null, null)).toThrow(/does not fit/);
  expect(create("admin", null, null, "s")).toThrow(/does not fit/);
  expect(create("token", user, token, "s")).toThrow(/does not fit/);
  expect(create("admin", null, null)).not.toThrow();
  expect(create("session", user, null)).not.toThrow();
  expect(create("token", user, token)).not.toThrow();
  expect(issuerConsistent({ kind: "unknown", userId: null, tokenId: null })).toBe(false);
});

describe("Redeeming upload intents", () => {
  test("claim succeeds exactly once", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const { id } = createUploadIntent(db, {
      target: { kind: "version", assetId: asset.id },
      path: "a.png",
      ...issuer,
    });
    const now = new Date();
    expect(claimUploadIntent(db, id, now)?.usedAt).toEqual(now);
    expect(claimUploadIntent(db, id)).toBeUndefined();
    expect(claimUploadIntent(db, "does-not-exist")).toBeUndefined();
  });

  test("the target's project is the current one", () => {
    const asset = createAsset(db, { project, name: "Anchor" });
    const target = { kind: "version" as const, assetId: asset.id };
    expect(uploadTargetProject(db, target)).toBe(project);
    moveAsset(db, asset.id, other);
    expect(uploadTargetProject(db, target)).toBe(other);
    expect(uploadTargetProject(db, { kind: "version", assetId: "x" })).toBeUndefined();
  });
});
