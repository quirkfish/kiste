import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Asset } from "@kiste/api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  sha256Of,
  TOKEN,
  tempDir,
  VERSION,
  withFakeTime,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

/**
 * Ein Server, der Blobs nach ihrem Hash annimmt (`PUT /blobs`), `GET /assets/by-ref` für `asset` beantwortet und Versionen
 * bzw. Assets anlegt. `onCreate` greift in das Anlegen ein (etwa mit einem verlorenen Antwort).
 */
function pushServer(
  options: {
    asset?: Asset;
    onCreate?: (request: Recorded, n: number) => Response | Promise<Response> | undefined;
  } = {},
) {
  const { asset = ASSET, onCreate } = options;
  let creates = 0;
  const create = (request: Recorded, respond: (body: Record<string, unknown>) => Response) => {
    const early = onCreate?.(request, ++creates);
    return early ?? respond(JSON.parse(request.body.toString()));
  };
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === asset.ref
        ? json(asset)
        : json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404),
    [`PUT ${API}/blobs`]: (r) =>
      json(
        { sha256: sha256Of(r.body), size: r.body.length, mime: r.headers.get("content-type") },
        201,
      ),
    [`POST ${API}/assets/${asset.id}/versions`]: (r) =>
      create(r, (body) => json({ ...VERSION, number: 3, ...body }, 201)),
    [`POST ${API}/assets`]: (r) =>
      create(r, (body) =>
        json(
          {
            ...ASSET,
            ref: "space/neu",
            slug: "neu",
            url: `${SERVER}/p/space/a/neu`,
            currentVersion: 1,
            name: body.name,
            description: body.description ?? "",
            tags: body.tags ?? [],
          },
          201,
        ),
      ),
  });
}

/** Dateien in einem Temp-Verzeichnis, das nach dem Test verschwindet; liefert die Pfade. */
function files(contents: Record<string, string | Uint8Array>) {
  const dir = tempDir();
  const paths: Record<string, string> = {};
  for (const [name, data] of Object.entries(contents)) {
    const path = join(dir, name);
    writeFileSync(path, data);
    paths[name] = path;
  }
  return { dir, paths };
}

const jsonBody = (request: Recorded | undefined) => JSON.parse(request?.body.toString() ?? "null");
const only = (requests: Recorded[], method: string, path: string) =>
  requests.filter((r) => r.method === method && r.path === path);

