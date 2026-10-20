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
    const anna = t.user("anna");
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
