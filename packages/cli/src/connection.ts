// Mit welchem Server und welchem Token die CLI spricht, und wie sie ihn anspricht: einziger Weg für HTTP ist der
// generierte Client `@kiste/api`.
import {
  createKisteClient,
  KisteApiError,
  type KisteClient,
  KisteNetworkError,
  KisteProtocolError,
} from "@kiste/api";
import type { Context } from "./context.ts";
import { CliError, EXIT_ERROR, usageError } from "./errors.ts";

/**
 * Adresse eines Servers vereinheitlicht (ohne `/` am Ende), oder `undefined`, wenn sie keine ist: nur `http` und
 * `https`, ohne Zugangsdaten, Query oder Fragment (Zugangsdaten in der Adresse würden in Ausgaben auftauchen).
 */
export function normalizeServerUrl(input: string): string | undefined {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username || url.password || url.search || url.hash) return undefined;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** Der Server aus `--server`, `KISTE_SERVER` oder der gespeicherten Anmeldung (in dieser Reihenfolge), falls einer bekannt ist. */
export async function resolveServer(ctx: Context): Promise<string | undefined> {
  const given = (value: string | undefined, where: string) => {
    const server = normalizeServerUrl(value ?? "");
    if (!server) {
      throw usageError(
        `${where} is not a valid server URL (expected http:// or https://, e.g. http://localhost:3000)`,
      );
    }
    return server;
  };
  if (ctx.flags.server !== undefined) return given(ctx.flags.server, "--server");
  if (ctx.rt.env.KISTE_SERVER) return given(ctx.rt.env.KISTE_SERVER, "KISTE_SERVER");
  const saved = (await ctx.loadConfig())?.server;
  if (!saved) return undefined;
  const server = normalizeServerUrl(saved);
  if (!server) {
    throw new CliError(
      "config",
      `The saved server URL in ${ctx.configPath} is not valid. Run "kiste login <url>" again.`,
    );
  }
  return server;
}

export type Connection = { server: string; token: string };

/**
 * Server und Token für Befehle, die angemeldet sein müssen. `KISTE_TOKEN` hat Vorrang vor der gespeicherten Anmeldung.
 * Deren Token gilt nur für den Server, für den es gespeichert wurde: Ein anderer Server (etwa ein vertippter
 * `--server`) bekommt es nie zu sehen.
 */
