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
  const context = (fetch: typeof globalThis.fetch, signal?: AbortSignal) =>
    createContext(
      {
        env: {},
        stdin: undefined as never,
        stdout: noop,
        stderr: noop,
        fetch,
        platform: "linux",
        homedir: undefined,
        signal,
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

    test("das Signal des Prozesses (Strg+C) bricht jede Anfrage ab, auch ohne eigenes Signal und ohne Frist", async () => {
      const interrupt = new AbortController();
      const client = createApiClient(
        context(hangingUntilAborted, interrupt.signal),
        { server: SERVER },
        { timeoutMs: 0 },
      );
      const lookup = call(SERVER, client.api.GET("/health"));
      const download = client.downloadFile("a1", 1, "x.glb");
      interrupt.abort();
      await expect(lookup).rejects.toMatchObject({ code: "cancelled", message: "Cancelled" });
      await expect(download).rejects.toMatchObject({ code: "cancelled" });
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

  test("der Code des Servers bleibt als serverCode, wo der Code der CLI allgemeiner ist; ohne Code keiner", async () => {
    const failures: Record<string, unknown> = {};
    for (const [status, code] of [
      [401, "unauthorized"],
      [403, "insufficient_scope"],
      [403, "token_not_allowed"],
      [403, "agent_status_forbidden"],
      [403, "insufficient_role"],
      [404, "not_found"],
      [409, "already_rejected"],
      [413, "too_large"],
    ] as const) {
      const answer = async () => json({ error: { code, message: "x" } }, status);
      const api = createApiClient(context(answer), { server: SERVER }).api;
      const err = await call(SERVER, api.GET("/health")).catch((e) => e);
      failures[code] = [err.code, err.serverCode];
      // Über die Hilfen des Clients (`KisteApiError`) ebenso.
      const client = createApiClient(context(answer), { server: SERVER });
      const helper = await client
        .uploadBlob(new Blob(["x"]), { retries: 0 })
        .catch((e: unknown) => describeFailure(SERVER, e));
      expect((helper as CliError).serverCode, code).toBe(code);
    }
    expect(failures).toEqual({
      unauthorized: ["unauthorized", "unauthorized"],
      insufficient_scope: ["forbidden", "insufficient_scope"],
      token_not_allowed: ["forbidden", "token_not_allowed"],
      agent_status_forbidden: ["agent_status_forbidden", "agent_status_forbidden"],
      insufficient_role: ["insufficient_role", "insufficient_role"],
      not_found: ["not_found", "not_found"],
      already_rejected: ["already_rejected", "already_rejected"],
      too_large: ["server", "too_large"],
    });
    const page = async () => new Response("<html>Proxy</html>", { status: 403 });
    const api = createApiClient(context(page), { server: SERVER }).api;
    const err = await call(SERVER, api.GET("/health")).catch((e) => e);
    expect([err.code, err.serverCode]).toEqual(["forbidden", undefined]);
  });

  test("ein Code des Servers, der nur wie ein Eigenschaftsname aussieht, wird nicht erklärt", async () => {
    const answer = async () =>
      json({ error: { code: "constructor", message: "Deutscher Satz" } }, 403);
    const api = createApiClient(context(answer), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "forbidden",
      message: "Not allowed (HTTP 403): Deutscher Satz",
    });
  });

  test("404 wird `not_found`, mit dem Server und seinem Satz; bei einer fremden Seite nur mit dem Server", async () => {
    const missing = async () => json({ error: { code: "not_found", message: "Asset weg" } }, 404);
    const api = createApiClient(context(missing), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "not_found",
      message: `${SERVER} answered HTTP 404: Asset weg`,
    });
    const page = async () => new Response("<html>SECRET-PAGE</html>", { status: 404 });
    const foreign = createApiClient(context(page), { server: SERVER }).api;
    await expect(call(SERVER, foreign.GET("/health"))).rejects.toMatchObject({
      code: "not_found",
      message: `${SERVER} answered HTTP 404`,
    });
  });

  test("Codes, die die CLI erklärt, ersetzen den Satz des Servers und bleiben der Code des Fehlers", async () => {
    const cases: [number, string][] = [
      [403, "agent_status_forbidden"],
      [403, "insufficient_role"],
      [409, "already_rejected"],
      [409, "idempotency_in_progress"],
      [422, "idempotency_key_reused"],
    ];
    const seen: Record<string, string> = {};
    for (const [status, code] of cases) {
      const answer = async () => json({ error: { code, message: "Deutscher Satz" } }, status);
      const api = createApiClient(context(answer), { server: SERVER }).api;
      const err = await call(SERVER, api.GET("/health")).catch((e) => e);
      expect(err.code).toBe(code);
      expect(err.message).toMatch(new RegExp(`\\(HTTP ${status}\\)$`));
      expect(err.message).not.toContain("Deutscher Satz");
      seen[code] = err.message;
    }
    expect(seen.agent_status_forbidden).toBe(
      "Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one. (HTTP 403)",
    );
    expect(seen.insufficient_role).toBe(
      "Your role in this project does not allow this. Ask a project admin for a higher role; an API token acts as editor at most. (HTTP 403)",
    );
    expect(seen.already_rejected).toBe(
      "The version was already rejected with a different reason; the first reason stays. Repeat the command with the same --reason, or without one, to confirm it. (HTTP 409)",
    );
    // Dasselbe über die Hilfen des Clients (`KisteApiError` trägt den Code).
    const client = createApiClient(
      context(async () => json({ error: { code: "idempotency_in_progress", message: "x" } }, 409)),
      { server: SERVER },
    );
    const err = await client
      .createUploadIntent(
        { target: { kind: "version", assetId: "a1" }, path: "a.png" },
        { retries: 0 },
      )
      .catch((e: unknown) => describeFailure(SERVER, e));
    expect(err).toMatchObject({ code: "idempotency_in_progress" });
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
