import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Asset, Version } from "@kiste/api";
import { describe, expect, test } from "vitest";
import {
  ASSET,
  json,
  kiste,
  recordingFetch,
  SERVER,
  sha256Of,
  TOKEN,
  tempDir,
  VERSION,
} from "../testing.ts";

const env = { KISTE_SERVER: SERVER, KISTE_TOKEN: TOKEN };
const API = "/api/v1";
const CONTENT = "GLB-Inhalt des Ankers";

const versionOf = (content: string, path = "anker.glb", number = 2): Version => ({
  ...VERSION,
  number,
  files: [
    {
      path,
      sha256: sha256Of(content),
      role: "main",
      size: Buffer.byteLength(content),
      mime: "model/gltf-binary",
    },
  ],
});

/** Server mit einem Asset und seinen Versionen; `served` ist, was der Download tatsächlich liefert. */
function pullServer(
  options: {
    asset?: Asset;
    versions?: Version[];
    served?: (version: number, path: string) => string | undefined;
  } = {},
) {
  const { asset = ASSET, versions = [versionOf(CONTENT)] } = options;
  const served = options.served ?? (() => CONTENT);
  return recordingFetch({
    [`GET ${API}/assets/by-ref`]: (r) =>
      r.query.get("ref") === asset.ref
        ? json(asset)
        : json({ error: { code: "not_found", message: "Asset nicht gefunden" } }, 404),
    ...Object.fromEntries(
      versions.flatMap((version) => {
        const base = `${API}/assets/${asset.id}/versions/${version.number}`;
        return [
          [`GET ${base}`, () => json(version)],
          ...version.files.map((file) => [
            `GET ${base}/files/${file.path.split("/").map(encodeURIComponent).join("/")}`,
            () => {
              const body = served(version.number, file.path);
              return body === undefined
                ? json({ error: { code: "not_found", message: "weg" } }, 404)
                : new Response(body, { headers: { "Content-Type": file.mime } });
            },
          ]),
        ] as const;
      }),
    ),
  });
}

/** Alles, was in `dir` liegt, nach Namen sortiert. */
const listing = (dir: string) => readdirSync(dir).sort();

