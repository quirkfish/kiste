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
  ])("%j is not a server URL", (input) => {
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

  test("a request that is not answered is cancelled after the deadline", async () => {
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

  describe("cancellation by the caller", () => {
    /**
     * A `fetch` that ends only through its signal. As with the real `fetch`, `init.signal` applies, otherwise that of
     * the `Request`. No `new Request(input, init)` just for the signal: undici links its signal to the original through
     * a `WeakRef`; after a garbage collection a cancellation would never arrive and the test would hang.
     */
    const hangingUntilAborted: typeof globalThis.fetch = (input, init) =>
      new Promise((_, reject) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });

    test("a signal on a request of the generated client cancels it, long before the deadline", async () => {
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

    test("a signal in the options of an upload cancels it (signal on `init`)", async () => {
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

    // The caller may abort with any reason; whether it was a cancellation is said by its signal, not by the error.
    test.each([
      ["an Error", () => new Error("own reason")],
      ["a string", () => "stop"],
      ["the default reason (AbortError)", () => undefined],
      ["a reason named TimeoutError", () => new DOMException("x", "TimeoutError")],
    ])("aborting with %s is `cancelled`, not `internal` or `timeout`", async (_name, reason) => {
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

    test("the process's signal (Ctrl+C) cancels every request, even without its own signal and without a deadline", async () => {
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

    test("an already aborted signal cancels at once", async () => {
      const api = createApiClient(context(hangingUntilAborted), { server: SERVER }).api;
      await expect(
        call(SERVER, api.GET("/health", { signal: AbortSignal.abort() })),
      ).rejects.toMatchObject({
        code: "cancelled",
      });
    });

    test("the deadline still applies when the caller passes a signal", async () => {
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

    test("the deadline reports `timeout` also for an upload without a caller's signal", async () => {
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

    test("without a deadline (timeoutMs 0) only the caller's signal remains", async () => {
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

  test("HTML instead of JSON (no Kiste server) is an error without the response's content", async () => {
    const html = async () =>
      new Response("<html>SECRET-PAGE</html>", { headers: { "Content-Type": "text/html" } });
    const api = createApiClient(context(html), { server: SERVER }).api;
    const err = await call(SERVER, api.GET("/health")).catch((e) => e);
    expect(err).toBeInstanceOf(CliError);
    expect(err.code).toBe("server");
    expect(err.message).not.toContain("SECRET-PAGE");
  });

  test("a proxy's error page: only the status, no text", async () => {
    const bad = async () => new Response("<html>SECRET-PAGE</html>", { status: 502 });
    const api = createApiClient(context(bad), { server: SERVER }).api;
    const err = await call(SERVER, api.GET("/health")).catch((e) => e);
    expect(err.message).toBe(`${SERVER} answered HTTP 502`);
  });

  test("the server's error message is passed on", async () => {
    const forbidden = async () => json({ error: { code: "forbidden", message: "No access" } }, 403);
    const api = createApiClient(context(forbidden), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "forbidden",
      message: "Not allowed (HTTP 403): No access",
    });
  });

  test("the server's code stays as serverCode where the CLI's code is more general; without a code none", async () => {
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
      // The same through the client's helpers (`KisteApiError`).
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

  test("a server code that only looks like a property name is not explained", async () => {
    const answer = async () =>
      json({ error: { code: "constructor", message: "Server sentence" } }, 403);
    const api = createApiClient(context(answer), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "forbidden",
      message: "Not allowed (HTTP 403): Server sentence",
    });
  });

  test("404 becomes `not_found`, with the server and its sentence; for a foreign page only with the server", async () => {
    const missing = async () => json({ error: { code: "not_found", message: "Asset gone" } }, 404);
    const api = createApiClient(context(missing), { server: SERVER }).api;
    await expect(call(SERVER, api.GET("/health"))).rejects.toMatchObject({
      code: "not_found",
      message: `${SERVER} answered HTTP 404: Asset gone`,
    });
    const page = async () => new Response("<html>SECRET-PAGE</html>", { status: 404 });
    const foreign = createApiClient(context(page), { server: SERVER }).api;
    await expect(call(SERVER, foreign.GET("/health"))).rejects.toMatchObject({
      code: "not_found",
      message: `${SERVER} answered HTTP 404`,
    });
  });

  test("codes the CLI explains replace the server's sentence and stay the error's code", async () => {
    const cases: [number, string][] = [
      [403, "agent_status_forbidden"],
      [403, "insufficient_role"],
      [409, "already_rejected"],
      [409, "idempotency_in_progress"],
      [422, "idempotency_key_reused"],
    ];
    const seen: Record<string, string> = {};
    for (const [status, code] of cases) {
      const answer = async () => json({ error: { code, message: "Server sentence" } }, status);
      const api = createApiClient(context(answer), { server: SERVER }).api;
      const err = await call(SERVER, api.GET("/health")).catch((e) => e);
      expect(err.code).toBe(code);
      expect(err.message).toMatch(new RegExp(`\\(HTTP ${status}\\)$`));
      expect(err.message).not.toContain("Server sentence");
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
    // The same through the client's helpers (`KisteApiError` carries the code).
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

  // The client's helpers (uploads) throw their own error types (ADR 0011); the CLI reports them as in `call`.
  test("errors of the upload helpers: network, protocol and HTTP as in `call`, without the response's content", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), {
      cause: { code: "ECONNREFUSED" },
    });
    const responses: Record<string, typeof globalThis.fetch> = {
      network: async () => {
        throw refused;
      },
      protocol: async () => new Response("<html>SECRET-PAGE</html>", { status: 200 }),
      server: async () => json({ error: { code: "too_large", message: "Too large" } }, 413),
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
      server: { code: "server", message: `${SERVER} answered HTTP 413: Too large` },
      proxy: { code: "server", message: `${SERVER} answered HTTP 502` },
      unauthorized: { code: "unauthorized", message: expect.stringContaining("HTTP 401") },
    });
  });
});
