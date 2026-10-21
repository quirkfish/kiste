import type { Asset, Comment, Version } from "@kiste/api";
import { ASSET_TYPES, COMMENT_MAX_LENGTH } from "@kiste/core";
import { ANCHOR_KINDS_BY_TYPE } from "@kiste/core/anchors";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  type Recorded,
  recordingFetch,
  SERVER,
  TOKEN,
  VERSION,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";

const SET = {
  ...ASSET,
  id: "s1",
  kind: "candidate_set",
  ref: "space/lauf-1",
  currentVersion: null,
  status: null,
} as unknown as Asset;

const comment = (overrides: Partial<Comment> = {}): Comment => ({
  id: "c1",
  assetId: "a1",
  versionId: "v2",
  version: 2,
  parentId: null,
  author: null,
  body: "Bitte größer",
  anchor: null,
  anchorPx: null,
  state: "open",
  mentions: [],
  resolvedBy: null,
  resolvedAt: null,
  resolvedInVersion: null,
  createdAt: "2026-10-19T12:00:00.000Z",
  editedAt: null,
  editedBy: null,
  ...overrides,
});

const bodyOf = (request: Recorded | undefined) => JSON.parse(request?.body.toString() || "null");
const ids = (requests: Recorded[]) => requests.map((r) => `${r.method} ${r.path}`);

/** Eine Version mit dieser Hauptdatei und diesen Metadaten, wie sie `GET /assets/{id}/versions/{n}` liefert. */
const versionOf = (path: string, mime: string, metadata: Version["metadata"] = {}): Version => ({
  ...VERSION,
  files: [{ path, sha256: "a".repeat(64), role: "main", size: 5, mime }],
  metadata,
});
/** Ein Bild von 1024 × 768 Pixeln, wie der Metadaten-Job es einträgt. */
const IMAGE = versionOf("anker.png", "image/png", {
  auto: { image: { width: 1024, height: 768, format: "png", hasAlpha: false } },
});

/** Ein Server mit dem Asset `space/anker`, dem Set `space/lauf-1` und den Kommentarrouten. */
function commentServer(
  options: {
    onResolve?: (request: Recorded) => Response;
    onCreate?: (request: Recorded) => Response;
    /** Die Version, die `GET /assets/{id}/versions/{n}` liefert (Standard: das 3D-Modell von `VERSION`). */
    version?: Version;
    /** Die Pixel, die der Server zum Anker meldet. */
    anchorPx?: Comment["anchorPx"];
  } = {},
) {
  const echo = (r: Recorded) => ({
    version: bodyOf(r).version ?? 2,
    anchor: bodyOf(r).anchor ?? null,
    anchorPx: options.anchorPx ?? null,
  });
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) => {
      const ref = r.query.get("ref");
      if (ref === ASSET.ref) return json(ASSET);
      if (ref === SET.ref) return json(SET);
      return json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404);
    },
    [`POST ${API}/assets/a1/comments`]: (r) =>
      options.onCreate?.(r) ??
      json(comment({ id: "c7", parentId: bodyOf(r).parentId ?? null, ...echo(r) }), 201),
    [`POST ${API}/assets/s1/comments`]: (r) =>
      json(comment({ id: "c8", assetId: "s1", ...echo(r) }), 201),
    [`GET ${API}/assets/a1/versions/*`]: (r) =>
      r.path.endsWith("/9")
        ? json({ error: { code: "not_found", message: "Version nicht gefunden" } }, 404)
        : json({ ...(options.version ?? VERSION), number: Number(r.path.split("/").pop()) }),
    [`GET ${API}/assets/s1/versions/*`]: (r) =>
      json({ ...(options.version ?? IMAGE), number: Number(r.path.split("/").pop()) }),
    [`GET ${API}/comments/c1`]: () => json(comment()),
    [`GET ${API}/comments/unbekannt`]: () =>
      json({ error: { code: "not_found", message: "Kommentar nicht gefunden" } }, 404),
    [`POST ${API}/comments/c1/*`]: (r) =>
      options.onResolve?.(r) ??
      json(
        comment({
          state: "resolved",
          resolvedInVersion: bodyOf(r)?.version ?? null,
        }),
      ),
  });
}

