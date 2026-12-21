import { describe, expect, test, vi } from "vitest";
import { attachViewerThumbnails, hasThumbnail } from "@/lib/viewer-thumbnail";

describe("attaching viewer thumbnails (ADR 0034)", () => {
  /** A client whose uploads name the blob's text as hash and whose rendition route keeps what came first. */
  function fakeClient(existing: Record<string, string> = {}) {
    const stored = { ...existing };
    const posts: unknown[] = [];
    const client = {
      uploadBlob: vi.fn(async (blob: Blob) => ({
        sha256: await blob.text(),
        size: blob.size,
        mime: blob.type,
      })),
      api: {
        POST: vi.fn(async (_path: string, init: { body: { kind: string; sha256: string } }) => {
          posts.push(init.body);
          stored[init.body.kind] ??= init.body.sha256;
          const items = Object.entries(stored).map(([kind, sha256]) => ({ kind, sha256 }));
          return { data: { status: "done", items }, response: new Response() };
        }),
      },
    };
    return { client, posts };
  }

  /** The stand-in has only the two calls the helper makes. */
  const asClient = (client: unknown) => client as Parameters<typeof attachViewerThumbnails>[0];

  const stills = [
    { size: 256, blob: new Blob(["small"], { type: "image/webp" }) },
    { size: 1024, blob: new Blob(["large"], { type: "image/webp" }) },
  ];

  test("uploads both stills and attaches thumb-1024 before thumb-256, with origin viewer", async () => {
    const { client, posts } = fakeClient();
    const done = await attachViewerThumbnails(
      asClient(client),
      { assetId: "a1", version: 2 },
      stills,
    );
    expect(done).toBe(true);
    expect(posts).toEqual([
      { kind: "thumb-1024", sha256: "large", mime: "image/webp", origin: "viewer" },
      { kind: "thumb-256", sha256: "small", mime: "image/webp", origin: "viewer" },
    ]);
    expect(client.api.POST).toHaveBeenCalledWith("/assets/{id}/versions/{n}/renditions", {
      params: { path: { id: "a1", n: 2 } },
      body: expect.anything(),
    });
  });

  test("another thumb-256 came first: false; replace goes along when asked", async () => {
    const { client, posts } = fakeClient({ "thumb-256": "theirs" });
    const done = await attachViewerThumbnails(
      asClient(client),
      { assetId: "a1", version: 1 },
      stills,
      true,
    );
    expect(done).toBe(false);
    expect(posts).toContainEqual(expect.objectContaining({ kind: "thumb-256", replace: true }));
  });

  test("hasThumbnail looks for thumb-256 only", () => {
    expect(hasThumbnail([{ kind: "thumb-1024" }])).toBe(false);
    expect(hasThumbnail([{ kind: "preview-glb" }, { kind: "thumb-256" }])).toBe(true);
  });
});
