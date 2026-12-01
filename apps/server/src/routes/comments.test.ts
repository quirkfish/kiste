import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { TEST_TOKEN, testApp } from "../testing.ts";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(new URL(`../../../../packages/core/test/fixtures/${name}`, import.meta.url)),
  );

/** Anchor with two versions, Cabin with three; the tests create users with `user` and let humans join. */
async function setup() {
  const t = testApp();
  await t.api("POST", "/projects", { name: "Moonbase" });
  const sha = await t.upload("png", "image/png");
  const version = { files: [{ path: "a.png", sha256: sha, role: "main" }] };
  const { body: anchor } = await t.api("POST", "/assets", {
    project: "moonbase",
    name: "Anchor",
    version,
  });
  await t.api("POST", `/assets/${anchor.id}/versions`, version);
  const { body: cabin } = await t.api("POST", "/assets", {
    project: "moonbase",
    name: "Cabin",
    version,
  });
  for (let i = 0; i < 2; i++) await t.api("POST", `/assets/${cabin.id}/versions`, version);

  return { ...t, anchor, cabin };
}

describe("comments", () => {
  test("create, reply, list, filter; admin token without author", async () => {
    const { api, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });

    const root = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "Zu **dark**",
    });
    expect(root.status).toBe(201);
    expect(root.body).toMatchObject({
      assetId: anchor.id,
      version: 2,
      parentId: null,
      state: "open",
      author: { id: anna.id, handle: "anna", name: "anna", kind: "human" },
      resolvedBy: null,
      resolvedAt: null,
      resolvedInVersion: null,
      editedAt: null,
    });
    expect(root.body.createdAt).toMatch(/^\d{4}-\d\d-\d\dT/);

    const reply = await api("POST", `/assets/${anchor.id}/comments`, {
      body: "Wird heller",
      parentId: root.body.id,
    });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ parentId: root.body.id, state: null, author: null });

    const old = await api("POST", `/assets/${anchor.id}/comments`, { body: "v1", version: 1 });
    expect(old.body.version).toBe(1);

    const list = await api("GET", `/assets/${anchor.id}/comments`);
    expect(list.body.items.map((c: { body: string }) => c.body)).toEqual([
      "Zu **dark**",
      "Wird heller",
      "v1",
    ]);
    const bodies = async (query: string) =>
      (await api("GET", `/assets/${anchor.id}/comments?${query}`)).body.items.map(
        (c: { body: string }) => c.body,
      );
    expect(await bodies("version=1")).toEqual(["v1"]);
    expect(await bodies("state=open&version=2")).toEqual(["Zu **dark**", "Wird heller"]);
    expect(await bodies("state=resolved")).toEqual([]);
    expect((await api("GET", `/comments/${reply.body.id}`)).body).toEqual(reply.body);
  });

  test("errors: 400, 404, 422", async () => {
    const { api, anchor, cabin } = await setup();
    const { body: foreign } = await api("POST", `/assets/${cabin.id}/comments`, { body: "x" });
    const post = (body: unknown) => api("POST", `/assets/${anchor.id}/comments`, body);

    expect((await post({ body: "" })).status).toBe(400);
    expect((await post({ body: "x".repeat(20_001) })).status).toBe(400);
    expect((await post({ body: "  " })).status).toBe(422);
    expect((await post({ body: "x", version: 3 })).status).toBe(422);
    expect((await post({ body: "x", parentId: foreign.id })).status).toBe(422);
    expect((await api("POST", "/assets/does-not-exist/comments", { body: "x" })).status).toBe(404);
    expect((await api("GET", "/assets/does-not-exist/comments")).status).toBe(404);
    expect((await api("GET", "/comments/does-not-exist")).status).toBe(404);
    expect((await api("GET", `/assets/${anchor.id}/comments?state=broken`)).status).toBe(400);
    // Strict (CommentCreate): an unknown field is an error instead of silently disappearing.
    const unknown = await post({ body: "x", state: "resolved" });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.code).toBe("validation_failed");
  });

  test("@robin creates a mention, @unknown does not; editing replaces it", async () => {
    const { api, db, anchor, user } = await setup();
    const robin = user("robin", { isAdmin: true });
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const created = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "@robin take a look; @unknown",
    });
    expect(created.body.mentions).toEqual(["robin"]);
    const rows = () =>
      db.$client.prepare("SELECT comment_id, user_id FROM comment_mentions").all() as {
        user_id: string;
      }[];
    expect(rows()).toEqual([{ comment_id: created.body.id, user_id: robin.id }]);

    const edited = await api("PATCH", `/comments/${created.body.id}`, {
      body: "@anna instead",
    });
    expect(edited.status).toBe(200);
    expect(edited.body.mentions).toEqual(["anna"]);
    expect(edited.body.editedAt).not.toBeNull();
    expect(rows().map((r) => r.user_id)).toEqual([anna.id]);
  });

  test("no echo: a member of another project, an unknown handle and a disabled account answer the same; effective ones in the inbox", async () => {
    const { api, db, anchor, user, agent, token } = await setup();
    await api("POST", "/projects", { name: "Other" });
    const anna = user("anna", { projects: { moonbase: "commenter" } });
    user("stranger", { projects: { other: "editor" } });
    const gone = user("gone", { projects: { moonbase: "editor" } });
    db.$client.prepare("UPDATE users SET disabled_at = 1 WHERE id = ?").run(gone.id);

    const post = (body: string) => anna.request("POST", `/assets/${anchor.id}/comments`, { body });
    const neutral = (res: { status: number; body: Record<string, unknown> }) => ({
      status: res.status,
      body: { ...res.body, id: "<id>", body: "<text>", createdAt: "<time>" },
    });
    const answers = [await post("@stranger"), await post("@nobody"), await post("@gone")];
    for (const res of answers) expect(res.body.mentions).toEqual([]);
    expect(neutral(answers[1] as never)).toEqual(neutral(answers[0] as never));
    expect(neutral(answers[2] as never)).toEqual(neutral(answers[0] as never));

    // Effective: a member (viewer), a global admin without membership and an agent.
    const vera = user("vera", { projects: { moonbase: "viewer" } });
    const robin = user("robin", { isAdmin: true });
    const bot = token(agent("comfy-bot").id);
    const created = await post("@vera @robin @comfy-bot please");
    expect(created.body.mentions).toEqual(["comfy-bot", "robin", "vera"]);
    for (const client of [vera, robin, bot]) {
      const { body } = await client.request("GET", "/inbox?side=me");
      expect(body.items.map((e: { assetId: string }) => e.assetId)).toEqual([anchor.id]);
      expect(body.items[0].reasons).toContain("mentioned");
    }

    // Editing resolves again by the same rule: a new member counts after the change, a foreign one stays text.
    const first = answers[0]?.body.id as string;
    user("fremd2", { projects: { moonbase: "editor" } });
    const edited = await anna.request("PATCH", `/comments/${first}`, { body: "@fremd @fremd2" });
    expect(edited.body.mentions).toEqual(["fremd2"]);
  });

  test("editing/deleting someone else's comments → 403; an admin may delete", async () => {
    const { api, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const bert = user("bert", { projects: { moonbase: "editor" } });
    const robin = user("robin", { isAdmin: true });
    const { body: mine } = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "by Anna",
    });

    const patch = await bert.request("PATCH", `/comments/${mine.id}`, { body: "hijacked" });
    expect(patch.status).toBe(403);
    expect(patch.body.error.code).toBe("forbidden");
    expect((await bert.request("DELETE", `/comments/${mine.id}`)).status).toBe(403);
    expect((await api("GET", `/comments/${mine.id}`)).body.body).toBe("by Anna");

    const own = await anna.request("PATCH", `/comments/${mine.id}`, { body: "corrected" });
    expect(own.body.body).toBe("corrected");

    expect((await robin.request("DELETE", `/comments/${mine.id}`)).status).toBe(204);
    expect((await api("GET", `/comments/${mine.id}`)).status).toBe(404);

    // The admin token may delete other people's too.
    const { body: other } = await bert.request("POST", `/assets/${anchor.id}/comments`, {
      body: "by Bert",
    });
    expect((await api("DELETE", `/comments/${other.id}`)).status).toBe(204);
  });

  test("`editedBy`: whoever changes the text, also an admin on someone else's; admin token and unchanged text set nothing", async () => {
    const { api, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const robin = user("robin", { isAdmin: true });
    const { body: created } = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "by Anna",
    });
    expect(created).toMatchObject({ editedAt: null, editedBy: null });

    const same = await robin.request("PATCH", `/comments/${created.id}`, { body: "by Anna" });
    expect(same.body).toMatchObject({ editedAt: null, editedBy: null });

    const byAdmin = await robin.request("PATCH", `/comments/${created.id}`, {
      body: "by Anna, corrected",
    });
    expect(byAdmin.status).toBe(200);
    expect(byAdmin.body).toMatchObject({
      author: { id: anna.id, handle: "anna" },
      editedBy: { id: robin.id, handle: "robin", name: "robin", kind: "human" },
    });
    expect(byAdmin.body.editedAt).not.toBeNull();
    expect((await api("GET", `/comments/${created.id}`)).body.editedBy).toMatchObject({
      handle: "robin",
    });
    expect(
      (await api("GET", `/assets/${anchor.id}/comments`)).body.items[0].editedBy,
    ).toMatchObject({ handle: "robin" });

    const own = await anna.request("PATCH", `/comments/${created.id}`, { body: "Anna again" });
    expect(own.body.editedBy).toMatchObject({ handle: "anna" });

    const byToken = await api("PATCH", `/comments/${created.id}`, { body: "from the script" });
    expect(byToken.body).toMatchObject({ author: { handle: "anna" }, editedBy: null });
    expect(byToken.body.editedAt).not.toBeNull();
  });

  test("reopening records who did it; an open comment stays unchanged", async () => {
    const { api, db, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const { body: c } = await api("POST", `/assets/${anchor.id}/comments`, {
      body: "Chain is missing",
    });
    // `reopened_by` stays internal (not in the DTO).
    const stored = () =>
      db.$client.prepare("SELECT reopened_by, reopened_at FROM comments WHERE id = ?").get(c.id);

    expect((await anna.request("POST", `/comments/${c.id}/reopen`)).status).toBe(200);
    expect(stored()).toEqual({ reopened_by: null, reopened_at: null });

    await api("POST", `/comments/${c.id}/resolve`, {});
    const reopened = await anna.request("POST", `/comments/${c.id}/reopen`);
    expect(reopened.body.state).toBe("open");
    expect(reopened.body).not.toHaveProperty("reopenedBy");
    expect(stored()).toEqual({ reopened_by: anna.id, reopened_at: expect.any(Number) });

    await api("POST", `/comments/${c.id}/resolve`, {});
    await api("POST", `/comments/${c.id}/reopen`);
    expect(stored()).toMatchObject({ reopened_by: null });
  });

  test("own root comment with someone else's reply → 409, an admin deletes it with its replies", async () => {
    const { api, anchor, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const bert = user("bert", { projects: { moonbase: "editor" } });
    const robin = user("robin", { isAdmin: true });
    const { body: root } = await anna.request("POST", `/assets/${anchor.id}/comments`, {
      body: "by Anna",
    });
    await bert.request("POST", `/assets/${anchor.id}/comments`, {
      body: "Reply from Bert",
      parentId: root.id,
    });

    const refused = await anna.request("DELETE", `/comments/${root.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("conflict");
    expect((await api("GET", `/assets/${anchor.id}/comments`)).body.items).toHaveLength(2);

    expect((await robin.request("DELETE", `/comments/${root.id}`)).status).toBe(204);
    expect((await api("GET", `/assets/${anchor.id}/comments`)).body.items).toEqual([]);
  });

  test("resolving with a newer version is stored and returned; another asset → 422", async () => {
    const { api, anchor, agent, token } = await setup();
    // Agents work with tokens; an agent's session would have no reach (ADR 0016).
    const bot = token(agent("comfy-bot").id);
    const { body: c } = await api("POST", `/assets/${anchor.id}/comments`, {
      body: "Chain is missing",
      version: 1,
    });

    const resolved = await bot.request("POST", `/comments/${c.id}/resolve`, { version: 2 });
    expect(resolved.status).toBe(200);
    expect(resolved.body).toMatchObject({
      state: "resolved",
      resolvedInVersion: 2,
      resolvedBy: { handle: "comfy-bot", kind: "agent" },
    });
    expect(resolved.body.resolvedAt).not.toBeNull();
    expect((await api("GET", `/comments/${c.id}`)).body.resolvedInVersion).toBe(2);
    expect((await api("GET", `/assets/${anchor.id}/comments?state=resolved`)).body.items).toEqual([
      resolved.body,
    ]);

    // Version 3 only exists for the cabin.
    const foreign = await api("POST", `/comments/${c.id}/resolve`, { version: 3 });
    expect(foreign.status).toBe(422);
    expect((await api("GET", `/comments/${c.id}`)).body.resolvedInVersion).toBe(2);

    const reopened = await bot.request("POST", `/comments/${c.id}/reopen`);
    expect(reopened.body).toMatchObject({
      state: "open",
      resolvedInVersion: null,
      resolvedBy: null,
    });
    // Without a version, via the admin token (without a user)
    const plain = await api("POST", `/comments/${c.id}/resolve`, {});
    expect(plain.body).toMatchObject({
      state: "resolved",
      resolvedBy: null,
      resolvedInVersion: null,
    });

    const { body: reply } = await api("POST", `/assets/${anchor.id}/comments`, {
      body: "Reply",
      parentId: c.id,
    });
    expect((await api("POST", `/comments/${reply.id}/resolve`, {})).status).toBe(422);
  });

  test("fixed in a version older than the commented one → 422 fixed_in_before_comment", async () => {
    const { api, cabin } = await setup();
    const { body: c } = await api("POST", `/assets/${cabin.id}/comments`, {
      body: "Door is stuck",
      version: 2,
    });
    const older = await api("POST", `/comments/${c.id}/resolve`, { version: 1 });
    expect(older.status).toBe(422);
    expect(older.body.error.code).toBe("fixed_in_before_comment");
    expect((await api("GET", `/comments/${c.id}`)).body.state).toBe("open");
    const same = await api("POST", `/comments/${c.id}/resolve`, { version: 2 });
    expect(same.body).toMatchObject({ state: "resolved", resolvedInVersion: 2 });
  });

  test("page by page with limit and cursor: all pages give the whole list, filtered too", async () => {
    const { api, anchor } = await setup();
    for (let i = 0; i < 5; i++) {
      const { body: root } = await api("POST", `/assets/${anchor.id}/comments`, { body: `T${i}` });
      await api("POST", `/assets/${anchor.id}/comments`, { body: `A${i}`, parentId: root.id });
    }
    const all = (await api("GET", `/assets/${anchor.id}/comments`)).body;
    expect(all.items).toHaveLength(10);
    expect(all.nextCursor).toBeUndefined();

    const pages = async (query: string) => {
      const bodies: string[] = [];
      let cursor: string | undefined;
      do {
        const { status, body } = await api(
          "GET",
          `/assets/${anchor.id}/comments?limit=3&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
        );
        expect(status).toBe(200);
        expect(body.items.length).toBeLessThanOrEqual(3);
        bodies.push(...body.items.map((c: { body: string }) => c.body));
        cursor = body.nextCursor;
      } while (cursor);
      return bodies;
    };
    expect(await pages("")).toEqual(all.items.map((c: { body: string }) => c.body));
    expect(await pages("state=open&version=2")).toHaveLength(10);
    const status = async (query: string) =>
      (await api("GET", `/assets/${anchor.id}/comments?${query}`)).status;
    expect(await status("cursor=broken")).toBe(422);
    expect(await status("limit=0")).toBe(400);
    expect(await status("limit=201")).toBe(400);
  });

  test("candidate set: the comments of the candidates, `version` is the candidate number, `state` filters threads", async () => {
    const { api, upload, user } = await setup();
    const anna = user("anna", { projects: { moonbase: "editor" } });
    const sha = await upload("png", "image/png");
    const { body: set } = await api("POST", "/projects/moonbase/candidate-sets", {
      name: "Run",
    });
    const added = await api("POST", `/candidate-sets/${set.id}/candidates`, {
      candidates: [1, 2, 3].map((n) => ({
        files: [{ path: `${n}.png`, sha256: sha, role: "main" }],
      })),
    });
    expect(added.status).toBe(201);
    const comment = (body: string, version: number, parentId?: string) =>
      anna.request("POST", `/assets/${set.id}/comments`, { body, version, parentId });

    const first = (await comment("Candidate 1: edge", 1)).body;
    const reply = (await comment("Reply", 1, first.id)).body;
    const third = (await comment("Candidate 3: color", 3)).body;
    expect((await anna.request("POST", `/comments/${third.id}/resolve`, {})).status).toBe(200);

    const bodies = async (query = "") => {
      const { status, body } = await api("GET", `/assets/${set.id}/comments${query}`);
      expect(status).toBe(200);
      return body.items.map((c: { body: string; version: number }) => [c.version, c.body]);
    };
    expect(await bodies()).toEqual([
      [1, "Candidate 1: edge"],
      [1, "Reply"],
      [3, "Candidate 3: color"],
    ]);
    // `version` is the candidate number.
    expect(await bodies("?version=3")).toEqual([[3, "Candidate 3: color"]]);
    expect(await bodies("?version=2")).toEqual([]);
    // `state` filters threads: the reply follows its open root.
    expect(await bodies("?state=open")).toEqual([
      [1, "Candidate 1: edge"],
      [1, "Reply"],
    ]);
    expect(await bodies("?state=resolved")).toEqual([[3, "Candidate 3: color"]]);
    expect(reply.parentId).toBe(first.id);
  });

  test("resolving also works without any body", async () => {
    const { app, api, anchor } = await setup();
    const { body: c } = await api("POST", `/assets/${anchor.id}/comments`, { body: "x" });
    const res = await app.request(`/api/v1/comments/${c.id}/resolve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { state: string }).state).toBe("resolved");
  });
});

describe("anchored comments (F-53, ADR 0013)", () => {
  /** A ComfyUI PNG (64 × 48 px) with a size read from the file, a model and a .blend with and without a preview. */
  async function setupAnchors() {
    const t = await setup();
    const png = await t.upload(fixture("comfyui.png"), "image/png");
    const glb = await t.upload(fixture("box.glb"), "model/gltf-binary");
    const blend = await t.upload("blend", "application/octet-stream");
    const create = async (
      name: string,
      path: string,
      sha256: string,
      renditions: unknown[] = [],
    ) => {
      const { status, body } = await t.api("POST", "/assets", {
        project: "moonbase",
        name,
        version: { files: [{ path, sha256, role: "main" }], renditions },
      });
      expect(status).toBe(201);
      return body.id as string;
    };
    const ids = {
      image: await create("Image", "concept.png", png),
      model: await create("Model", "hull.glb", glb),
      ship: await create("Ship", "ship.blend", blend, [{ kind: "preview-glb", sha256: glb }]),
      barge: await create("Barge", "barge.blend", blend),
    };
    await t.drain();
    return { ...t, ids };
  }
  const point = { kind: "point", x: 0.5, y: 0.25 };
  const surface = {
    kind: "surface",
    position: [1.24, 0.31, -0.4],
    camera: { position: [3, 2, 5], target: [0, 0, 0], fov: 45 },
  };

  test("point in the image: anchor and pixels in the response, fetch and list; changing the text keeps the place", async () => {
    const { api, ids } = await setupAnchors();
    const created = await api("POST", `/assets/${ids.image}/comments`, {
      body: "Rust too orange",
      anchor: point,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ anchor: point, anchorPx: { x: 32, y: 12 } });

    const plain = await api("POST", `/assets/${ids.image}/comments`, {
      body: "Too dark overall",
    });
    expect(plain.body).toMatchObject({ anchor: null, anchorPx: null });

    expect((await api("GET", `/comments/${created.body.id}`)).body).toEqual(created.body);
    const list = await api("GET", `/assets/${ids.image}/comments`);
    expect(list.body.items.map((c: { anchor: unknown }) => c.anchor)).toEqual([point, null]);

    const edited = await api("PATCH", `/comments/${created.body.id}`, { body: "Far too orange" });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({
      body: "Far too orange",
      anchor: point,
      anchorPx: { x: 32, y: 12 },
    });
    // An anchor cannot be changed afterwards; one sent along is not taken over.
    const moved = await api("PATCH", `/comments/${created.body.id}`, {
      body: "Far too orange",
      anchor: { kind: "point", x: 0.9, y: 0.9 },
    });
    expect(moved.body.anchor).toEqual(point);
  });

  test("surface on the model; on a .blend only with the rendition preview-glb", async () => {
    const { api, ids } = await setupAnchors();
    const post = (asset: string, anchor: unknown) =>
      api("POST", `/assets/${asset}/comments`, { body: "Stern too narrow", anchor });

    expect((await post(ids.model, surface)).body.anchor).toEqual(surface);
    const onBlend = await post(ids.ship, surface);
    expect(onBlend.status).toBe(201);
    expect(onBlend.body.anchor).toEqual(surface);
    expect((await post(ids.ship, { ...surface, on: "preview-glb" })).status).toBe(201);

    const without = await post(ids.barge, surface);
    expect(without.status).toBe(422);
    expect(without.body.error).toMatchObject({ code: "anchor_invalid" });
    expect(without.body.error.message).toContain("preview-glb");
    expect((await post(ids.barge, { ...surface, on: "preview-glb" })).status).toBe(422);
  });

  test("lines on text, times on audio: only matching kinds", async () => {
    const { api, upload } = await setupAnchors();
    const note = await upload("# Notes\nsecond line", "text/markdown");
    const wav = await upload("RIFF", "audio/wav");
    const make = async (name: string, path: string, sha256: string) =>
      (
        await api("POST", "/assets", {
          project: "moonbase",
          name,
          version: { files: [{ path, sha256, role: "main" }] },
        })
      ).body.id as string;
    const text = await make("Notes", "notes.md", note);
    const audio = await make("Motor", "motor.wav", wav);
    const lines = { kind: "lines", from: 2, to: 2, quote: "second line" };
    const time = { kind: "time", from: 42, to: 48 };
    const post = (asset: string, anchor: unknown) =>
      api("POST", `/assets/${asset}/comments`, { body: "x", anchor });

    expect((await post(text, lines)).body).toMatchObject({ anchor: lines, anchorPx: null });
    expect((await post(audio, time)).body).toMatchObject({ anchor: time, anchorPx: null });
    expect((await post(text, time)).status).toBe(422);
    expect((await post(audio, lines)).status).toBe(422);
  });

  test("errors: 422 anchor_invalid with a hint for a wrong kind, range, size, reply; otherwise unchanged 400", async () => {
    const { api, ids } = await setupAnchors();
    const post = (body: unknown) => api("POST", `/assets/${ids.image}/comments`, body);
    const root = await post({ body: "Root", anchor: point });

    const invalid = [
      { kind: "lines", from: 1 }, // wrong kind for an image
      { kind: "point", x: 1.5, y: 0.5 }, // outside 0–1
      { kind: "point", x: 0.5, y: -0.1 },
      { kind: "point", x: 0.5, y: 0.5, on: "n".repeat(3000) }, // larger than 2 KiB
      { kind: "point", x: 0.5, y: 0.5, on: "depth-map" }, // rendition does not exist (thumbnails do)
      { kind: "point", x: 0.5 }, // y missing
      { kind: "point", x: 0.5, y: 0.5, z: 1 }, // unknown field
      { kind: "circle", x: 0.5, y: 0.5 }, // unknown kind
      "top left",
      null,
    ];
    for (const anchor of invalid) {
      const res = await post({ body: "x", anchor });
      expect(res.status, JSON.stringify(anchor)?.slice(0, 80)).toBe(422);
      expect(res.body.error.code).toBe("anchor_invalid");
      expect(res.body.error.message).toEqual(expect.any(String));
    }
    expect(
      (await post({ body: "x", anchor: { kind: "point", x: 1.5, y: 0.5 } })).body.error.message,
    ).toContain("x must be between 0 and 1");

    // Replies carry no anchor
    const reply = await post({ body: "Reply", parentId: root.body.id, anchor: point });
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe("anchor_invalid");

    // None of it is stored.
    expect((await api("GET", `/assets/${ids.image}/comments`)).body.items).toHaveLength(1);

    // An error in the anchor together with another one stays an invalid request (400 with all specifics).
    const both = await post({ body: "", anchor: { kind: "point", x: 2, y: 0 } });
    expect(both.status).toBe(400);
    expect(both.body.error.code).toBe("validation_failed");
    // The rest is unchanged too: unknown fields (strict) and bodies without an anchor.
    expect((await post({ body: "x", ort: point })).status).toBe(400);
    expect((await post({ body: "x" })).status).toBe(201);
  });

  test("the OpenAPI contract describes the anchor and its pixels", async () => {
    const { app } = await setupAnchors();
    const doc = (await (await app.request("/api/v1/openapi.json")).json()) as {
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    expect(Object.keys(doc.components.schemas.CommentCreate?.properties ?? {})).toContain("anchor");
    expect(Object.keys(doc.components.schemas.Comment?.properties ?? {})).toEqual(
      expect.arrayContaining(["anchor", "anchorPx"]),
    );
    expect(Object.keys(doc.components.schemas.FeedbackThread?.properties ?? {})).toEqual(
      expect.arrayContaining(["anchor", "anchorPx"]),
    );
    expect(JSON.stringify(doc.components.schemas.Anchor)).toContain("surface");
  });
});

describe("comments in asset and search", () => {
  test("openComments in the asset and in the hit, filter openComments, full text over comments", async () => {
    const { api, anchor, cabin } = await setup();
    const { body: c } = await api("POST", `/assets/${anchor.id}/comments`, {
      body: "The anchor chain is too <b>short</b>",
    });
    await api("POST", `/assets/${anchor.id}/comments`, { body: "Reply", parentId: c.id });
    const { body: k } = await api("POST", `/assets/${cabin.id}/comments`, { body: "fits" });
    await api("POST", `/comments/${k.id}/resolve`, {});

    expect((await api("GET", `/assets/${anchor.id}`)).body.openComments).toBe(1);
    expect((await api("GET", `/assets/${cabin.id}`)).body.openComments).toBe(0);

    const all = await api("GET", "/search?sort=name");
    expect(
      all.body.items.map((h: { name: string; openComments: number }) => [h.name, h.openComments]),
    ).toEqual([
      ["Anchor", 1],
      ["Cabin", 0],
    ]);
    const names = async (query: string) =>
      (await api("GET", `/search?${query}`)).body.items.map((h: { name: string }) => h.name);
    expect(await names("openComments=true")).toEqual(["Anchor"]);
    expect(await names("openComments=false")).toEqual(["Cabin"]);
    expect((await api("GET", "/search?openComments=yes")).status).toBe(400);

    const found = await api("GET", "/search?q=chain");
    expect(found.body.items.map((h: { name: string }) => h.name)).toEqual(["Anchor"]);
    expect(found.body.items[0].highlights.comments).toContain(
      "The anchor <mark>chain</mark> is too &lt;b&gt;short&lt;/b&gt;",
    );
  });

  test("comments count as activity for the sort order `updated`", async () => {
    const { api, db, anchor, cabin } = await setup();
    db.$client.prepare("UPDATE assets SET updated_at = 1000 WHERE id = ?").run(anchor.id);
    db.$client.prepare("UPDATE assets SET updated_at = 2000 WHERE id = ?").run(cabin.id);
    const names = async () =>
      (await api("GET", "/search?sort=updated")).body.items.map((h: { name: string }) => h.name);
    expect(await names()).toEqual(["Cabin", "Anchor"]);
    await api("POST", `/assets/${anchor.id}/comments`, { body: "fresh" });
    expect(await names()).toEqual(["Anchor", "Cabin"]);
  });
});

describe("users", () => {
  test("GET /users with a prefix for @ completion; /auth/me names the kind", async () => {
    const { api, user } = await setup();
    const robin = user("robin", { isAdmin: true });
    user("comfy-bot", { kind: "agent" });
    user("anna"); // without membership: she is only in the list, her account touches no project.

    const res = await robin.request("GET", "/users?prefix=co");
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([
      {
        id: expect.any(String),
        handle: "comfy-bot",
        name: "comfy-bot",
        kind: "agent",
        lastActiveAt: null,
      },
    ]);
    const handles = async (query: string) =>
      (await api("GET", `/users${query}`)).body.items.map((u: { handle: string }) => u.handle);
    expect(await handles("")).toEqual(["anna", "comfy-bot", "robin"]);
    expect(await handles("?prefix=%40RO")).toEqual(["robin"]);
    expect(await handles("?limit=1")).toEqual(["anna"]);

    const me = await robin.request("GET", "/auth/me");
    expect(me.body.user).toMatchObject({ handle: "robin", kind: "human", isAdmin: true });
  });
});