test("--help sagt, wo die Thread-IDs stehen: in kiste feedback und kiste show --json, nicht im Text von kiste show", async () => {
  const help = (await kiste(["comment", "--help"])).stdout.replace(/\s+/g, " ");
  expect(help).toContain(
    'Thread ids are in the output of "kiste feedback" and of "kiste show --json"',
  );
  expect(help).toContain('plain "kiste show" does not print them');
});

describe("comment <project/asset> <text>", () => {
  test("kommentiert die aktuelle Version: Referenz über by-ref, dann der Kommentar ohne Version (der Server nimmt die aktuelle)", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "Der Rost ist **zu** orange"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Commented on space/anker v2 (comment c7).\n");
    expect(result.stderr).toBe("");
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "Der Rost ist **zu** orange" });
    expect(requests[1]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
  });

  test("ein Text, der mit `-` beginnt, geht hinter `--`", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "--", "- zu dunkel\n- zu groß"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "- zu dunkel\n- zu groß" });
    const reply = await kiste(["comment", "--reply", "c1", "--", "-1"], { env, fetch });
    expect(reply.code).toBe(0);
    expect(bodyOf(requests.at(-1))).toEqual({ body: "-1", parentId: "c1" });
  });

  test("--version n kommentiert diese Version; --json gibt den Kommentar aus", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "space/anker", "alt", "--version", "1", "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(requests[1])).toEqual({ body: "alt", version: 1 });
    expect(JSON.parse(result.stdout)).toMatchObject({ id: "c7", version: 1, state: "open" });
    expect(result.stderr).toBe("");
  });

  test("ein Kandidaten-Set braucht die Nummer des Kandidaten: ohne sie ein Fehler vor dem Senden, mit ihr geht es durch", async () => {
    const { fetch, requests } = commentServer();
    const missing = await kiste(["comment", "space/lauf-1", "Schön"], { env, fetch });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain(
      "space/lauf-1 has no current version (it is a candidate set). Pass --version <n>.",
    );
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`]);

    const ok = await kiste(["comment", "space/lauf-1", "Schön", "--version", "3"], { env, fetch });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe("Commented on space/lauf-1 candidate #3 (comment c8).\n");
    expect(bodyOf(requests.at(-1))).toEqual({ body: "Schön", version: 3 });
  });

  test("ein unbekanntes Asset und eine unbekannte Version: Exit 1 mit klarer Meldung", async () => {
    const { fetch } = commentServer({
      onCreate: () =>
        json({ error: { code: "not_found", message: "Version nicht gefunden" } }, 404),
    });
    const asset = await kiste(["comment", "space/gibtsnicht", "x"], { env, fetch });
    expect(asset.code).toBe(1);
    expect(asset.stderr).toContain("Asset space/gibtsnicht not found");
    const version = await kiste(["comment", "space/anker", "x", "--version", "9"], { env, fetch });
    expect(version.code).toBe(1);
    expect(version.stderr).toBe("kiste: Version 9 of space/anker not found.\n");
  });
});

describe("comment --reply <id> <text>", () => {
  test("antwortet im Thread: das Asset kommt vom Kommentar, die Antwort trägt parentId und keine Version", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "c1", "Mache ich."], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Replied to thread c1 on version 2 (comment c7).\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/c1`, `POST ${API}/assets/a1/comments`]);
    expect(bodyOf(requests[1])).toEqual({ body: "Mache ich.", parentId: "c1" });

    const machine = await kiste(["comment", "--reply", "c1", "Mache ich.", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({ id: "c7", parentId: "c1" });
  });

  test("ein unbekannter Thread: Exit 1, nichts gepostet", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--reply", "unbekannt", "x"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unbekannt not found.\n");
    expect(ids(requests)).toEqual([`GET ${API}/comments/unbekannt`]);
  });
});

