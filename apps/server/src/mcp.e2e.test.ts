// Der MCP-Endpunkt über echtes HTTP, wie ein Agent ihn nutzt (#56): der MCP-Client des SDK an einem laufenden Server,
// die Datei per einfachem PUT an die vorsignierte URL (wie `curl -T`), dazwischen ein Mensch in der Web-UI (REST mit
// Session).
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
  // Die App braucht ihre eigene Adresse (KISTE_PUBLIC_URL) für die Upload-URLs, die erst nach dem Start feststeht.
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

// Großzügig: Der CI-Runner auf dem NAS hängt zeitweise mehrere Sekunden (siehe ci.yml); der Test macht rund 20 Requests.
const TIMEOUT_MS = 60_000;

test("Agent über MCP: Asset mit Beschreibung und Tags anlegen, nach Bedarf finden (Freigegebenes zuerst), Tags ändern", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Klang" });
  const { token } = t.token(t.agent("sound-bot").id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: Der Test liest beliebige JSON-Ergebnisse.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    expect(result.isError, content?.text).toBeFalsy();
    return JSON.parse(content?.text ?? "null");
  };

  try {
    const weite = await call("create_asset", {
      project: "klang",
      name: "Weite",
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
      tags: ["musik", "Stil/Ruhig"],
    });
    expect(weite.tags).toEqual(["musik", "stil/ruhig"]);
    const nebel = await call("create_asset", {
      project: "klang",
      name: "Nebel",
      description: "Ruhig und weit",
      tags: ["musik"],
    });
    // Freigeben kann nur ein Mensch, und es braucht eine Version: Hier mit dem Admin-Token.
    const upload = await call("upload_version", {
      asset: nebel.ref,
      path: "n.txt",
      mime: "text/plain",
    });
    expect((await fetch(upload.url, { method: "PUT", body: "Nebel" })).status).toBe(201);
    await t.api("POST", `/assets/${nebel.id}/versions/1/status`, { status: "approved" });

    // Nach Bedarf: Weite trifft beide Wörter, Nebel nur eines, ist aber freigegeben und steht deshalb vorn.
    const found = await call("search_assets", {
      q: "ruhig weltraum",
      match: "any",
      sort: "approved",
    });
    expect(found.items.map((a: { ref: string }) => a.ref)).toEqual([nebel.ref, weite.ref]);
    expect(found.items[1]).toMatchObject({
      description: "Ruhige Hintergrundmusik für das Weltraum-Level",
      tags: ["musik", "stil/ruhig"],
    });

    const changed = await call("update_asset", {
      asset: weite.ref,
      addTags: ["Weltraum"],
      removeTags: ["stil/ruhig"],
    });
    expect(changed.tags).toEqual(["musik", "weltraum"]);
    expect((await t.api("GET", `/assets/${weite.id}`)).body.tags).toEqual(["musik", "weltraum"]);
  } finally {
    await client.close();
  }
});

