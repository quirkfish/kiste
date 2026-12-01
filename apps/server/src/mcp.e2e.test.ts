// The MCP endpoint over real HTTP, as an agent uses it: the SDK's MCP client on a running server, the file via a plain
// PUT to the presigned URL (like `curl -T`), in between a human in the web UI (REST with a session).
import { rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { testApp } from "./testing.ts";

let server: ReturnType<typeof serve>;
let baseUrl: string;
let t: ReturnType<typeof testApp>;

beforeAll(async () => {
  // The app needs its own address (KISTE_PUBLIC_URL) for the upload URLs, which is only fixed after the start.
  server = serve({ fetch: (req, env) => t.app.fetch(req, env), port: 0, hostname: "127.0.0.1" });
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = testApp({ publicUrl: baseUrl });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  t.db.$client.close();
  rmSync(dirname(t.dataDir), { recursive: true, force: true });
});

// Generous: slow CI runners hang for several seconds at times; the test makes about 20 requests.
const TIMEOUT_MS = 60_000;

test("agent via MCP: create an asset with description and tags, find by need (approved first), change tags", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Chime" });
  const { token } = t.token(t.agent("sound-bot").id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: the test reads arbitrary JSON results.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    expect(result.isError, content?.text).toBeFalsy();
    return JSON.parse(content?.text ?? "null");
  };

  try {
    const expanse = await call("create_asset", {
      project: "chime",
      name: "Expanse",
      description: "Calm background music for the space level",
      tags: ["music", "Style/Calm"],
    });
    expect(expanse.tags).toEqual(["music", "style/calm"]);
    const nebula = await call("create_asset", {
      project: "chime",
      name: "Nebula",
      description: "Calm and wide",
      tags: ["music"],
    });
    // Only a human can approve, and it needs a version: here with the admin token.
    const upload = await call("upload_version", {
      asset: nebula.ref,
      path: "n.txt",
      mime: "text/plain",
    });
    expect((await fetch(upload.url, { method: "PUT", body: "Nebula" })).status).toBe(201);
    await t.api("POST", `/assets/${nebula.id}/versions/1/status`, { status: "approved" });

    // By need: Expanse matches both words, Nebula only one, but it is approved and therefore comes first.
    const found = await call("search_assets", {
      q: "calm space",
      match: "any",
      sort: "approved",
    });
    expect(found.items.map((a: { ref: string }) => a.ref)).toEqual([nebula.ref, expanse.ref]);
    expect(found.items[1]).toMatchObject({
      description: "Calm background music for the space level",
      tags: ["music", "style/calm"],
    });

    const changed = await call("update_asset", {
      asset: expanse.ref,
      addTags: ["Space"],
      removeTags: ["style/calm"],
    });
    expect(changed.tags).toEqual(["music", "space"]);
    expect((await t.api("GET", `/assets/${expanse.id}`)).body.tags).toEqual(["music", "space"]);
  } finally {
    await client.close();
  }
});