export async function resolveConnection(ctx: Context): Promise<Connection> {
  const server = await resolveServer(ctx);
  if (!server) {
    throw new CliError(
      "not_logged_in",
      'No server configured. Run "kiste login <url>", or set KISTE_SERVER and KISTE_TOKEN.',
    );
  }
  // Getrimmt: Ein Zeilenumbruch am Ende (`KISTE_TOKEN=$(cat datei)`) wäre sonst ein ungültiger Header-Wert.
  const fromEnv = ctx.rt.env.KISTE_TOKEN?.trim();
  if (fromEnv) {
    ctx.out.addSecret(fromEnv);
    return { server, token: fromEnv };
  }
  const saved = await ctx.loadConfig();
  if (saved?.token && saved.server && normalizeServerUrl(saved.server) === server) {
    return { server, token: saved.token };
  }
  throw new CliError(
    "not_logged_in",
    saved?.token
      ? `Not logged in to ${server} (the saved login is for another server). Run "kiste login ${server}".`
      : `Not logged in to ${server}. Run "kiste login ${server}", or set KISTE_TOKEN.`,
  );
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * Client für `connection.server`. Eine Anfrage bricht nach `timeoutMs` ab (Standard 30 s, 0: nie), statt ewig zu
 * warten; ein Signal des Aufrufers und das des Prozesses (`Runtime.signal`, Strg+C) brechen sie ebenfalls ab. Beides
 * ist ein `CliError` (`timeout`, `cancelled`), auch bei Aufrufen, die nicht über `call` laufen (Uploads, Downloads).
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
      // Signale des Aufrufers (Abbruch eines Uploads): an `init`, oder an der `Request`, wenn der Client sie
      // selbst baut (openapi-fetch ruft `fetch(request)`). Dazu das des Prozesses (Strg+C). Sie bleiben wirksam, die
      // Frist kommt dazu.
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
        // Was es war, entscheiden die Signale, nicht der Fehler: Ein Aufrufer kann mit jedem Grund abbrechen
        // (`abort(new Error(…))`), und die Frist meldet `TimeoutError`.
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

/** Code und Meldung des Servers aus dem Fehlerobjekt `{ error: { code, message } }`, wenn es eines ist; Text (z. B. HTML eines Proxys) nie. */
function serverError(error: unknown): ServerError {
  const body = (error as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  return {
    code: typeof body?.code === "string" ? body.code : undefined,
    message: typeof body?.message === "string" ? body.message : undefined,
  };
}

/**
 * Wartet auf eine Anfrage des Clients (`call(server, client.api.GET("/auth/me"))`) und liefert ihre Daten. Alles, was
 * schiefgehen kann, wird ein `CliError` mit verständlicher Meldung; unverändert weitergegeben wird nichts, denn
 * Fehlerobjekte von `fetch` und der HTTP-Antwort könnten mehr enthalten, als der Benutzer sehen soll.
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
 * Codes des Servers, die die CLI selbst erklärt, statt den Satz des Servers (Deutsch) zu zeigen. Der Code bleibt der
 * Code des Fehlers, damit Skripte mit `--json` darauf reagieren können.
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
 * Eine Fehlerantwort des Servers; seine Meldung (`error.message`) nur, wenn er eine schickte. Sein Code geht als
 * `serverCode` mit, auch wenn der Code der CLI allgemeiner ist (`forbidden` für `insufficient_scope`).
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
    // Mit dem Server in der Meldung: Bei einer falschen Adresse (ein Proxy ohne Kiste dahinter) hilft das mehr als „Not found“.
    return failure("not_found", `${server} answered HTTP 404${message ? `: ${message}` : ""}`);
  }
  return failure("server", `${server} answered HTTP ${status}${message ? `: ${message}` : ""}`);
}

const notKiste = (server: string) =>
  new CliError("server", `${server} did not answer like a Kiste server. Check the server URL.`);

/**
 * Aus einem Fehler ohne Antwort-Objekt die Meldung machen: von `fetch` (bei `call`) oder von einer Hilfe des Clients
 * (`uploadBlob`, `uploadVersion`, `createUploadIntent`), die `KisteApiError`, `KisteNetworkError` und
 * `KisteProtocolError` wirft (ADR 0011). Deren Meldungen kommen nicht in die Ausgabe: Sie können Werte aus der Antwort
 * zitieren (Upload-Offset, Location).
 */
export function describeFailure(server: string, err: unknown): CliError {
  // Abbruch und Frist während der Anfrage kommen schon als `CliError` aus `createApiClient`.
  if (err instanceof CliError) return err;
  if (err instanceof KisteApiError) {
    // `code` gibt es nur, wenn der Server ein Fehlerobjekt schickte; sonst ist die Meldung bloß „HTTP …“.
    return httpFailure(server, err.status, {
      code: err.code,
      message: err.code === undefined ? undefined : err.message,
    });
  }
  if (err instanceof KisteNetworkError) return networkFailure(server, err.cause);
  if (err instanceof KisteProtocolError) return notKiste(server);
  // Trifft sie erst das Lesen des Bodys, ist `fetch` schon fertig und es bleibt nur der Name des Fehlers.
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

/** `fetch failed` mit dem eigentlichen Grund (ECONNREFUSED, ENOTFOUND, Zertifikatsfehler …) in `cause`. */
function networkFailure(server: string, err: unknown): CliError {
  const cause = (err as { cause?: { code?: unknown; message?: unknown } } | undefined)?.cause;
  const reason =
    cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
  return new CliError("network", `Cannot connect to ${server} (${String(reason)})`);
}
