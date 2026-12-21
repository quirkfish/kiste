// Which server and which token the CLI talks to, and how it addresses them: the only way to HTTP is the generated
// client `@quirkfish/kiste-api`.
import {
  createKisteClient,
  KisteApiError,
  type KisteClient,
  KisteNetworkError,
  KisteProtocolError,
} from "@quirkfish/kiste-api";
import { serverKey } from "./config.ts";
import type { Context } from "./context.ts";
import { CliError, EXIT_ERROR, usageError } from "./errors.ts";

/**
 * A server URL normalised (without a trailing `/`), or `undefined` if it is not one: only `http` and `https`, without
 * credentials, query or fragment (credentials in the URL would show up in output). The saved logins are keyed by it.
 */
export const normalizeServerUrl = serverKey;

/** A server URL given by the user; an invalid one is a usage error. */
function given(value: string, where: string) {
  const server = normalizeServerUrl(value);
  if (!server) {
    throw usageError(
      `${where} is not a valid server URL (expected http:// or https://, e.g. http://localhost:3000)`,
    );
  }
  return server;
}

/**
 * The server from `--server`, `KISTE_SERVER` or the last `kiste login` (in this order), if one is known. Never from a
 * file in the repository (`kiste.json`): a cloned repository must not choose where the CLI sends a token (ADR 0031).
 */
export async function resolveServer(ctx: Context): Promise<string | undefined> {
  if (ctx.flags.server !== undefined) return given(ctx.flags.server, "--server");
  if (ctx.rt.env.KISTE_SERVER) return given(ctx.rt.env.KISTE_SERVER, "KISTE_SERVER");
  return (await ctx.loadConfig())?.current;
}

export type Connection = { server: string; token: string };

/**
 * Server and token for commands that require a login (ADR 0031). A token goes only to the server it belongs to:
 * - `KISTE_TOKEN` only to `KISTE_SERVER` from the environment. Set without `KISTE_SERVER`, or with a `--server` that names
 *   another server, the CLI refuses instead of guessing which of the two was meant.
 * - A saved token only to the server it was saved for: another server (a mistyped `--server`) never gets to see it.
 */
export async function resolveConnection(ctx: Context): Promise<Connection> {
  const server = await resolveServer(ctx);
  // Trimmed: a trailing line break (`KISTE_TOKEN=$(cat file)`) would otherwise be an invalid header value.
  const fromEnv = ctx.rt.env.KISTE_TOKEN?.trim();
  if (fromEnv) {
    ctx.out.addSecret(fromEnv);
    if (!ctx.rt.env.KISTE_SERVER) {
      throw new CliError(
        "token_without_server",
        "KISTE_TOKEN is set, but KISTE_SERVER is not. KISTE_TOKEN is only sent to the server in KISTE_SERVER: set both, or unset KISTE_TOKEN to use the saved login.",
      );
    }
    const envServer = given(ctx.rt.env.KISTE_SERVER, "KISTE_SERVER");
    if (server !== envServer) {
      throw new CliError(
        "token_without_server",
        `KISTE_TOKEN is only sent to KISTE_SERVER (${envServer}), but --server names ${server}. Set KISTE_SERVER to that server, or unset KISTE_TOKEN to use the saved login for it.`,
      );
    }
  }
  if (!server) {
    throw new CliError(
      "not_logged_in",
      'No server configured. Run "kiste login <url>", or set KISTE_SERVER and KISTE_TOKEN.',
    );
  }
  if (fromEnv) return { server, token: fromEnv };
  const saved = await ctx.loadConfig();
  const token = saved?.servers[server]?.token;
  if (token) return { server, token };
  if (saved?.orphanedToken) {
    throw new CliError(
      "not_logged_in",
      `The saved login in ${ctx.configPath} does not say which server it is for, so its token is not used. Run "kiste login ${server}" again.`,
    );
  }
  throw new CliError(
    "not_logged_in",
    `Not logged in to ${server}. Run "kiste login ${server}", or set KISTE_SERVER and KISTE_TOKEN.`,
  );
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Client for `connection.server`. A request is cancelled after `timeoutMs` (default 30 s, 0: never) instead of waiting
 * forever; a signal of the caller and that of the process (`Runtime.signal`, Ctrl+C) cancel it as well. Both are a
 * `CliError` (`timeout`, `cancelled`), also for calls that do not go through `call` (uploads, downloads).
 */
export function createApiClient(
  ctx: Context,
  connection: { server: string; token?: string },
  options: { timeoutMs?: number } = {},
): KisteClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = ctx.rt.fetch;
  return createKisteClient({
    baseUrl: connection.server,
    token: connection.token,
    fetch: async (input, init) => {
      // The caller's signals (cancelling an upload): on `init`, or on the `Request` if the client builds it itself
      // (openapi-fetch calls `fetch(request)`). Plus the process's signal (Ctrl+C). They stay in effect; the deadline
      // comes on top.
      const caller = [
        init?.signal,
        input instanceof Request ? input.signal : undefined,
        ctx.rt.signal,
      ].filter((signal) => signal != null);
      const deadline = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
      const signals = deadline ? [...caller, deadline] : caller;
      if (signals.length === 0) return doFetch(input, init);
      try {
        return await doFetch(input, { ...init, signal: AbortSignal.any(signals) });
      } catch (err) {
        // The signals decide what it was, not the error: a caller can abort with any reason (`abort(new Error(…))`),
        // and the deadline reports `TimeoutError`.
        if (caller.some((signal) => signal.aborted)) throw new CliError("cancelled", "Cancelled");
        if (deadline?.aborted) {
          throw new CliError("timeout", `${connection.server} did not answer in time`);
        }
        throw err;
      }
    },
  });
}