test("agent via MCP: tools → asset → upload URL and PUT → feedback → resolve comment", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Moonbase" });
  const bot = t.agent("comfy-bot");
  const { token } = t.token(bot.id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: the test reads arbitrary JSON results.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    expect(result.isError, content?.text).toBeFalsy();
    return JSON.parse(content?.text ?? "null");
  };

  try {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toContain("upload_version");

    const asset = await call("create_asset", {
      project: "moonbase",
      name: "Anchor",
      idempotencyKey: "e2e-asset",
    });
    expect(asset).toMatchObject({
      ref: "moonbase/anchor",
      url: `${baseUrl}/p/moonbase/a/anchor`,
    });

    const upload = await call("upload_version", {
      asset: asset.ref,
      path: "anchor.txt",
      mime: "text/plain",
      note: "first draft",
    });
    expect(upload.url.startsWith(`${baseUrl}/api/v1/upload-intents/`)).toBe(true);
    // Like `curl -T`: without a token, without Content-Type.
    const put = await fetch(upload.url, {
      method: "PUT",
      body: new TextEncoder().encode("Anchor, Version 1"),
    });
    expect(put.status).toBe(201);
    const version = (await put.json()) as { id: string; number: number };
    expect(version.number).toBe(1);

    // Response lost? A second PUT says that the file arrived, and which version was created.
    const again = await fetch(upload.url, { method: "PUT", body: new TextEncoder().encode("x") });
    expect(again.status).toBe(403);
    expect(((await again.json()) as { error: unknown }).error).toMatchObject({
      code: "url_used",
      details: { kind: "version", versionId: version.id, ref: asset.ref, number: 1 },
    });

    // A human comments in the web UI (session, origin of this server).
    const anna = t.user("anna", { projects: { moonbase: "editor" } });
    const commented = await fetch(`${baseUrl}/api/v1/assets/${asset.id}/comments`, {
      method: "POST",
      headers: { Cookie: anna.cookie, Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Bitte **heller**" }),
    });
    expect(commented.status).toBe(201);
    const comment = (await commented.json()) as { id: string };
    // Open feedback only reports what happened before the request (milliseconds, see feedback.test.ts).
    await sleep(2);

    const feedback = await call("list_open_feedback", {});
    expect(feedback.items).toHaveLength(1);
    expect(feedback.items[0].threads).toMatchObject([
      { id: comment.id, comments: [{ author: "anna", body: "Bitte **heller**" }] },
    ]);

    const resolved = await call("resolve_comment", { commentId: comment.id, version: 1 });
    expect(resolved).toMatchObject({ state: "resolved", resolvedInVersion: 1 });
    await sleep(2);
    expect((await call("list_open_feedback", {})).items).toEqual([]);

    // A place (F-53): the human marks the line, the agent sees it including the quote and anchors itself.
    const pinned = await fetch(`${baseUrl}/api/v1/assets/${asset.id}/comments`, {
      method: "POST",
      headers: { Cookie: anna.cookie, Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        body: "Zu knapp",
        anchor: { kind: "lines", from: 1, quote: "Anchor, Version 1" },
      }),
    });
    expect(pinned.status).toBe(201);
    const pinnedId = ((await pinned.json()) as { id: string }).id;
    await sleep(2);
    const located = await call("list_open_feedback", {});
    expect(located.items[0].threads).toMatchObject([
      { id: pinnedId, anchor: { kind: "lines", from: 1, quote: "Anchor, Version 1" } },
    ]);
    // A text has no pixels.
    expect(Object.keys(located.items[0].threads[0])).not.toContain("anchorPx");
    expect(
      await call("add_comment", {
        asset: asset.ref,
        body: "My remark",
        anchor: { kind: "lines", from: 1, to: 1 },
      }),
    ).toMatchObject({ anchor: { kind: "lines", from: 1, to: 1 } });
    // A point does not fit a text: a readable error instead of a comment without a place.
    const refused = await client.callTool({
      name: "add_comment",
      arguments: { asset: asset.ref, body: "x", anchor: { kind: "point", x: 0.5, y: 0.5 } },
    });
    expect(refused.isError).toBe(true);
    expect((refused.content as { text: string }[])[0]?.text).toMatch(
      /^Error anchor_invalid \(HTTP 422\): /,
    );
  } finally {
    await client.close();
  }
});