describe("push --asset", () => {
  test("lädt die Datei hoch und legt eine Version an: Hash, Rolle, Notiz, Metadaten, Herkunft", async () => {
    const { paths, dir } = files({
      "anker.png": "PNG-Bytes",
      "meta.json": '{"tool": "blender"}',
    });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["anker.png"] ?? "",
        "--asset",
        "space/anker",
        "--note",
        "größer",
        "--meta",
        '{"seed": 7}',
        "--provenance",
        `@${join(dir, "meta.json")}`,
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Pushed anker.png to space/anker as version 3 (9 B)\nWeb UI: http://kiste.test:3000/p/space/a/anker\n",
    );
    expect(result.stderr).toBe("Uploading anker.png (9 B)…\n");

    // Erst das Asset über die Referenz, dann der Blob mit dem MIME-Typ aus der Endung, dann die Version.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `PUT ${API}/blobs`,
      `POST ${API}/assets/a1/versions`,
    ]);
    expect(requests[0]?.query.get("ref")).toBe("space/anker");
    expect(requests[1]?.headers.get("content-type")).toBe("image/png");
    expect(requests[1]?.body.toString()).toBe("PNG-Bytes");
    expect(jsonBody(requests[2])).toEqual({
      files: [{ path: "anker.png", sha256: sha256Of("PNG-Bytes"), role: "main" }],
      note: "größer",
      metadata: { seed: 7 },
      provenance: { tool: "blender" },
    });
    for (const request of requests) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    }
  });

  test("--json: die angelegte Version, wie die API sie liefert; stderr bleibt leer", async () => {
    const { paths } = files({ "anker.glb": "GLB" });
    const { fetch } = pushServer();
    const result = await kiste(
      ["push", paths["anker.glb"] ?? "", "--asset", "space/anker", "--json"],
      {
        env,
        fetch,
      },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ...VERSION,
      number: 3,
      files: [{ path: "anker.glb", sha256: sha256Of("GLB"), role: "main" }],
    });
    expect(result.stderr).toBe("");
  });

  test("--quiet: keine Ausgabe, nur der Exit-Code", async () => {
    const { paths } = files({ "a.txt": "x" });
    const result = await kiste(
      ["push", paths["a.txt"] ?? "", "--asset", "space/anker", "--quiet"],
      {
        env,
        fetch: pushServer().fetch,
      },
    );
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: "" });
  });

  test("eine .blend mit --rendition preview-glb=…: beide Dateien hoch, die Rendition mit ihrem Hash an der Version", async () => {
    const { paths } = files({ "modell.blend": "BLENDER-v400", "vorschau.glb": "glTF-Bytes" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["modell.blend"] ?? "",
        "--asset",
        "space/anker",
        "--rendition",
        `preview-glb=${paths["vorschau.glb"]}`,
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Renditions: preview-glb");

    const uploads = only(requests, "PUT", `${API}/blobs`);
    expect(uploads.map((u) => [u.headers.get("content-type"), u.body.toString()])).toEqual([
      ["model/gltf-binary", "glTF-Bytes"],
      ["application/x-blender", "BLENDER-v400"],
    ]);
    const created = jsonBody(requests.at(-1));
    expect(created.files).toEqual([
      { path: "modell.blend", sha256: sha256Of("BLENDER-v400"), role: "main" },
    ]);
    expect(created.renditions).toEqual([{ kind: "preview-glb", sha256: sha256Of("glTF-Bytes") }]);
  });

  test("ein Kandidaten-Set bricht mit Hinweis auf `kiste set add` ab: Exit 1, nichts hochgeladen", async () => {
    const set = { ...ASSET, kind: "candidate_set", ref: "space/entwuerfe", currentVersion: null };
    const { fetch, requests } = pushServer({ asset: set as Asset });
    const { paths } = files({ "a.png": "x" });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/entwuerfe"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("space/entwuerfe is a candidate set");
    expect(result.stderr).toContain('"kiste set add"');
    expect(result.stderr).toContain("Nothing was uploaded");
    // Nur das Auflösen der Referenz: kein PUT, kein POST.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET ${API}/assets/by-ref`]);

    const machine = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/entwuerfe", "--json"],
      { env, fetch },
    );
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout).error.code).toBe("candidate_set");
    expect(machine.stderr).toBe("");
  });

  test("ein unbekanntes Asset: Exit 1 mit klarer Meldung, nichts hochgeladen", async () => {
    const { fetch, requests } = pushServer();
    const { paths } = files({ "a.png": "x" });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/gibtsnicht"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Asset space/gibtsnicht not found");
    expect(requests).toHaveLength(1);
  });

  test("Antwort auf das Anlegen geht verloren: dieselbe Anfrage mit demselben Idempotency-Key, der Blob nur einmal hoch", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      // Der Server hat angelegt, die Antwort kommt nie an.
      onCreate: (_, n) => {
        if (n === 1) throw new TypeError("fetch failed");
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], { env, fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(requests, "POST", `${API}/assets/a1/versions`);
    expect(posts).toHaveLength(2);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(key);
    expect(posts[1]?.body.equals(posts[0]?.body ?? Buffer.alloc(0))).toBe(true);
    expect(only(requests, "PUT", `${API}/blobs`)).toHaveLength(1);
  });

  test("--idempotency-key: ein neuer Lauf nach einem Fehler schickt denselben Schlüssel", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer();
    const argv = [
      "push",
      paths["a.png"] ?? "",
      "--asset",
      "space/anker",
      "--idempotency-key",
      "lauf-1",
    ];
    await kiste(argv, { env, fetch });
    await kiste(argv, { env, fetch });
    expect(
      only(requests, "POST", `${API}/assets/a1/versions`).map((r) =>
        r.headers.get("idempotency-key"),
      ),
    ).toEqual(["lauf-1", "lauf-1"]);
    // Ohne Angabe bekommt jeder Lauf einen eigenen Schlüssel.
    await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], { env, fetch });
    await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], { env, fetch });
    const keys = only(requests, "POST", `${API}/assets/a1/versions`).map((r) =>
      r.headers.get("idempotency-key"),
    );
    expect(new Set(keys).size).toBe(3);
  });

  test("derselbe Schlüssel mit anderem Inhalt: verständliche Meldung statt des deutschen Satzes", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () =>
        json(
          {
            error: {
              code: "idempotency_key_reused",
              message: "Schlüssel gehört zu anderer Anfrage",
            },
          },
          422,
        ),
    });
    const result = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anker", "--idempotency-key", "k"],
      { env, fetch },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      "kiste: This idempotency key was already used for a different request. Use a new key for a new upload. (HTTP 422)\n",
    );
    expect(result.stderr).not.toContain("Schlüssel gehört");
  });

  test("Strg+C: der Upload endet mit „Cancelled“, Exit 1, es wird nichts angelegt", async () => {
    const { paths } = files({ "a.png": "x" });
    const controller = new AbortController();
    const { fetch, requests } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () => json(ASSET),
      // Der Server antwortet nie auf den Blob; erst der Abbruch beendet die Anfrage.
      [`PUT ${API}/blobs`]: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], {
      env,
      fetch,
      signal: controller.signal,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(
      /^kiste: Cancelled\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.$/m,
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "PUT"]);
  });

  test("Strg+C oder Zeitüberschreitung beim Anlegen: Die Meldung nennt den Schlüssel, die Anfrage kann angekommen sein", async () => {
    const { paths } = files({ "a.png": "x" });
    for (const [target, created] of [
      [["--asset", "space/anker"], `${API}/assets/a1/versions`],
      [["--new", "space"], `${API}/assets`],
    ] as const) {
      const controller = new AbortController();
      const { fetch, requests } = pushServer({
        // Der Server hat die Anfrage, antwortet aber nicht, bevor Strg+C kommt.
        onCreate: () => {
          controller.abort();
          return new Promise<Response>(() => {});
        },
      });
      const cancelled = await kiste(["push", paths["a.png"] ?? "", ...target, "--json"], {
        env,
        fetch,
        signal: controller.signal,
      });
      expect(cancelled.code).toBe(1);
      const [post] = only(requests, "POST", created);
      const key = post?.headers.get("idempotency-key");
      expect(key).toMatch(/^[0-9a-f]{32}$/);
      expect(JSON.parse(cancelled.stdout).error).toEqual({
        code: "cancelled",
        message: `Cancelled. Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
      });
    }

    // Die Frist eines Aufrufs lässt sich im Test nicht abwarten; der Fehler, den `fetch` bei ihr wirft, genügt.
    const { fetch } = pushServer({
      onCreate: () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      },
    });
    const late = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], {
      env,
      fetch,
    });
    expect(late.code).toBe(1);
    expect(late.stderr).toMatch(
      /^kiste: .* did not answer in time\. Run the same command again with --idempotency-key [0-9a-f]{32} to be sure nothing is created twice\.$/m,
    );

    // Mit eigenem Schlüssel kennt der Aufrufer ihn schon: kein Hinweis.
    const controller = new AbortController();
    const given = pushServer({
      onCreate: () => {
        controller.abort();
        return new Promise<Response>(() => {});
      },
    });
    const own = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anker", "--idempotency-key", "mein-lauf"],
      { env, fetch: given.fetch, signal: controller.signal },
    );
    expect(own.stderr).toContain("kiste: Cancelled\n");
    expect(own.stderr).not.toContain("--idempotency-key");
  });

  test("--json nennt den Code des Servers als serverCode, auch nach den eigenen Meldungen der CLI", async () => {
    const { paths } = files({ "a.png": "x" });
    const scope = pushServer({
      onCreate: () =>
        json(
          { error: { code: "insufficient_scope", message: "Dem Token fehlt der Scope „write“" } },
          403,
        ),
    });
    const forbidden = await kiste(
      ["push", paths["a.png"] ?? "", "--asset", "space/anker", "--json"],
      { env, fetch: scope.fetch },
    );
    expect(JSON.parse(forbidden.stdout).error).toEqual({
      code: "forbidden",
      message: "Not allowed (HTTP 403): Dem Token fehlt der Scope „write“",
      serverCode: "insufficient_scope",
    });
    // 404 beim Anlegen eines Assets bekommt eine eigene Meldung; der Code des Servers bleibt.
    const missing = pushServer({
      onCreate: () =>
        json({ error: { code: "not_found", message: "Projekt nicht gefunden" } }, 404),
    });
    const unknown = await kiste(["push", paths["a.png"] ?? "", "--new", "gibts", "--json"], {
      env,
      fetch: missing.fetch,
    });
    expect(JSON.parse(unknown.stdout).error).toEqual({
      code: "not_found",
      message: "Project gibts not found. Check the project slug and that your token may use it.",
      serverCode: "not_found",
    });
    // Ohne Code vom Server (Seite eines Proxys) gibt es keinen serverCode.
    const proxy = pushServer({
      onCreate: () => new Response("<html>Proxy</html>", { status: 500 }),
    });
    const failed = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker", "--json"], {
      env,
      fetch: proxy.fetch,
    });
    expect(JSON.parse(failed.stdout).error).toEqual({
      code: "server",
      message: `${SERVER} answered HTTP 500`,
    });
  });

  test("das Token steht in keiner Ausgabe, auch wenn der Server es zitiert", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () => json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(
        ["push", paths["a.png"] ?? "", "--asset", "space/anker", ...extra],
        {
          env,
          fetch,
        },
      );
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).toContain("HTTP 500");
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });

  test("der Server ist dauerhaft weg: nach dem Budget (7 Versuche) Exit 1 mit dem Grund und dem Schlüssel für einen neuen Lauf", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      // Jede Antwort auf das Anlegen geht verloren; ob der Server angelegt hat, weiß niemand.
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker", "--json"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    const posts = only(requests, "POST", `${API}/assets/a1/versions`);
    expect(posts).toHaveLength(7);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(new Set(posts.map((r) => r.headers.get("idempotency-key")))).toEqual(new Set([key]));
    expect(JSON.parse(result.stdout).error).toEqual({
      code: "network",
      message: `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure nothing is created twice.`,
    });
    expect(result.stderr).toBe("");

    // Mit eigenem Schlüssel kennt der Aufrufer ihn schon: kein Hinweis.
    const given = await withFakeTime(() =>
      kiste(
        ["push", paths["a.png"] ?? "", "--asset", "space/anker", "--idempotency-key", "mein-lauf"],
        { env, fetch },
      ),
    );
    expect(given.stderr).toContain(`Cannot connect to ${SERVER} (ECONNRESET)`);
    expect(given.stderr).not.toContain("--idempotency-key");
  });

  test("endet die Meldung schon mit einem Punkt, folgt der Hinweis ohne zweiten", async () => {
    const { paths } = files({ "a.png": "x" });
    // Kein JSON, sondern die Seite eines Proxys: ein Protokollfehler, der wiederholt wird.
    const { fetch } = pushServer({
      onCreate: () => new Response("<html>Proxy</html>", { status: 200 }),
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(
      `${SERVER} did not answer like a Kiste server. Check the server URL. Run the same command again with --idempotency-key `,
    );
    expect(result.stderr).not.toContain("..");
  });

  test("ein endgültiger Fehler (hier 422) bekommt keinen Hinweis auf einen neuen Lauf", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () => json({ error: { code: "invalid", message: "Ungültig" } }, 422),
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--asset", "space/anker"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("HTTP 422: Ungültig");
    expect(result.stderr).not.toContain("--idempotency-key");
  });
});

describe("push --new", () => {
  test("legt Asset und erste Version mit einem Aufruf an; der Name kommt aus dem Dateinamen", async () => {
    const { paths } = files({ "rumpf.v2.glb": "GLB" });
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", paths["rumpf.v2.glb"] ?? "", "--new", "space"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created space/neu from rumpf.v2.glb (3 B), version 1\nWeb UI: http://kiste.test:3000/p/space/a/neu\n",
    );
    // Kein Auflösen einer Referenz: ein Aufruf nach dem Blob.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `PUT ${API}/blobs`,
      `POST ${API}/assets`,
    ]);
    expect(requests[1]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(jsonBody(requests[1])).toEqual({
      project: "space",
      name: "rumpf.v2",
      version: { files: [{ path: "rumpf.v2.glb", sha256: sha256Of("GLB"), role: "main" }] },
    });
  });

  test("--name, --note, --rendition und --json", async () => {
    const { paths } = files({ "m.blend": "B", "p.glb": "G" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["m.blend"] ?? "",
        "--new",
        "space",
        "--name",
        "Mein Modell",
        "--note",
        "erste",
        "--rendition",
        `preview-glb=${paths["p.glb"]}`,
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ref: "space/neu", name: "Mein Modell" });
    expect(jsonBody(requests.at(-1))).toMatchObject({
      name: "Mein Modell",
      version: {
        note: "erste",
        renditions: [{ kind: "preview-glb", sha256: sha256Of("G") }],
      },
    });
  });

  test("--description und --tag (mehrfach): Beschreibung und Tags gehen mit dem Asset in einem Aufruf an den Server, die Tags normalisiert und ohne Doppelte", async () => {
    const { paths } = files({ "wolke.png": "PNG" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["wolke.png"] ?? "",
        "--new",
        "space",
        "--description",
        "Ruhig und weit",
        "--tag",
        "Stil/Rost",
        "--tag",
        "schiff",
        "--tag",
        "stil/rost",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Created space/neu from wolke.png (3 B), version 1\nWeb UI: http://kiste.test:3000/p/space/a/neu\nTags: stil/rost, schiff\n",
    );
    // Ein Aufruf legt alles an: kein zweiter Aufruf für die Tags.
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `PUT ${API}/blobs`,
      `POST ${API}/assets`,
    ]);
    expect(jsonBody(requests[1])).toEqual({
      project: "space",
      name: "wolke",
      description: "Ruhig und weit",
      tags: ["stil/rost", "schiff"],
      version: { files: [{ path: "wolke.png", sha256: sha256Of("PNG"), role: "main" }] },
    });
  });

  test("--description @datei liest den Text aus der Datei; --json zeigt Beschreibung und Tags des angelegten Assets", async () => {
    const { paths } = files({ "wolke.png": "PNG", "text.md": "Ruhig und weit\n" });
    const { fetch, requests } = pushServer();
    const result = await kiste(
      [
        "push",
        paths["wolke.png"] ?? "",
        "--new",
        "space",
        "--description",
        `@${paths["text.md"]}`,
        "--tag",
        "schiff",
        "--json",
      ],
      { env, fetch },
    );
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ref: "space/neu",
      description: "Ruhig und weit",
      tags: ["schiff"],
    });
    expect(jsonBody(requests.at(-1))).toMatchObject({
      description: "Ruhig und weit",
      tags: ["schiff"],
    });
  });

  test("ohne --description und --tag fehlen beide im Aufruf, und es gibt keine Zeile Tags", async () => {
    const { paths } = files({ "wolke.png": "PNG" });
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", paths["wolke.png"] ?? "", "--new", "space"], {
      env,
      fetch,
    });
    expect(result.stdout).not.toContain("Tags:");
    expect(Object.keys(jsonBody(requests.at(-1)))).toEqual(["project", "name", "version"]);
  });

  test("ein unbekanntes Projekt: Exit 1 mit klarer Meldung", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch } = pushServer({
      onCreate: () =>
        json({ error: { code: "not_found", message: "Projekt nicht gefunden" } }, 404),
    });
    const result = await kiste(["push", paths["a.png"] ?? "", "--new", "nirgends"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "Uploading a.png (1 B)…\nkiste: Project nirgends not found. Check the project slug and that your token may use it.\n",
    );
  });

  test("das Asset wird nie angelegt, weil der Server weg ist: der Hinweis nennt den Schlüssel des Aufrufs", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      onCreate: () => {
        throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--new", "space"], { env, fetch }),
    );
    expect(result.code).toBe(1);
    const posts = only(requests, "POST", `${API}/assets`);
    expect(posts).toHaveLength(7);
    const key = posts[0]?.headers.get("idempotency-key");
    expect(result.stderr).toContain(
      `Cannot connect to ${SERVER} (ECONNRESET). Run the same command again with --idempotency-key ${key} to be sure`,
    );
  });

  test("Antwort auf das Anlegen geht verloren: derselbe Schlüssel, ein Asset", async () => {
    const { paths } = files({ "a.png": "x" });
    const { fetch, requests } = pushServer({
      onCreate: (_, n) => {
        if (n === 1) throw new TypeError("fetch failed");
      },
    });
    const result = await withFakeTime(() =>
      kiste(["push", paths["a.png"] ?? "", "--new", "space"], { env, fetch }),
    );
    expect(result.code).toBe(0);
    const posts = only(requests, "POST", `${API}/assets`);
    expect(posts).toHaveLength(2);
    expect(posts[0]?.headers.get("idempotency-key")).toMatch(/^[0-9a-f]{32}$/);
    expect(posts[1]?.headers.get("idempotency-key")).toBe(posts[0]?.headers.get("idempotency-key"));
  });
});

describe("push: Aufruffehler (Exit 2, ohne Anfrage)", () => {
  const dirs = () => {
    const { dir, paths } = files({
      "a.png": "x",
      "leer.png": "",
      "kaputt.json": "{nope",
      "liste.json": "[1]",
    });
    mkdirSync(join(dir, "ordner"));
    return { dir, a: paths["a.png"] ?? "", paths };
  };

  test.each([
    ["ohne Ziel", (a: string) => ["push", a], /Say where the file goes/],
    ["mit beiden Zielen", (a: string) => ["push", a, "--asset", "p/a", "--new", "p"], /Say where/],
    [
      "--name ohne --new",
      (a: string) => ["push", a, "--asset", "p/a", "--name", "x"],
      /--name only goes with --new/,
    ],
    [
      "--description ohne --new",
      (a: string) => ["push", a, "--asset", "p/a", "--description", "x"],
      /--description only goes with --new/,
    ],
    [
      "--tag ohne --new",
      (a: string) => ["push", a, "--asset", "p/a", "--tag", "x"],
      /--tag only goes with --new/,
    ],
    [
      "--tag ungültig",
      (a: string) => ["push", a, "--new", "p", "--tag", "gut", "--tag", "kaputt?"],
      /--tag: "kaputt\?" is not a valid tag/,
    ],
    [
      "--tag leer",
      (a: string) => ["push", a, "--new", "p", "--tag", ""],
      /--tag: "" is not a valid tag/,
    ],
    [
      "--description aus unlesbarer Datei",
      (a: string) => ["push", a, "--new", "p", "--description", "@/gibt/es/nicht.txt"],
      /--description: cannot read the file/,
    ],
    ["--new leer", (a: string) => ["push", a, "--new", ""], /--new needs the project/],
    ["--new nur Leerzeichen", (a: string) => ["push", a, "--new", "  "], /--new needs the project/],
    [
      "--name leer",
      (a: string) => ["push", a, "--new", "p", "--name", ""],
      /--name must not be empty/,
    ],
    [
      "--name nur Leerzeichen",
      (a: string) => ["push", a, "--new", "p", "--name", " \t"],
      /--name must not be empty/,
    ],
    ["ohne Datei", () => ["push", "--asset", "p/a"], /exactly one argument/],
    ["zwei Dateien", (a: string) => ["push", a, a, "--asset", "p/a"], /exactly one argument/],
    [
      "Referenz ohne Schrägstrich",
      (a: string) => ["push", a, "--asset", "anker"],
      /project\/asset/,
    ],
    [
      "Referenz mit zu vielen Teilen",
      (a: string) => ["push", a, "--asset", "a/b/c"],
      /project\/asset/,
    ],
    [
      "Schlüssel mit Leerzeichen",
      (a: string) => ["push", a, "--asset", "p/a", "--idempotency-key", "a b"],
      /idempotency-key must be/,
    ],
    [
      "Rendition ohne Datei",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "preview-glb"],
      /<kind>=<file>/,
    ],
    [
      "Rendition ohne Art",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "=x.glb"],
      /<kind>=<file>/,
    ],
    [
      "Rendition mit ungültiger Art",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "Preview_GLB=x.glb"],
      /not a valid kind/,
    ],
    [
      "Rendition ohne vorhandene Datei",
      (a: string) => ["push", a, "--asset", "p/a", "--rendition", "preview-glb=/gibt/es/nicht.glb"],
      /is not a file/,
    ],
    [
      "dieselbe Rendition-Art zweimal",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--rendition",
        `x=${a}`,
        "--rendition",
        `x=${a}`,
      ],
      /given twice/,
    ],
    [
      "--meta kein JSON",
      (a: string) => ["push", a, "--asset", "p/a", "--meta", "{nope"],
      /--meta is not valid JSON/,
    ],
    [
      "--meta kein Objekt",
      (a: string) => ["push", a, "--asset", "p/a", "--meta", "[1]"],
      /must be a JSON object/,
    ],
    [
      "--provenance mit einer ganzen Zahl über 2^53 (ein Seed): als Zeichenkette schreiben",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--provenance",
        '{"seed": 18446744073709551615}',
      ],
      /--provenance has the integer 18446744073709551615.*Write such numbers, e\.g\. a seed, as strings/,
    ],
    [
      "--meta mit einer ganzen Zahl über 2^53, auch verschachtelt und negativ",
      (a: string) => [
        "push",
        a,
        "--asset",
        "p/a",
        "--meta",
        '{"a": {"b": [1, -9007199254740993]}}',
      ],
      /--meta has the integer -9007199254740993/,
    ],
    [
      "--provenance aus unlesbarer Datei",
      (a: string) => ["push", a, "--asset", "p/a", "--provenance", "@/gibt/es/nicht.json"],
      /cannot read the file/,
    ],
  ])("%s", async (_, argv, message) => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const result = await kiste(argv(a), { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(message);
    expect(requests).toEqual([]);
  });

  test("Datei fehlt, ist ein Verzeichnis oder leer", async () => {
    const { dir } = dirs();
    const { fetch, requests } = pushServer();
    for (const [path, message] of [
      [join(dir, "fehlt.png"), /is not a file/],
      [join(dir, "ordner"), /is not a file/],
      [join(dir, "leer.png"), /is empty/],
    ] as const) {
      const result = await kiste(["push", path, "--asset", "space/anker"], { env, fetch });
      expect(result.code).toBe(2);
      expect(result.stderr).toMatch(message);
    }
    expect(requests).toEqual([]);
  });

  test("--meta @datei mit kaputtem JSON nennt die Datei, nie den Inhalt", async () => {
    const { dir, a } = dirs();
    const result = await kiste(
      ["push", a, "--asset", "p/a", "--meta", `@${join(dir, "kaputt.json")}`],
      { env },
    );
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("kaputt.json");
    expect(result.stderr).not.toContain("nope");
  });

  test("große Zahlen als Zeichenkette, Gleitkommazahlen und die größte sichere ganze Zahl gehen durch, unverändert", async () => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const provenance =
      '{"seed": "18446744073709551615", "cfg": 7.5, "big": 1e30, "max": 9007199254740991}';
    const result = await kiste(["push", a, "--asset", "space/anker", "--provenance", provenance], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(jsonBody(requests.at(-1)).provenance).toEqual({
      seed: "18446744073709551615",
      cfg: 7.5,
      big: 1e30,
      max: 9007199254740991,
    });
  });

  test("ohne Anmeldung: Exit 1, nichts gesendet", async () => {
    const { a } = dirs();
    const { fetch, requests } = pushServer();
    const result = await kiste(["push", a, "--asset", "space/anker"], { fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("No server configured");
    expect(requests).toEqual([]);
  });
});