type ServerError = { code?: string; message?: string };

/** The server's code and message from the error object `{ error: { code, message } }`, if it is one; never text (e.g. a proxy's HTML). */
function serverError(error: unknown): ServerError {
  const body = (error as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  return {
    code: typeof body?.code === "string" ? body.code : undefined,
    message: typeof body?.message === "string" ? body.message : undefined,
  };
}

/**
 * Waits for a client request (`call(server, client.api.GET("/auth/me"))`) and returns its data. Everything that can go
 * wrong becomes a `CliError` with an understandable message; nothing is passed on unchanged, because error objects from
 * `fetch` and the HTTP response could contain more than the user should see.
 */
export async function call<T>(
  server: string,
  request: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  let result: Awaited<typeof request>;
  try {
    result = await request;
  } catch (err) {
    throw describeFailure(server, err);
  }
  const { data, error, response } = result;
  if (response.ok && (data !== undefined || response.status === 204)) return data as T;
  throw httpFailure(server, response.status, serverError(error));
}

/**
 * Server codes the CLI explains itself instead of showing the server's sentence. The code stays the error's code, so
 * that scripts can react to it with `--json`.
 */
const EXPLAINED = new Map([
  [
    "agent_status_forbidden",
    "Agents may only set the status draft or review, and not on a version a human approved or rejected. Approving or rejecting is up to a human; to change an approved or rejected version, upload a new one.",
  ],
  [
    "fixed_in_before_comment",
    "The version given with --fixed-in is older than the commented version. Name the commented version or a later one.",
  ],
  ["set_archived", "The candidate set is archived. Restore it in the web UI first."],
  [
    "target_archived",
    "The target asset of the candidate set is archived. Restore it in the web UI first.",
  ],
  [
    "idempotency_in_progress",
    "An earlier request with the same idempotency key is still running. Try again in a moment.",
  ],
  [
    "insufficient_role",
    "Your role in this project does not allow this. Ask a project admin for a higher role; an API token acts as editor at most.",
  ],
  [
    "already_rejected",
    "The version was already rejected with a different reason; the first reason stays. Repeat the command with the same --reason, or without one, to confirm it.",
  ],
  [
    "idempotency_key_reused",
    "This idempotency key was already used for a different request. Use a new key for a new upload.",
  ],
]);

/**
 * An error response of the server; its message (`error.message`) only if it sent one. Its code goes along as
 * `serverCode`, even if the CLI's code is more general (`forbidden` for `insufficient_scope`).
 */
function httpFailure(server: string, status: number, { code, message }: ServerError): CliError {
  const failure = (cliCode: string, text: string) => new CliError(cliCode, text, EXIT_ERROR, code);
  if (status === 401) {
    return failure(
      "unauthorized",
      `The server rejected the token (HTTP 401). Run "kiste login ${server}" to sign in again.`,
    );
  }
  const explained = code === undefined ? undefined : EXPLAINED.get(code);
  if (code !== undefined && explained) {
    return failure(code, `${explained} (HTTP ${status})`);
  }
  if (status === 403) {
    return failure("forbidden", `Not allowed (HTTP 403)${message ? `: ${message}` : ""}`);
  }
  if (status === 404) {
    // With the server in the message: for a wrong URL (a proxy without Kiste behind it) this helps more than "Not found".
    return failure("not_found", `${server} answered HTTP 404${message ? `: ${message}` : ""}`);
  }
  return failure("server", `${server} answered HTTP ${status}${message ? `: ${message}` : ""}`);
}

const notKiste = (server: string) =>
  new CliError("server", `${server} did not answer like a Kiste server. Check the server URL.`);

/**
 * Builds the message from an error without a response object: from `fetch` (in `call`) or from a client helper
 * (`uploadBlob`, `uploadVersion`, `createUploadIntent`) that throws `KisteApiError`, `KisteNetworkError` and
 * `KisteProtocolError` (ADR 0011). Their messages do not go into the output: they can quote values from the response
 * (upload offset, Location).
 */
export function describeFailure(server: string, err: unknown): CliError {
  // Cancellation and the deadline during the request already arrive as `CliError` from `createApiClient`.
  if (err instanceof CliError) return err;
  if (err instanceof KisteApiError) {
    // `code` exists only if the server sent an error object; otherwise the message is just "HTTP …".
    return httpFailure(server, err.status, {
      code: err.code,
      message: err.code === undefined ? undefined : err.message,
    });
  }
  if (err instanceof KisteNetworkError) return networkFailure(server, err.cause);
  if (err instanceof KisteProtocolError) return notKiste(server);
  // If it only hits reading the body, `fetch` has already finished and only the error's name is left.
  const name = (err as Error | undefined)?.name;
  if (name === "TimeoutError") return new CliError("timeout", `${server} did not answer in time`);
  if (name === "AbortError") return new CliError("cancelled", "Cancelled");
  if (err instanceof SyntaxError) return notKiste(server);
  if (err instanceof TypeError) return networkFailure(server, err);
  return new CliError(
    "internal",
    `Request to ${server} failed: ${err instanceof Error ? err.message : String(err)}`,
  );
}

/** `fetch failed` with the actual reason (ECONNREFUSED, ENOTFOUND, certificate errors …) in `cause`. */
function networkFailure(server: string, err: unknown): CliError {
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | undefined)?.cause;
  const reason =
    cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
  return new CliError("network", `Cannot connect to ${server} (${String(reason)})`);
}