test('agent via MCP: read the "None fits" decision, create a follow-up run with derivedFrom, report an invalid reference with the valid numbers', {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Ship" });
  const bot = t.agent("run-bot");
  const { token } = t.token(bot.id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: the test reads arbitrary JSON results.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    return { isError: result.isError, text: content?.text ?? "" };
  };
  // biome-ignore lint/suspicious/noExplicitAny: the test reads arbitrary JSON results.
  const ok = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await call(name, args);
    expect(result.isError, result.text).toBeFalsy();
    return JSON.parse(result.text);
  };

  try {
    const set = await ok("create_candidate_set", { project: "ship", name: "Run 1" });
    const { uploads } = await ok("add_candidates", {
      set: set.ref,
      candidates: [
        { path: "1.txt", mime: "text/plain" },
        { path: "2.txt", mime: "text/plain" },
      ],
    });
    expect(uploads).toHaveLength(2);
    for (const [i, upload] of uploads.entries()) {
      const put = await fetch(upload.url, { method: "PUT", body: `candidate ${i + 1}` });
      expect(put.status).toBe(201);
    }

    // A human decides in the web UI (session): "None fits" with reasons and a note.
    const berta = t.user("berta", { projects: { ship: "editor" } });
    const asBerta = (method: string, path: string, body: unknown) =>
      fetch(`${baseUrl}/api/v1${path}`, {
        method,
        headers: { Cookie: berta.cookie, Origin: baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const decided = await asBerta("PUT", `/candidate-sets/${set.id}/decision`, {
      kind: "none",
      reasons: ["style", "prompt"],
      note: "All too smooth",
    });
    expect(decided.status).toBe(200);
    await sleep(2);

    const feedback = await ok("list_open_feedback", {});
    expect(feedback.items).toHaveLength(1);
    expect(feedback.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "ship/run-1",
      decision: {
        kind: "none",
        pick: null,
        reasons: ["style", "prompt"],
        note: "All too smooth",
        by: "berta",
      },
    });

    // A reference to a candidate that does not exist: the error names the valid numbers, the item stays open.
    const wrong = await call("create_candidate_set", {
      project: "ship",
      name: "Run 2",
      derivedFrom: [{ ref: "ship/run-1", number: 99 }],
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("Error invalid (HTTP 422)");
    expect(wrong.text).toContain("has no candidate 99; there are 1 to 2");
    await sleep(2);
    expect((await ok("list_open_feedback", {})).items[0].decision).not.toBeNull();

    // The follow-up run names candidate 1 as its origin: the response names the chain, and the item is gone.
    const follow = await ok("create_candidate_set", {
      project: "ship",
      name: "Run 2",
      derivedFrom: [{ ref: "ship/run-1", number: 1 }],
    });
    expect(follow).toMatchObject({
      ref: "ship/run-2",
      derivedFrom: [{ ref: "ship/run-1", number: 1, name: "Run 1" }],
    });
    await sleep(2);
    expect((await ok("list_open_feedback", {})).items).toEqual([]);
  } finally {
    await client.close();
  }
});

test("agent via MCP: preview-glb hash-first: upload_rendition, PUT of the .glb, upload_version with renditions, PUT of the main file, download of the rendition", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Werft" });
  const { token } = t.token(t.agent("blender-bot").id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: the test reads arbitrary JSON results.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    expect(result.isError, content?.text).toBeFalsy();
    return JSON.parse(content?.text ?? "null");
  };

  try {
    const asset = await call("create_asset", { project: "werft", name: "Hull" });
    const glb = new TextEncoder().encode("glTF preview of the hull");
    const { uploads } = await call("upload_rendition", {
      files: [{ path: "hull.glb", mime: "model/gltf-binary" }],
    });
    // Like `curl -T`: without a token, without Content-Type; the response names the SHA-256.
    const blobPut = await fetch(uploads[0].url, { method: "PUT", body: glb });
    expect(blobPut.status).toBe(201);
    const blob = (await blobPut.json()) as { sha256: string; size: number; mime: string };
    expect(blob).toMatchObject({ size: glb.length, mime: "model/gltf-binary" });

    const upload = await call("upload_version", {
      asset: asset.ref,
      path: "hull.blend",
      mime: "application/x-blender",
      renditions: [{ kind: "preview-glb", sha256: blob.sha256 }],
    });
    const put = await fetch(upload.url, {
      method: "PUT",
      body: new TextEncoder().encode("BLENDER file"),
    });
    expect(put.status).toBe(201);

    const renditions = (await t.api("GET", `/assets/${asset.id}/versions/1/renditions`)).body;
    expect(renditions.items).toContainEqual(
      expect.objectContaining({ kind: "preview-glb", sha256: blob.sha256, source: "uploaded" }),
    );
    const download = await call("get_download_url", { asset: asset.ref, rendition: "preview-glb" });
    const fetched = await fetch(download.url);
    expect(fetched.status).toBe(200);
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(glb);
  } finally {
    await client.close();
  }
});