describe("pull", () => {
  test("lädt die aktuelle Version nach -o, prüft den Hash und meldet Pfad, Größe und Hash", async () => {
    const dir = tempDir();
    const target = join(dir, "geholt.glb");
    const { fetch, requests } = pullServer();
    const result = await kiste(["pull", "space/anker", "-o", target], { env, fetch });
    expect(result.code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe(CONTENT);
    expect(result.stdout).toBe(
      `Saved space/anker version 2 to ${target} (21 B, sha256 ${sha256Of(CONTENT).slice(0, 12)}…)\n`,
    );
    expect(result.stderr).toBe("");
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET ${API}/assets/by-ref`,
      `GET ${API}/assets/a1/versions/2`,
      `GET ${API}/assets/a1/versions/2/files/anker.glb`,
    ]);
    // Keine Temp-Datei bleibt liegen.
    expect(listing(dir)).toEqual(["geholt.glb"]);
  });

  test("--json: Referenz, Version, Dateiname, Pfad, Größe und Hash", async () => {
    const dir = tempDir();
    const target = join(dir, "a.glb");
    const result = await kiste(["pull", "space/anker", "-o", target, "--json"], {
      env,
      fetch: pullServer().fetch,
    });
    expect(JSON.parse(result.stdout)).toEqual({
      ref: "space/anker",
      version: 2,
      file: "anker.glb",
      path: target,
      size: 21,
      sha256: sha256Of(CONTENT),
      recorded: null,
    });
    expect(result.stderr).toBe("");
  });

  test("--version n lädt diese Version, nicht die aktuelle", async () => {
    const dir = tempDir();
    const target = join(dir, "v1.glb");
    const { fetch, requests } = pullServer({
      versions: [versionOf("erste Fassung", "anker.glb", 1), versionOf(CONTENT)],
      served: (n) => (n === 1 ? "erste Fassung" : CONTENT),
    });
    const result = await kiste(["pull", "space/anker", "--version", "1", "-o", target], {
      env,
      fetch,
    });
    expect(result.code).toBe(0);
    expect(readFileSync(target, "utf8")).toBe("erste Fassung");
    expect(requests.at(-1)?.path).toBe(`${API}/assets/a1/versions/1/files/anker.glb`);
  });

  describe("-o Verzeichnis: der Name der Datei kommt aus dem Pfad der Version", () => {
    const nested = () => pullServer({ versions: [versionOf(CONTENT, "texturen/rumpf.glb")] }).fetch;

    test("ein vorhandenes Verzeichnis", async () => {
      const dir = tempDir();
      const result = await kiste(["pull", "space/anker", "-o", dir], { env, fetch: nested() });
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`to ${join(dir, "rumpf.glb")} `);
      expect(listing(dir)).toEqual(["rumpf.glb"]);
      expect(readFileSync(join(dir, "rumpf.glb"), "utf8")).toBe(CONTENT);
    });

    test("ein Verzeichnis mit / am Ende, und ein zweiter Lauf ersetzt die Datei nicht ohne --force", async () => {
      const dir = tempDir();
      const first = await kiste(["pull", "space/anker", "-o", `${dir}/`], { env, fetch: nested() });
      expect(first.code).toBe(0);
      expect(readFileSync(join(dir, "rumpf.glb"), "utf8")).toBe(CONTENT);

      const second = await kiste(["pull", "space/anker", "-o", `${dir}/`], {
        env,
        fetch: nested(),
      });
      expect(second.code).toBe(1);
      expect(second.stdout).toBe("");
      expect(second.stderr).toBe(
        `kiste: ${join(dir, "rumpf.glb")} already exists. Use --force to overwrite it.\n`,
      );
      expect(listing(dir)).toEqual(["rumpf.glb"]);
    });

    test("ein Verzeichnis mit / am Ende, das es nicht gibt: Aufruffehler", async () => {
      const dir = tempDir();
      const result = await kiste(["pull", "space/anker", "-o", `${join(dir, "fehlt")}/`], {
        env,
        fetch: nested(),
      });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("does not exist");
    });
  });

  describe("Hash-Prüfung", () => {
    test("weicht der Inhalt ab: Exit 1, keine Datei, keine Temp-Datei", async () => {
      const dir = tempDir();
      const target = join(dir, "kaputt.glb");
      const { fetch } = pullServer({ served: () => "etwas ganz anderes" });
      const result = await kiste(["pull", "space/anker", "-o", target], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("does not match the SHA-256");
      expect(result.stderr).toContain("Nothing was saved");
      expect(existsSync(target)).toBe(false);
      expect(listing(dir)).toEqual([]);

      const machine = await kiste(["pull", "space/anker", "-o", target, "--json"], { env, fetch });
      expect(JSON.parse(machine.stdout).error.code).toBe("hash_mismatch");
      expect(machine.stderr).toBe("");
    });

    test("ein bestehendes Ziel bleibt bei einer Abweichung unverändert, auch mit --force", async () => {
      const dir = tempDir();
      const target = join(dir, "alt.glb");
      writeFileSync(target, "alter Inhalt");
      const { fetch } = pullServer({ served: () => "falsch" });
      const result = await kiste(["pull", "space/anker", "-o", target, "--force"], { env, fetch });
      expect(result.code).toBe(1);
      expect(readFileSync(target, "utf8")).toBe("alter Inhalt");
      expect(listing(dir)).toEqual(["alt.glb"]);
    });

    test("gleiche Größe, anderer Inhalt: ebenfalls abgelehnt", async () => {
      const dir = tempDir();
      const same = "X".repeat(Buffer.byteLength(CONTENT));
      const result = await kiste(["pull", "space/anker", "-o", join(dir, "x.glb")], {
        env,
        fetch: pullServer({ served: () => same }).fetch,
      });
      expect(result.code).toBe(1);
      expect(listing(dir)).toEqual([]);
    });
  });

  describe("bestehende Datei", () => {
    test("ohne --force: Fehler, die Datei bleibt, es wird nicht einmal heruntergeladen", async () => {
      const dir = tempDir();
      const target = join(dir, "da.glb");
      writeFileSync(target, "alter Inhalt");
      const { fetch, requests } = pullServer();
      const result = await kiste(["pull", "space/anker", "-o", target], { env, fetch });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("already exists. Use --force to overwrite it.");
      expect(readFileSync(target, "utf8")).toBe("alter Inhalt");
      expect(requests.some((r) => r.path.includes("/files/"))).toBe(false);
    });

    test("mit --force: überschrieben", async () => {
      const dir = tempDir();
      const target = join(dir, "da.glb");
      writeFileSync(target, "alter Inhalt");
      const result = await kiste(["pull", "space/anker", "-o", target, "--force"], {
        env,
        fetch: pullServer().fetch,
      });
      expect(result.code).toBe(0);
      expect(readFileSync(target, "utf8")).toBe(CONTENT);
      expect(listing(dir)).toEqual(["da.glb"]);
    });

    test("ein Verzeichnis am Ziel ist nie überschreibbar", async () => {
      const dir = tempDir();
      mkdirSync(join(dir, "anker.glb"));
      const result = await kiste(["pull", "space/anker", "-o", `${dir}/`, "--force"], {
        env,
        fetch: pullServer().fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("is a directory");
    });
  });

  test("der Pfad der Version kommt vom Server: nur der letzte Teil wird zum Namen, nie `..` oder Steuerzeichen", async () => {
    const dir = tempDir();
    const pull = (path: string) =>
      kiste(["pull", "space/anker", "-o", `${dir}/`], {
        env,
        fetch: pullServer({ versions: [versionOf(CONTENT, path)] }).fetch,
      });
    expect((await pull("texturen\\..\\..\\passwd")).code).toBe(0);
    const dots = await pull("texturen\\..");
    expect(dots.code).toBe(1);
    expect(dots.stderr).toContain("not usable as a local name");
    expect((await pull("x/\u001b]0;pwned\u0007.glb")).code).toBe(1);
    // Im Verzeichnis liegt nur der harmlose Name, außerhalb nichts.
    expect(listing(dir)).toEqual(["passwd"]);
    expect(listing(join(dir, ".."))).not.toContain("passwd");
  });

  test("ein Download, der abbricht, hinterlässt weder Datei noch Temp-Datei", async () => {
    const dir = tempDir();
    const target = join(dir, "halb.glb");
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      // Ein Teil kommt an, dann reißt die Verbindung ab.
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("GLB-Inh"));
          controller.error(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } }));
        },
      });
      return new Response(stream);
    };
    const result = await kiste(["pull", "space/anker", "-o", target, "--json"], { env, fetch });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stdout).error.code).toBe("network");
    expect(listing(dir)).toEqual([]);
  });

  test("Strg+C mitten im Download: Exit 1, nichts bleibt liegen", async () => {
    const dir = tempDir();
    const controller = new AbortController();
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("GLB-Inh"));
          // Der Rest kommt nie; der Abbruch beendet den Strom.
          init?.signal?.addEventListener("abort", () => c.error(init.signal?.reason));
          queueMicrotask(() => controller.abort());
        },
      });
      return new Response(stream);
    };
    const result = await kiste(["pull", "space/anker", "-o", join(dir, "x.glb")], {
      env,
      fetch,
      signal: controller.signal,
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("kiste: Cancelled");
    expect(listing(dir)).toEqual([]);
  });

  test("weitere Dateien der Version: ein Hinweis, gespeichert wird die Hauptdatei", async () => {
    const dir = tempDir();
    const version = versionOf(CONTENT);
    version.files.push({
      path: "textur.png",
      sha256: sha256Of("png"),
      role: "extra",
      size: 3,
      mime: "image/png",
    });
    const result = await kiste(["pull", "space/anker", "-o", join(dir, "a.glb")], {
      env,
      fetch: pullServer({ versions: [version] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("1 more file (textur.png); pull saves only the main file");
    expect(listing(dir)).toEqual(["a.glb"]);
  });

  test("Fehler: unbekanntes Asset, unbekannte Version, Asset ohne aktuelle Version", async () => {
    const dir = tempDir();
    const { fetch } = pullServer();
    const unknown = await kiste(["pull", "space/gibtsnicht", "-o", join(dir, "x")], { env, fetch });
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("Asset space/gibtsnicht not found");
    const noVersion = await kiste(["pull", "space/anker", "--version", "9", "-o", join(dir, "x")], {
      env,
      fetch,
    });
    expect(noVersion.code).toBe(1);
    expect(noVersion.stderr).toContain("Version 9 of space/anker not found");

    const set = { ...ASSET, kind: "candidate_set", currentVersion: null } as Asset;
    const empty = await kiste(["pull", "space/anker", "-o", join(dir, "x")], {
      env,
      fetch: pullServer({ asset: set }).fetch,
    });
    expect(empty.code).toBe(1);
    expect(empty.stderr).toContain(
      "has no current version (it is a candidate set). Pass --version <n>.",
    );
    expect(listing(dir)).toEqual([]);
  });

  test("Aufruffehler (Exit 2, ohne Anfrage)", async () => {
    const dir = tempDir();
    const { fetch, requests } = pullServer();
    for (const [argv, message] of [
      [["pull"], /exactly one argument/],
      [["pull", "a/b", "c/d"], /exactly one argument/],
      [["pull", "anker"], /project\/asset/],
      [
        ["pull", "space/anker", "--version", "0"],
        /--version must be a whole number from 1 or more/,
      ],
      [["pull", "space/anker", "--version", "eins"], /--version must be a whole number/],
      [["pull", "space/anker", "-o", join(dir, "fehlt", "x.glb")], /directory .* does not exist/],
    ] as const) {
      const result = await kiste([...argv], { env, fetch });
      expect(result.code, argv.join(" ")).toBe(2);
      expect(result.stderr).toMatch(message);
    }
    expect(requests).toEqual([]);
  });

  test("Pfade der Version mit Steuerzeichen erreichen das Terminal nur maskiert (Hinweis auf weitere Dateien)", async () => {
    const dir = tempDir();
    const esc = String.fromCharCode(0x1b);
    const version = versionOf(CONTENT);
    version.files.push({
      path: `x/${esc}[2J${esc}]0;pwned${String.fromCharCode(7)}\nkiste: gefaelscht.png`,
      sha256: sha256Of("png"),
      role: "extra",
      size: 3,
      mime: "image/png",
    });
    const result = await kiste(["pull", "space/anker", "-o", join(dir, "a.glb")], {
      env,
      fetch: pullServer({ versions: [version] }).fetch,
    });
    expect(result.code).toBe(0);
    expect(result.stderr).not.toContain(esc);
    // Eine Zeile, kein eingeschleuster zweiter Hinweis.
    expect(result.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(result.stderr).toContain("pull saves only the main file");
  });

  test("Meldungen des Servers mit Steuerzeichen erreichen das Terminal nur maskiert", async () => {
    const dir = tempDir();
    const esc = String.fromCharCode(0x1b);
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "x", message: `${esc}[2Jweg\nkiste: gefaelscht` } }, 500),
    });
    const human = await kiste(["pull", "space/anker", "-o", join(dir, "x")], { env, fetch });
    expect(human.code).toBe(1);
    expect(human.stderr).not.toContain(esc);
    expect(human.stderr.trimEnd().split("\n")).toHaveLength(1);
    const machine = await kiste(["pull", "space/anker", "-o", join(dir, "x"), "--json"], {
      env,
      fetch,
    });
    expect(machine.stdout).not.toContain(esc);
    expect(JSON.parse(machine.stdout).error.message).toContain(`${esc}[2Jweg`);
  });

  test("ein rohes Netzwerkfehler-Objekt mit code und syscall wird nicht als „Cannot write“ gemeldet", async () => {
    const dir = tempDir();
    const base = pullServer();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const response = await base.fetch(input, init);
      if (
        !new URL(input instanceof Request ? input.url : String(input)).pathname.includes("/files/")
      ) {
        return response;
      }
      const reset = Object.assign(new Error("read ECONNRESET"), {
        code: "ECONNRESET",
        syscall: "read",
      });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("GLB-Inh"));
            controller.error(reset);
          },
        }),
      );
    };
    const result = await kiste(["pull", "space/anker", "-o", join(dir, "x.glb"), "--json"], {
      env,
      fetch,
    });
    expect(result.code).toBe(1);
    const { error } = JSON.parse(result.stdout);
    expect(error.code).not.toBe("file");
    expect(error.message).not.toContain("Cannot write");
    expect(error.message).toContain("ECONNRESET");
    expect(listing(dir)).toEqual([]);
  });

  // Als root (manche CI-Container) gibt es kein EACCES, und unter Windows sperrt `chmod` kein Verzeichnis.
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "ein Fehler des Dateisystems beim Anlegen ist „Cannot write“ mit dem Code, ohne Pfade des Systems",
    async () => {
      const dir = tempDir();
      const locked = join(dir, "gesperrt");
      mkdirSync(locked);
      chmodSync(locked, 0o500);
      try {
        const result = await kiste(["pull", "space/anker", "-o", join(locked, "x.glb"), "--json"], {
          env,
          fetch: pullServer().fetch,
        });
        expect(result.code).toBe(1);
        expect(JSON.parse(result.stdout).error).toEqual({
          code: "file",
          message: `Cannot write ${join(locked, "x.glb")} (EACCES).`,
        });
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );

  test("das Token steht in keiner Ausgabe", async () => {
    const dir = tempDir();
    const { fetch } = recordingFetch({
      [`GET ${API}/assets/by-ref`]: () =>
        json({ error: { code: "x", message: `Bearer ${TOKEN}` } }, 500),
    });
    for (const extra of [[], ["--json"]]) {
      const result = await kiste(["pull", "space/anker", "-o", join(dir, "x"), ...extra], {
        env,
        fetch,
      });
      expect(result.code).toBe(1);
      expect(result.stdout + result.stderr).not.toContain(TOKEN);
    }
  });
});