describe("comment --resolve <id>", () => {
  test("erledigt den Thread, ohne Body, wenn keine Version genannt ist", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Resolved comment c1 on version 2.\n");
    expect(ids(requests)).toEqual([`POST ${API}/comments/c1/resolve`]);
    expect(requests[0]?.body.length).toBe(0);
  });

  test("--fixed-in n reicht die Version durch, ohne sie zu prüfen (das tut der Server)", async () => {
    const { fetch, requests } = commentServer();
    const result = await kiste(["comment", "--resolve", "c1", "--fixed-in", "3"], { env, fetch });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Resolved comment c1 on version 2 (fixed in version 3).\n");
    expect(bodyOf(requests[0])).toEqual({ version: 3 });
    const machine = await kiste(["comment", "--resolve", "c1", "--fixed-in", "3", "--json"], {
      env,
      fetch,
    });
    expect(JSON.parse(machine.stdout)).toMatchObject({
      id: "c1",
      state: "resolved",
      resolvedInVersion: 3,
    });

    // Eine Version, die der Server ablehnt, kommt mit seiner Meldung an.
    const refused = commentServer({
      onResolve: () => json({ error: { code: "invalid", message: "Version fehlt" } }, 422),
    });
    const rejected = await kiste(["comment", "--resolve", "c1", "--fixed-in", "99"], {
      env,
      fetch: refused.fetch,
    });
    expect(rejected.code).toBe(1);
    expect(rejected.stderr).toBe(`kiste: ${SERVER} answered HTTP 422: Version fehlt\n`);
  });

  test("--fixed-in älter als die kommentierte Version: verständliche Meldung statt des Satzes vom Server", async () => {
    const older = commentServer({
      onResolve: () =>
        json(
          {
            error: {
              code: "fixed_in_before_comment",
              message: "Version 1 ist älter als die kommentierte Version 2",
            },
          },
          422,
        ),
    });
    const args = ["comment", "--resolve", "c1", "--fixed-in", "1"];
    const result = await kiste(args, { env, fetch: older.fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      "kiste: The version given with --fixed-in is older than the commented version. Name the commented version or a later one. (HTTP 422)\n",
    );
    // Mit --json bleibt der Code des Servers, damit Skripte darauf reagieren können.
    const machine = await kiste([...args, "--json"], { env, fetch: older.fetch });
    expect(machine.code).toBe(1);
    expect(JSON.parse(machine.stdout).error.code).toBe("fixed_in_before_comment");
  });

  test("ein Kommentar an einem Kandidaten: neutral „version“ (der Kommentar sagt nicht, ob sein Asset ein Set ist), nie „v“", async () => {
    const { fetch } = commentServer({
      onResolve: () => json(comment({ assetId: "s1", version: 4, state: "resolved" })),
    });
    const result = await kiste(["comment", "--resolve", "c1"], { env, fetch });
    expect(result.stdout).toBe("Resolved comment c1 on version 4.\n");
  });

  test("ein unbekannter Thread: Exit 1", async () => {
    const { fetch } = commentServer();
    const result = await kiste(["comment", "--resolve", "unbekannt"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Comment unbekannt not found.\n");
  });
});

describe("comment --at, --at-time, --at-line: ein Kommentar an einer Stelle", () => {
  const AUDIO = versionOf("klang.wav", "audio/wav");
  const TEXT = versionOf("notiz.md", "text/markdown");
  const posts = (requests: Recorded[]) => requests.filter((r) => r.method === "POST");

  test("--at x,y: normiert; die Version wird nachgeschlagen und mit ihrer Nummer gesendet, die Antwort nennt die Pixel des Servers", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE, anchorPx: { x: 624, y: 573 } });
    const result = await kiste(["comment", "space/anker", "Rost zu orange", "--at", "0.61,0.56"], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(
      "Commented on space/anker v2 at x 0.61 · y 0.56 (px 624/573) (comment c7).\n",
    );
    expect(result.stderr).toBe("");
    expect(ids(requests)).toEqual([
      `GET ${API}/assets/by-ref`,
      `GET ${API}/assets/a1/versions/2`,
      `POST ${API}/assets/a1/comments`,
    ]);
    // Mit der Nummer der geprüften Version: Käme eine neue dazwischen, hinge der Anker sonst an der falschen.
    expect(bodyOf(requests[2])).toEqual({
      body: "Rost zu orange",
      version: 2,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
    });
    expect(requests[2]?.headers.get("authorization")).toBe(`Bearer ${TOKEN}`);

    const machine = await kiste(
      ["comment", "space/anker", "x", "--at", "0.61,0.56", "--version", "1", "--json"],
      { env, fetch },
    );
    expect(JSON.parse(machine.stdout)).toMatchObject({
      id: "c7",
      version: 1,
      anchor: { kind: "point", x: 0.61, y: 0.56 },
      anchorPx: { x: 624, y: 573 },
    });
    expect(requests.at(-2)?.path).toBe(`${API}/assets/a1/versions/1`);
    expect(machine.stderr).toBe("");
  });

  test("--at 624px,573px: Pixel, umgerechnet mit der Bildgröße der Version (ausgelesen, sonst geliefert)", async () => {
    const read = commentServer({ version: IMAGE });
    await kiste(["comment", "space/anker", "x", "--at", "624px,573px"], {
      env,
      fetch: read.fetch,
    });
    // 624 / 1024 und 573 / 768, genau.
    expect(bodyOf(read.requests.at(-1)).anchor).toEqual({
      kind: "point",
      x: 0.609375,
      y: 0.74609375,
    });

    // Ohne ausgelesene Größe gilt die, die der Uploader als `width`/`height` mitgab; Leerraum und Großschreibung sind egal.
    const given = commentServer({
      version: versionOf("a.png", "image/png", { width: 2000, height: 1000 }),
    });
    const result = await kiste(["comment", "space/anker", "x", "--at", " 1000PX , 250px "], {
      env,
      fetch: given.fetch,
    });
    expect(result.code).toBe(0);
    expect(bodyOf(given.requests.at(-1)).anchor).toEqual({ kind: "point", x: 0.5, y: 0.25 });
  });

  test("Pixel ohne bekannte Bildgröße: eine klare Meldung (Exit 1, nichts gesendet), denn die Größe kann später da sein", async () => {
    const { fetch, requests } = commentServer({ version: versionOf("anker.png", "image/png") });
    const result = await kiste(["comment", "space/anker", "x", "--at", "624px,573px", "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).toBe("no_image_size");
    expect(error.message).toContain("space/anker v2 has no image size yet");
    expect(error.message).toContain("--at 0.61,0.56");
    expect(posts(requests)).toEqual([]);
  });

  test("ein Pixel außerhalb des Bildes ist ein Aufruffehler mit der Größe; 0 und das letzte Pixel gelten", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const outside = await kiste(["comment", "space/anker", "x", "--at", "1024px,10px"], {
      env,
      fetch,
    });
    expect(outside.code).toBe(2);
    expect(outside.stderr).toContain("outside the image (1024×768 px)");
    expect(posts(requests)).toEqual([]);
    const edge = await kiste(["comment", "space/anker", "x", "--at", "0px,767px"], { env, fetch });
    expect(edge.code).toBe(0);
    expect(bodyOf(requests.at(-1)).anchor).toEqual({ kind: "point", x: 0, y: 767 / 768 });
  });

  test("--at-time <von>-<bis> (Sekunden oder m:ss), auch ein Zeitpunkt allein; --at-line <von>[-<bis>]", async () => {
    const audio = commentServer({ version: AUDIO });
    const run = async (argv: string[], server = audio) => {
      const result = await kiste(["comment", "space/anker", "x", ...argv], {
        env,
        fetch: server.fetch,
      });
      expect(result.code, result.stderr).toBe(0);
      return bodyOf(server.requests.at(-1)).anchor;
    };
    expect(await run(["--at-time", "42-48"])).toEqual({ kind: "time", from: 42, to: 48 });
    expect(await run(["--at-time", "0:42-0:48"])).toEqual({ kind: "time", from: 42, to: 48 });
    expect(await run(["--at-time", "42.5-1:02:03"])).toEqual({
      kind: "time",
      from: 42.5,
      to: 3723,
    });
    expect(await run(["--at-time", "0:42"])).toEqual({ kind: "time", from: 42 });

    const text = commentServer({ version: TEXT });
    expect(await run(["--at-line", "12-14"], text)).toEqual({ kind: "lines", from: 12, to: 14 });
    expect(await run(["--at-line", "12"], text)).toEqual({ kind: "lines", from: 12 });

    const stdout = (
      await kiste(["comment", "space/anker", "x", "--at-time", "42-48"], {
        env,
        fetch: audio.fetch,
      })
    ).stdout;
    expect(stdout).toBe("Commented on space/anker v2 at 0:42-0:48 (comment c7).\n");
  });

  test("bei Video gehen --at (Punkt) und --at-time (Zeitspanne), je einzeln", async () => {
    const video = commentServer({ version: versionOf("clip.mp4", "video/mp4") });
    for (const [argv, kind] of [
      [["--at", "0.5,0.5"], "point"],
      [["--at-time", "1-2"], "time"],
    ] as const) {
      const result = await kiste(["comment", "space/anker", "x", ...argv], {
        env,
        fetch: video.fetch,
      });
      expect(result.code, result.stderr).toBe(0);
      expect(bodyOf(video.requests.at(-1)).anchor.kind).toBe(kind);
    }
  });

  test("ein Kandidat: die Nummer von --version gilt für die Prüfung und den Kommentar; ohne sie schon vor der Abfrage ein Fehler", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const missing = await kiste(["comment", "space/lauf-1", "x", "--at", "0.5,0.5"], {
      env,
      fetch,
    });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("has no current version (it is a candidate set)");
    expect(ids(requests)).toEqual([`GET ${API}/assets/by-ref`]);

    const ok = await kiste(["comment", "space/lauf-1", "x", "--at", "0.5,0.5", "--version", "3"], {
      env,
      fetch,
    });
    expect(ok.code).toBe(0);
    expect(ok.stdout).toBe(
      "Commented on space/lauf-1 candidate #3 at x 0.5 · y 0.5 (comment c8).\n",
    );
    expect(requests.at(-2)?.path).toBe(`${API}/assets/s1/versions/3`);
    expect(bodyOf(requests.at(-1))).toEqual({
      body: "x",
      version: 3,
      anchor: { kind: "point", x: 0.5, y: 0.5 },
    });
  });

  test("eine unbekannte Version: Exit 1 mit klarer Meldung, nichts gepostet", async () => {
    const { fetch, requests } = commentServer({ version: IMAGE });
    const result = await kiste(
      ["comment", "space/anker", "x", "--at", "0.5,0.5", "--version", "9"],
      {
        env,
        fetch,
      },
    );
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("kiste: Version 9 of space/anker not found.\n");
    expect(posts(requests)).toEqual([]);
  });

  test.each([
    [
      ["--at", "0.5,0.5"],
      AUDIO,
      "--at points into an image or a video, but space/anker v2 is audio (klang.wav). Use --at-time <from>-<to>.",
    ],
    [
      ["--at-time", "1-2"],
      IMAGE,
      "--at-time marks a time range in audio or video, but space/anker v2 is an image (anker.png). Use --at <x>,<y>.",
    ],
    [
      ["--at-line", "3"],
      IMAGE,
      "--at-line marks lines in a text file, but space/anker v2 is an image (anker.png). Use --at <x>,<y>.",
    ],
    [
      ["--at", "0.5,0.5"],
      TEXT,
      "--at points into an image or a video, but space/anker v2 is a text file (notiz.md). Use --at-line <from>[-<to>].",
    ],
    [
      ["--at-line", "3"],
      versionOf("clip.mp4", "video/mp4"),
      "--at-line marks lines in a text file, but space/anker v2 is a video (clip.mp4). Use --at <x>,<y> or --at-time <from>-<to>.",
    ],
    [
      ["--at", "0.5,0.5"],
      VERSION,
      "--at points into an image or a video, but space/anker v2 is a 3D model (anker.glb). A spot on a 3D model (kind surface) can only be set with MCP add_comment or the REST API.",
    ],
    [
      ["--at-line", "3"],
      versionOf("daten.zip", "application/zip"),
      "--at-line marks lines in a text file, but space/anker v2 is another kind of file (daten.zip). A comment on this kind of file cannot point to a spot.",
    ],
  ])(
    "%j an einer Version, zu der die Art nicht passt: Exit 2, die Meldung nennt, was passt; nichts gepostet",
    async (argv, version, message) => {
      const { fetch, requests } = commentServer({ version });
      const result = await kiste(["comment", "space/anker", "x", ...argv], { env, fetch });
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(`kiste: ${message}\n`);
      expect(posts(requests)).toEqual([]);
      const machine = await kiste(["comment", "space/anker", "x", ...argv, "--json"], {
        env,
        fetch,
      });
      expect(machine.code).toBe(2);
      expect(JSON.parse(machine.stdout).error).toMatchObject({ code: "usage", message });
    },
  );

  test("welche Option zu welchem Dateityp passt, hält sich an ANCHOR_KINDS_BY_TYPE des Kerns", async () => {
    const files: Record<(typeof ASSET_TYPES)[number], [string, string]> = {
      image: ["a.png", "image/png"],
      video: ["a.mp4", "video/mp4"],
      audio: ["a.wav", "audio/wav"],
      text: ["a.txt", "text/plain"],
      model: ["a.glb", "model/gltf-binary"],
      other: ["a.zip", "application/zip"],
    };
    const options = [
      ["point", ["--at", "0.5,0.5"]],
      ["time", ["--at-time", "1-2"]],
      ["lines", ["--at-line", "1-2"]],
    ] as const;
    for (const type of ASSET_TYPES) {
      const [path, mime] = files[type];
      for (const [kind, argv] of options) {
        const { fetch } = commentServer({ version: versionOf(path, mime) });
        const result = await kiste(["comment", "space/anker", "x", ...argv], { env, fetch });
        const accepted = (ANCHOR_KINDS_BY_TYPE[type] as readonly string[]).includes(kind);
        expect(result.code, `${argv[0]} bei ${type}: ${result.stderr}`).toBe(accepted ? 0 : 2);
      }
    }
  });

  test("lehnt der Server den Anker doch ab, kommt seine Meldung an (Exit 1)", async () => {
    const { fetch } = commentServer({
      version: IMAGE,
      onCreate: () =>
        json(
          {
            error: {
              code: "anchor_invalid",
              message: "Ungültiger Anker: x muss zwischen 0 und 1 liegen",
            },
          },
          422,
        ),
    });
    const result = await kiste(["comment", "space/anker", "x", "--at", "0.5,0.5"], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Ungültiger Anker: x muss zwischen 0 und 1 liegen");
  });

  test("--help zeigt die Optionen mit Beispielen und sagt, dass surface nur über MCP und REST geht", async () => {
    const help = (await kiste(["comment", "--help"])).stdout;
    const flat = help.replace(/\s+/g, " ");
    for (const text of [
      "--at <x>,<y>",
      "--at-time <from>-<to>",
      "--at-line <from>[-<to>]",
      'kiste comment space/anker "Rust is too orange" --at 0.61,0.56',
      "--at 624px,573px",
      "--at-time 0:42-0:48",
      "--at-line 12-14",
      "at most one of --at, --at-time and --at-line",
      "MCP",
      "REST",
    ]) {
      expect(flat, text).toContain(text);
    }
  });
});

describe("comment: Aufruffehler (Exit 2), bevor etwas gesendet wird", () => {
  test.each([
    [["comment"], "comment takes the asset"],
    [["comment", "space/anker"], "Give the comment text as one argument"],
    [["comment", "space/anker", "zwei", "Wörter"], "Give the comment text as one argument"],
    [["comment", "space/anker", "   "], "must not be empty"],
    [["comment", "anker", "x"], 'Expected an asset reference like "project/asset"'],
    [["comment", "space/anker", "x", "--version", "0"], "--version must be a whole number"],
    [["comment", "space/anker", "x", "--fixed-in", "2"], "--fixed-in only goes with --resolve"],
    [["comment", "space/anker", "x", "--reply", "c1"], "Give the comment text"],
    [["comment", "--reply", "c1"], "Give the comment text as one argument"],
    [["comment", "--reply", "c1", "x", "--version", "2"], "--version does not go with --reply"],
    [["comment", "--reply", "c1", "--resolve", "c2"], "either --reply or --resolve"],
    [["comment", "--resolve", "c1", "extra"], "--resolve takes no further arguments"],
    [
      ["comment", "--resolve", "c1", "--version", "2"],
      "does not go with --resolve; use --fixed-in",
    ],
    [["comment", "--resolve", "c1", "--fixed-in", "x"], "--fixed-in must be a whole number"],
    [["comment", "--resolve", " "], "--resolve needs the id"],
    [["comment", "space/anker", "x".repeat(COMMENT_MAX_LENGTH + 1)], "too long"],
    [["comment", "space/anker", "x", "--at", "0.5,0.5", "--at-time", "1-2"], "only one of --at"],
    [["comment", "space/anker", "x", "--at-time", "1-2", "--at-line", "3"], "only one of --at"],
    [["comment", "space/anker", "x", "--at", "0.5"], "--at must be <x>,<y>"],
    [["comment", "space/anker", "x", "--at", "a,b"], "--at must be <x>,<y>"],
    [["comment", "space/anker", "x", "--at", "0.1,0.2,0.3"], "--at must be <x>,<y>"],
    [["comment", "space/anker", "x", "--at=-0.5,0.5"], "--at must be <x>,<y>"],
    [["comment", "space/anker", "x", "--at", "0.5,300px"], "both as 0-1 or both as pixels"],
    [["comment", "space/anker", "x", "--at", "1.5,0.5"], "x must be from 0 to 1"],
    [["comment", "space/anker", "x", "--at", "624,573"], "pixels need the suffix px"],
    [["comment", "space/anker", "x", "--at-time", "abc"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anker", "x", "--at-time", "1-2-3"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anker", "x", "--at-time=-5"], "--at-time must be <from>[-<to>]"],
    [["comment", "space/anker", "x", "--at-time", "0:75-1:00"], "--at-time must be <from>[-<to>]"],
    [
      ["comment", "space/anker", "x", "--at-time", "48-42"],
      "the end (42) is before the start (48)",
    ],
    [["comment", "space/anker", "x", "--at-line", "0"], "--at-line must be <from>[-<to>]"],
    [["comment", "space/anker", "x", "--at-line", "1.5"], "--at-line must be <from>[-<to>]"],
    [
      ["comment", "space/anker", "x", "--at-line", "14-12"],
      "the last line (12) is before the first (14)",
    ],
    [["comment", "--reply", "c1", "x", "--at", "0.5,0.5"], "--at does not go with --reply"],
    [["comment", "--resolve", "c1", "--at-line", "3"], "--at-line does not go with --resolve"],
  ])("%j", async (argv, message) => {
    const { fetch, requests } = commentServer();
    const result = await kiste(argv, { env, fetch });
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(message);
    expect(requests).toEqual([]);

    const machine = await kiste([...argv, "--json"], { env, fetch });
    expect(machine.code).toBe(2);
    expect(JSON.parse(machine.stdout).error.code).toBe("usage");
  });
});

test("der Server zitiert das Token in einer Fehlermeldung: es steht in keiner Ausgabe", async () => {
  const { fetch } = commentServer({
    onCreate: () => json({ error: { code: "boom", message: `kaputt: Bearer ${TOKEN}` } }, 500),
  });
  for (const extra of [[], ["--json"]]) {
    const result = await kiste(["comment", "space/anker", "x", ...extra], { env, fetch });
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain("HTTP 500");
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  }
});
