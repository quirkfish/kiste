import { KisteApiError } from "@kiste/api";
import { afterEach, expect, test, vi } from "vitest";
import { type AssetSource, sessionSource } from "@/lib/asset-source";
import { decodeText, fetchFileText, fileTextQuery, looksBinary } from "@/lib/file-text";
import { TEXT_LIMIT } from "@/lib/text-source";

afterEach(() => vi.unstubAllGlobals());

const bytes = (text: string) => new TextEncoder().encode(text);

test("decodeText: ein an der Grenze zerrissenes Zeichen fehlt, statt als Ersatzzeichen zu erscheinen", () => {
  const data = bytes("aé€"); // a (1 Byte), é (2), € (3)
  const cut = data.subarray(0, data.length - 1); // mitten im €
  expect(decodeText(cut, true)).toBe("aé");
  // Ohne Abschneiden ist das kaputte Ende ein Fehler der Datei und bleibt sichtbar.
  expect(decodeText(cut, false)).toBe("aé�");
  expect(decodeText(data, true)).toBe("aé€");
});

test("decodeText: ein Byte-Order-Mark am Anfang gehört nicht zum Text", () => {
  expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes("hi")]), false)).toBe("hi");
});

test("looksBinary: ein NUL-Byte verrät eine Binärdatei, auch UTF-16", () => {
  expect(looksBinary("plain\ntext")).toBe(false);
  expect(looksBinary("PK\u0003\u0004\0\0")).toBe(true);
  expect(looksBinary(new TextDecoder("utf-8").decode(new Uint8Array([104, 0, 105, 0])))).toBe(true);
});

test("fetchFileText: eine kleine Datei kommt ganz, ohne Range-Header", async () => {
  const fetchMock = vi.fn(async () => new Response("Hallo Welt\n"));
  vi.stubGlobal("fetch", fetchMock);

  expect(await fetchFileText("/api/v1/file", 11)).toEqual({
    text: "Hallo Welt\n",
    truncated: false,
  });
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
  expect(init.headers).toBeUndefined();
});

test("fetchFileText: eine große Datei kommt per Range-Request, nur das erste Megabyte, als abgeschnitten gemeldet", async () => {
  const fetchMock = vi.fn(
    async () =>
      new Response("x".repeat(TEXT_LIMIT), {
        status: 206,
        headers: { "Content-Range": `bytes 0-${TEXT_LIMIT - 1}/50000000` },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);

  const result = await fetchFileText("/api/v1/file", 50_000_000);
  expect(result.truncated).toBe(true);
  expect(result.text).toHaveLength(TEXT_LIMIT);
  expect(fetchMock).toHaveBeenCalledWith("/api/v1/file", {
    signal: undefined,
    headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` },
  });
});

test("fetchFileText: ignoriert ein Server den Range-Header, liest es nur das erste Megabyte und bricht den Rest ab", async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 64 * 1024;
      controller.enqueue(new Uint8Array(64 * 1024).fill(97)); // „a“; endlos
    },
    cancel() {
      cancelled = true;
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(stream)),
  );

  const result = await fetchFileText("/api/v1/file", 50_000_000);
  expect(result.text).toBe("a".repeat(TEXT_LIMIT));
  expect(result.truncated).toBe(true);
  expect(cancelled).toBe(true);
  // Der Browser puffert ein wenig voraus, aber nichts Nennenswertes über das Limit hinaus.
  expect(pulled).toBeLessThanOrEqual(TEXT_LIMIT + 256 * 1024);
});

test("fetchFileText: bei einer abgeschnittenen Datei fehlt ein zerrissenes Zeichen am Ende", async () => {
  const body = new Uint8Array(TEXT_LIMIT).fill(97);
  body.set(bytes("€").subarray(0, 2), TEXT_LIMIT - 2); // die ersten zwei Bytes von „€“ ganz am Ende
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status: 206 })),
  );

  const { text } = await fetchFileText("/api/v1/file", 5_000_000);
  expect(text).toBe("a".repeat(TEXT_LIMIT - 2));
});

test("fetchFileText: eine Fehlerantwort der API wird zum KisteApiError mit Status und Code", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ error: { code: "not_found", message: "weg" } }, { status: 404 }),
    ),
  );
  await expect(fetchFileText("/api/v1/file", 10)).rejects.toMatchObject({
    name: "KisteApiError",
    status: 404,
    code: "not_found",
  });

  // Auch ohne JSON-Rumpf (Proxy, Netzwerkfehlerseite) bleibt es ein KisteApiError.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("<html>Bad gateway</html>", { status: 502 })),
  );
  const error = await fetchFileText("/api/v1/file", 10).catch((e) => e);
  expect(error).toBeInstanceOf(KisteApiError);
  expect(error.status).toBe(502);
});

test("fileTextQuery: den Schlüssel gibt die Quelle; bei der Session-Quelle der Hash, gleich in jeder Version", () => {
  const file = {
    path: "notes.md",
    sha256: "c".repeat(64),
    role: "main",
    size: 5,
    mime: "text/markdown",
  } as const;
  const v1 = fileTextQuery(sessionSource("a-space-boys-notes", 1), file);
  const v2 = fileTextQuery(sessionSource("a-space-boys-notes", 2), file);
  expect(v1.queryKey).toEqual(["file-text", file.sha256]);
  expect(v2.queryKey).toEqual(v1.queryKey);

  const guest: AssetSource = {
    ...sessionSource("a-space-boys-notes", 1),
    fileKey: (f) => ["guest", "file", f.path],
  };
  const { sha256: _, ...withoutHash } = file;
  expect(fileTextQuery(guest, withoutHash).queryKey).toEqual(["guest", "file", "notes.md"]);
});

test("fileTextQuery: lädt über die Adresse der Quelle", async () => {
  const fetchMock = vi.fn(async () => new Response("hallo"));
  vi.stubGlobal("fetch", fetchMock);
  const source: AssetSource = {
    ...sessionSource("a-x", 1),
    fileUrl: (path) => `/guest/t/files/${path}`,
  };
  const query = fileTextQuery(source, {
    path: "a.txt",
    sha256: "d".repeat(64),
    role: "main",
    size: 5,
    mime: "text/plain",
  });
  const queryFn = query.queryFn as unknown as (context: {
    signal: AbortSignal;
  }) => Promise<unknown>;
  expect(await queryFn({ signal: new AbortController().signal })).toEqual({
    text: "hallo",
    truncated: false,
  });
  expect(fetchMock).toHaveBeenCalledWith("/guest/t/files/a.txt", expect.anything());
});
