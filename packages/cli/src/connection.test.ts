import { describe, expect, test } from "vitest";
import { call, createApiClient, describeFailure, normalizeServerUrl } from "./connection.ts";
import { createContext } from "./context.ts";
import { CliError } from "./errors.ts";
import { createOutput } from "./output.ts";
import { json, SERVER } from "./testing.ts";

describe("normalizeServerUrl", () => {
  test.each([
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://localhost:3000/", "http://localhost:3000"],
    ["  https://Kiste.Example.com//  ", "https://kiste.example.com"],
    ["https://example.com/kiste/", "https://example.com/kiste"],
    ["http://[::1]:3000", "http://[::1]:3000"],
    ["http://example.com:80", "http://example.com"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeServerUrl(input)).toBe(expected);
  });

  test.each([
    "",
    "kiste.example.com",
    "localhost:3000",
    "ftp://example.com",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://user:secret@example.com",
    "https://example.com/?token=abc",
    "https://example.com/#x",
  ])("%j ist keine Serveradresse", (input) => {
    expect(normalizeServerUrl(input)).toBeUndefined();
  });
});

describe("call", () => {
  const noop = { write: () => undefined };
  const context = (fetch: typeof globalThis.fetch) =>
    createContext(
      {
        env: {},
        stdin: undefined as never,
        stdout: noop,
        stderr: noop,
        fetch,
        platform: "linux",
        homedir: undefined,
      },
      createOutput({ stdout: noop, stderr: noop, json: false, quiet: false }),
      { json: false, quiet: false },
    );

  test("eine Anfrage, die nicht beantwortet wird, bricht nach der Frist ab", async () => {
    const hanging: typeof globalThis.fetch = (input, init) =>
      new Promise((_, reject) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    const api = createApiClient(context(hanging), { server: SERVER }, { timeoutMs: 20 }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "timeout",
      message: `${SERVER} did not answer in time`,
    });
  });

  describe("Abbruch durch den Aufrufer", () => {
    /**
     * `fetch`, das erst durch sein Signal endet. Es gilt wie beim echten `fetch` `init.signal`, sonst das der
     * `Request`. Keine `new Request(input, init)` nur für das Signal: undici verknüpft deren Signal über eine
     * `WeakRef` mit dem Original, nach einer Speicherbereinigung käme ein Abbruch nie an und der Test hinge.
     */
    const hangingUntilAborted: typeof globalThis.fetch = (input, init) =>
      new Promise((_, reject) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });

    test("ein Signal an einer Anfrage des generierten Clients bricht sie ab, lange vor der Frist", async () => {
      const api = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 60_000 },
      ).api;
      const controller = new AbortController();
      const result = call(SERVER, api.GET("/health", { signal: controller.signal }));
      controller.abort();
      await expect(result).rejects.toMatchObject({ code: "cancelled" });
    });

    test("ein Signal in den Optionen eines Uploads bricht ihn ab (Signal an `init`)", async () => {
      const client = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 60_000 },
      );
      const controller = new AbortController();
      const upload = client.uploadBlob(new Blob(["x"]), { signal: controller.signal });
      controller.abort();
      await expect(upload).rejects.toMatchObject({ code: "cancelled" });
    });

    // Der Aufrufer darf mit jedem Grund abbrechen; ob es ein Abbruch war, sagt sein Signal, nicht der Fehler.
    test.each([
      ["einem Error", () => new Error("eigener Grund")],
      ["einem Text", () => "stopp"],
      ["dem Standardgrund (AbortError)", () => undefined],
      ["einem Grund namens TimeoutError", () => new DOMException("x", "TimeoutError")],
    ])("Abbruch mit %s ist `cancelled`, nicht `internal` oder `timeout`", async (_name, reason) => {
      const client = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 60_000 },
      );
      for (const start of [
        (signal: AbortSignal) => call(SERVER, client.api.GET("/health", { signal })),
        (signal: AbortSignal) => client.uploadBlob(new Blob(["x"]), { signal }),
      ]) {
        const controller = new AbortController();
        const result = start(controller.signal);
        controller.abort(reason());
        await expect(result).rejects.toMatchObject({ code: "cancelled", message: "Cancelled" });
      }
    });

    test("ein schon abgebrochenes Signal bricht sofort ab", async () => {
      const api = createApiClient(context(hangingUntilAborted), { server: SERVER }).api;
      await expect(
        call(SERVER, api.GET("/health", { signal: AbortSignal.abort() })),
      ).rejects.toMatchObject({
        code: "cancelled",
      });
    });

    test("die Frist gilt weiter, auch wenn der Aufrufer ein Signal mitgibt", async () => {
      const api = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 20 },
      ).api;
      const controller = new AbortController();
      await expect(
        call(SERVER, api.GET("/health", { signal: controller.signal })),
      ).rejects.toMatchObject({
        code: "timeout",
      });
    });

    test("die Frist meldet `timeout` auch bei einem Upload, an dem kein Signal des Aufrufers hängt", async () => {
      const client = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 20 },
      );
      await expect(client.uploadBlob(new Blob(["x"]))).rejects.toMatchObject({
        code: "timeout",
        message: `${SERVER} did not answer in time`,
      });
    });

    test("ohne Frist (timeoutMs 0) bleibt nur das Signal des Aufrufers", async () => {
      const api = createApiClient(
        context(hangingUntilAborted),
        { server: SERVER },
        { timeoutMs: 0 },
      ).api;
      const controller = new AbortController();
      const result = call(SERVER, api.GET("/health", { signal: controller.signal }));
      controller.abort();
      await expect(result).rejects.toMatchObject({ code: "cancelled" });
    });
  });

  test("HTML statt JSON (kein Kiste-Server) ist ein Fehler ohne den Inhalt der Antwort", async () => {
    const html = async () =>
      new Response("<html>SECRET-PAGE</html>", { headers: { "Content-Type": "text/html" } });
    const api = createApiClient(context(html), { server: SERVER }).api;
    const err = await call(SERVER, api.GET("/health")).catch((e) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe("server");
    expect(err.message).not.toContain("SECRET-PAGE");
  });

  test("Fehlerseite eines Proxys: nur Status, kein Text", async () => {
    const bad = async () => new Response("<html>SECRET-PAGE</html>", { status: 502 });
    const api = createApiClient(context(bad), { server: SERVER }).api;
    const err = await call(SERVER, api.GET("/health")).catch((e) => e);
    expect(err.message).toBe(`${SERVER} answered HTTP 502`);
  });

  test("Fehlermeldung des Servers wird übernommen", async () => {
    const forbidden = async () =>
      json({ error: { code: "forbidden", message: "Kein Zugriff" } }, 403);
    const api = createApiClient(context(forbidden), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "forbidden",
      message: "Not allowed (HTTP 403): Kein Zugriff",
    });
  });

  // Die Hilfen des Clients (Uploads, #54) werfen eigene Fehlerarten (ADR 0011); die CLI meldet sie wie bei `call`.
  test("Fehler der Upload-Hilfen: Netzwerk, Protokoll und HTTP wie bei `call`, ohne Inhalt der Antwort", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED" },
    });
    const responses: Record<string, typeof globalThis.fetch> = {
      network: async () => {
        throw refused;
      },
      protocol: async () => new Response("<html>SECRET-PAGE</html>", { status: 200 }),
      server: async () => json({ error: { code: "too_large", message: "Zu groß" } }, 413),
      proxy: async () => new Response("<html>SECRET-PAGE</html>", { status: 502 }),
      unauthorized: async () => json({ error: { code: "unauthorized", message: "x" } }, 401),
    };
    const failures: Record<string, unknown> = {};
    for (const [name, fetch] of Object.entries(responses)) {
      const client = createApiClient(context(fetch), { server: SERVER });
      const err = await client
        .uploadBlob(new Blob(["x"]), { retries: 0 })
        .catch((e: unknown) => describeFailure(SERVER, e));
      failures[name] = { code: (err as CliError).code, message: (err as CliError).message };
    }
    expect(failures).toEqual({
      network: { code: "network", message: `Cannot connect to ${SERVER} (ECONNREFUSED)` },
      protocol: {
        code: "server",
        message: `${SERVER} did not answer like a Kiste server. Check the server URL.`,
      },
      server: { code: "server", message: `${SERVER} answered HTTP 413: Zu groß` },
      proxy: { code: "server", message: `${SERVER} answered HTTP 502` },
      unauthorized: { code: "unauthorized", message: expect.stringContaining("HTTP 401") },
    });
  });
});