test("Agent über MCP: Werkzeuge → Asset → Upload-URL und PUT → Feedback → Kommentar erledigen", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Space Boys" });
  const bot = t.agent("comfy-bot");
  const { token } = t.token(bot.id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: Der Test liest beliebige JSON-Ergebnisse.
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
      project: "space-boys",
      name: "Anker",
      idempotencyKey: "e2e-asset",
    });
    expect(asset).toMatchObject({
      ref: "space-boys/anker",
      url: `${baseUrl}/p/space-boys/a/anker`,
    });

    const upload = await call("upload_version", {
      asset: asset.ref,
      path: "anker.txt",
      mime: "text/plain",
      note: "erster Wurf",
    });
    expect(upload.url.startsWith(`${baseUrl}/api/v1/upload-intents/`)).toBe(true);
    // Wie `curl -T`: ohne Token, ohne Content-Type.
    const put = await fetch(upload.url, {
      method: "PUT",
      body: new TextEncoder().encode("Anker, Version 1"),
    });
    expect(put.status).toBe(201);
    const version = (await put.json()) as { id: string; number: number };
    expect(version.number).toBe(1);

    // Antwort verloren? Ein zweiter PUT sagt, dass die Datei ankam, und welche Version entstand.
    const again = await fetch(upload.url, { method: "PUT", body: new TextEncoder().encode("x") });
    expect(again.status).toBe(403);
    expect(((await again.json()) as { error: unknown }).error).toMatchObject({
      code: "url_used",
      details: { kind: "version", versionId: version.id, ref: asset.ref, number: 1 },
    });

    // Ein Mensch kommentiert in der Web-UI (Session, Origin dieses Servers).
    const anna = t.user("anna", { projects: { "space-boys": "editor" } });
    const commented = await fetch(`${baseUrl}/api/v1/assets/${asset.id}/comments`, {
      method: "POST",
      headers: { Cookie: anna.cookie, Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({ body: "Bitte **heller**" }),
    });
    expect(commented.status).toBe(201);
    const comment = (await commented.json()) as { id: string };
    // Offenes Feedback meldet nur, was vor dem Abruf geschah (Millisekunden, siehe feedback.test.ts).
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

    // Ein Ort (F-53): Der Mensch markiert die Zeile, der Agent sieht sie samt Zitat und verortet selbst.
    const pinned = await fetch(`${baseUrl}/api/v1/assets/${asset.id}/comments`, {
      method: "POST",
      headers: { Cookie: anna.cookie, Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        body: "Zu knapp",
        anchor: { kind: "lines", from: 1, quote: "Anker, Version 1" },
      }),
    });
    expect(pinned.status).toBe(201);
    const pinnedId = ((await pinned.json()) as { id: string }).id;
    await sleep(2);
    const located = await call("list_open_feedback", {});
    expect(located.items[0].threads).toMatchObject([
      { id: pinnedId, anchor: { kind: "lines", from: 1, quote: "Anker, Version 1" } },
    ]);
    // Ein Text hat keine Pixel.
    expect(Object.keys(located.items[0].threads[0])).not.toContain("anchorPx");
    expect(
      await call("add_comment", {
        asset: asset.ref,
        body: "Meine Anmerkung",
        anchor: { kind: "lines", from: 1, to: 1 },
      }),
    ).toMatchObject({ anchor: { kind: "lines", from: 1, to: 1 } });
    // Ein Punkt passt nicht zu einem Text: ein lesbarer Fehler statt eines Kommentars ohne Ort.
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

test("Agent über MCP: Ausgang „Keiner passt“ lesen, Folgelauf mit derivedFrom anlegen, ungültigen Verweis (#99) mit den gültigen Nummern melden", {
  timeout: TIMEOUT_MS,
}, async () => {
  await t.api("POST", "/projects", { name: "Schiff" });
  const bot = t.agent("lauf-bot");
  const { token } = t.token(bot.id);
  const client = new Client({ name: "kiste-e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  // biome-ignore lint/suspicious/noExplicitAny: Der Test liest beliebige JSON-Ergebnisse.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    return { isError: result.isError, text: content?.text ?? "" };
  };
  // biome-ignore lint/suspicious/noExplicitAny: Der Test liest beliebige JSON-Ergebnisse.
  const ok = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await call(name, args);
    expect(result.isError, result.text).toBeFalsy();
    return JSON.parse(result.text);
  };

  try {
    const set = await ok("create_candidate_set", { project: "schiff", name: "Lauf 1" });
    const { uploads } = await ok("add_candidates", {
      set: set.ref,
      candidates: [
        { path: "1.txt", mime: "text/plain" },
        { path: "2.txt", mime: "text/plain" },
      ],
    });
    expect(uploads).toHaveLength(2);
    for (const [i, upload] of uploads.entries()) {
      const put = await fetch(upload.url, { method: "PUT", body: `Kandidat ${i + 1}` });
      expect(put.status).toBe(201);
    }

    // Ein Mensch sichtet in der Web-UI (Session): Kandidat 1 ist ein Favorit, dann „Keiner passt“ mit Gründen und Notiz.
    const berta = t.user("berta", { projects: { schiff: "editor" } });
    const asBerta = (method: string, path: string, body: unknown) =>
      fetch(`${baseUrl}/api/v1${path}`, {
        method,
        headers: { Cookie: berta.cookie, Origin: baseUrl, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const detail = (await (
      await fetch(`${baseUrl}/api/v1/candidate-sets/${set.id}`, {
        headers: { Cookie: berta.cookie },
      })
    ).json()) as {
      candidates: { id: string }[];
    };
    const marked = await asBerta("PATCH", `/candidate-sets/${set.id}/candidates`, {
      ids: [detail.candidates[0]?.id],
      mark: "favorite",
    });
    expect(marked.status).toBe(200);
    const decided = await asBerta("PUT", `/candidate-sets/${set.id}/outcome`, {
      outcome: "none",
      reasons: ["style", "prompt"],
      note: "Alle zu glatt",
    });
    expect(decided.status).toBe(200);
    await sleep(2);

    const feedback = await ok("list_open_feedback", {});
    expect(feedback.items).toHaveLength(1);
    expect(feedback.items[0]).toMatchObject({
      kind: "candidate_set",
      ref: "schiff/lauf-1",
      outcome: {
        kind: "none",
        reasons: ["style", "prompt"],
        note: "Alle zu glatt",
        basis: [1],
        by: "berta",
      },
    });

    // Ein Verweis auf einen Kandidaten, den es nicht gibt: Der Fehler nennt die gültigen Nummern, der Punkt bleibt offen.
    const wrong = await call("create_candidate_set", {
      project: "schiff",
      name: "Lauf 2",
      derivedFrom: [{ ref: "schiff/lauf-1", number: 99 }],
    });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("Error invalid (HTTP 422)");
    expect(wrong.text).toContain("hat keinen Kandidaten 99; vorhanden sind 1 bis 2");
    await sleep(2);
    expect((await ok("list_open_feedback", {})).items[0].outcome).not.toBeNull();

    // Der Folgelauf nennt Kandidat 1 als Ursprung: Die Antwort nennt die Kette, und der Punkt ist weg.
    const follow = await ok("create_candidate_set", {
      project: "schiff",
      name: "Lauf 2",
      derivedFrom: [{ ref: "schiff/lauf-1", number: 1 }],
    });
    expect(follow).toMatchObject({
      ref: "schiff/lauf-2",
      derivedFrom: [{ ref: "schiff/lauf-1", number: 1, name: "Lauf 1" }],
    });
    await sleep(2);
    // Die Sichtung (Favorit 1) bleibt, der Ausgang nicht.
    const after = (await ok("list_open_feedback", {})).items;
    expect(after).toHaveLength(1);
    expect(after[0].outcome).toBeNull();
    expect(after[0].marks).toHaveLength(1);
  } finally {
    await client.close();
  }
});

test("Agent über MCP: preview-glb hash-first (#182): upload_rendition, PUT der .glb, upload_version mit renditions, PUT der Hauptdatei, Download der Rendition", {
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
  // biome-ignore lint/suspicious/noExplicitAny: Der Test liest beliebige JSON-Ergebnisse.
  const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const result = await client.callTool({ name, arguments: args });
    const [content] = result.content as { type: string; text: string }[];
    expect(result.isError, content?.text).toBeFalsy();
    return JSON.parse(content?.text ?? "null");
  };

  try {
    const asset = await call("create_asset", { project: "werft", name: "Rumpf" });
    const glb = new TextEncoder().encode("glTF-Vorschau des Rumpfs");
    const { uploads } = await call("upload_rendition", {
      files: [{ path: "rumpf.glb", mime: "model/gltf-binary" }],
    });
    // Wie `curl -T`: ohne Token, ohne Content-Type; die Antwort nennt den SHA-256.
    const blobPut = await fetch(uploads[0].url, { method: "PUT", body: glb });
    expect(blobPut.status).toBe(201);
    const blob = (await blobPut.json()) as { sha256: string; size: number; mime: string };
    expect(blob).toMatchObject({ size: glb.length, mime: "model/gltf-binary" });

    const upload = await call("upload_version", {
      asset: asset.ref,
      path: "rumpf.blend",
      mime: "application/x-blender",
      renditions: [{ kind: "preview-glb", sha256: blob.sha256 }],
    });
    const put = await fetch(upload.url, {
      method: "PUT",
      body: new TextEncoder().encode("BLENDER-Datei"),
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
