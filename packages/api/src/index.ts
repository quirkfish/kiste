// Type-safe client for the Kiste API. `pnpm api:generate` generates the types in schema.ts from the OpenAPI spec.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema.ts";

export type { components, paths };
export type Project = components["schemas"]["Project"];
export type ProjectCreate = components["schemas"]["ProjectCreate"];
export type ProjectStorage = components["schemas"]["ProjectStorage"];
export type StorageTotal = components["schemas"]["StorageTotal"];
export type Asset = components["schemas"]["Asset"];
export type AssetCreate = components["schemas"]["AssetCreate"];
export type AssetRun = components["schemas"]["AssetRun"];
export type SearchHit = components["schemas"]["SearchHit"];
export type Version = components["schemas"]["Version"];
export type VersionFile = components["schemas"]["VersionFile"];
export type RenditionList = components["schemas"]["RenditionList"];
export type Rendition = components["schemas"]["Rendition"];
export type BlobInfo = components["schemas"]["Blob"];
export type User = components["schemas"]["User"];
export type UserRef = components["schemas"]["UserRef"];
export type Comment = components["schemas"]["Comment"];
export type StatusChange = components["schemas"]["StatusChange"];
export type CandidateSet = components["schemas"]["CandidateSet"];
export type CandidateSetDetail = components["schemas"]["CandidateSetDetail"];
export type Candidate = components["schemas"]["Candidate"];
export type CandidateSetCreate = components["schemas"]["CandidateSetCreate"];
export type CandidatesPromote = components["schemas"]["CandidatesPromote"];
export type PromoteResult = components["schemas"]["PromoteResult"];
export type SetDecision = components["schemas"]["SetDecision"];
export type SetDecisionInput = components["schemas"]["SetDecisionInput"];
export type SetBuilt = components["schemas"]["SetBuilt"];
export type SetBuiltInput = components["schemas"]["SetBuiltInput"];
export type SetTarget = components["schemas"]["SetTarget"];
export type VersionCreate = components["schemas"]["VersionCreate"];
export type Me = components["schemas"]["Me"];
export type ProjectRole = components["schemas"]["ProjectRole"];
export type TokenScope = components["schemas"]["TokenScope"];
export type ApiToken = components["schemas"]["ApiToken"];
export type ApiTokenCreated = components["schemas"]["ApiTokenCreated"];
export type Agent = components["schemas"]["Agent"];
export type Account = components["schemas"]["Account"];
export type OpenFeedback = components["schemas"]["OpenFeedback"];
export type FeedbackGroup = components["schemas"]["FeedbackGroup"];
export type FeedbackThread = components["schemas"]["FeedbackThread"];
export type UploadIntentCreate = components["schemas"]["UploadIntentCreate"];
export type UploadIntent = components["schemas"]["UploadIntent"];
export type DownloadUrlCreate = components["schemas"]["DownloadUrlCreate"];
export type DownloadUrl = components["schemas"]["DownloadUrl"];
export type Notice = components["schemas"]["Notice"];
export type AuditEvent = components["schemas"]["AuditEvent"];
export type AuditList = components["schemas"]["AuditList"];
export type Member = components["schemas"]["Member"];

/** Up to this size an upload goes directly via PUT /blobs; above it, resumably via tus. */
export const DIRECT_UPLOAD_LIMIT = 50 * 1024 * 1024;

/*
 * Error kinds of the helpers (`uploadBlob`, `uploadVersion`, `createUploadIntent`, …), distinguishable by `instanceof` or
 * `kind` (ADR 0011): the server answered with an error (`http`), it was unreachable (`network`), or its answer did not
 * fit the protocol (`protocol`). An abort via `signal` stays the signal's reason. `api` is openapi-fetch and returns
 * errors in the result; `unwrap` turns them into a `KisteApiError`.
 */

/**
 * Server response with an error status; `code` and `details` come from the error object `{ error: { code, message, details } }`
 * if the body is one. `details` is unchecked (its shape depends on the code, e.g. the existing rejection for
 * `already_rejected`); whoever reads it checks the shape themselves.
 */
export class KisteApiError extends Error {
  readonly kind = "http";
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(status: number, body: unknown) {
    const error = (
      body as { error?: { code?: string; message?: string; details?: unknown } } | undefined
    )?.error;
    super(error?.message ?? `HTTP ${status}`);
    this.name = "KisteApiError";
    this.status = status;
    this.code = error?.code;
    this.details = error?.details;
  }
}

/** No response: server unreachable or connection dropped. The error from `fetch` is in `cause`. */
export class KisteNetworkError extends Error {
  readonly kind = "network";

  constructor(cause: unknown) {
    super(
      `No connection to the server: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
    this.name = "KisteNetworkError";
  }
}

/**
 * A response that does not fit the protocol: not JSON, invalid upload offset, missing hash, foreign address.
 * `transient`: whether another attempt can help (default yes, e.g. after a proxy's HTML page); a foreign upload
 * location, by contrast, comes back on every attempt.
 */
export class KisteProtocolError extends Error {
  readonly kind = "protocol";
  readonly transient: boolean;

  constructor(message: string, options: { cause?: unknown; transient?: boolean } = {}) {
    super(message, { cause: options.cause });
    this.name = "KisteProtocolError";
    this.transient = options.transient ?? true;
  }
}

export type KisteError = KisteApiError | KisteNetworkError | KisteProtocolError;

/**
 * Is another attempt worthwhile? Yes without a response or with one that does not fit the protocol (except a foreign
 * upload location), likewise for the responses of a proxy whose server is restarting (502, 503, 504), and while a
 * request with the same `Idempotency-Key` is still running (409 `idempotency_in_progress`). Any other server response
 * (4xx, 500) does not change on retry; other errors (an abort, the timeout of a custom `fetch`) go to the caller unchanged.
 */
export function isTransient(err: unknown): boolean {
  if (err instanceof KisteNetworkError) return true;
  if (err instanceof KisteProtocolError) return err.transient;
  return (
    err instanceof KisteApiError &&
    ([502, 503, 504].includes(err.status) || err.code === "idempotency_in_progress")
  );
}

/**
 * New `Idempotency-Key` (ADR 0011): 128 random bits as hex. `crypto.getRandomValues` instead of `randomUUID`, because
 * browsers only offer `randomUUID` in secure contexts and Kiste also runs over plain `http://` on the LAN.
 */
export const newIdempotencyKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** Unwraps the result of `client.api.GET(…)` etc.; errors become `KisteApiError`, 204 becomes `undefined`. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  const { data, response } = result;
  if (!response.ok || (data === undefined && response.status !== 204)) {
    throw new KisteApiError(response.status, result.error);
  }
  return data as T;
}

export type ClientOptions = {
  /** Absolute address of the server, e.g. `http://kiste.local:3000` or `window.location.origin`. */
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
};

export type UploadOptions = {
  mime?: string;
  /** Size of the tus chunks (default 8 MB). */
  chunkSize?: number;
  /** From this size on, tus instead of PUT (default 50 MB). */
  directLimit?: number;
  /** Aborts the upload: running requests end, `uploadBlob` rejects with the signal's reason. */
  signal?: AbortSignal;
  /** Bytes confirmed by the server and total size; with tus after every chunk, with PUT only at the start and the end. */
  onProgress?: (sent: number, total: number) => void;
  /** Resumes an earlier tus upload (value from `onUploadUrl`); if it has expired or does not match, a new one starts. */
  uploadUrl?: string;
  /** Reports the path of the created tus upload below the API, e.g. `/uploads/abc`, for resuming later. */
  onUploadUrl?: (url: string) => void;
  /**
   * Retries after transient errors (`isTransient`) per step: per chunk with tus, otherwise per request (default 3).
   * Only real progress resets the count.
   */
  retries?: number;
  /**
   * Delay before the first retry in ms (default 1000); it doubles with each attempt, up to 30 s. With the defaults a
   * step gives up after about 7 s.
   */
  retryDelayMs?: number;
};

/** Options of the helpers that create something: like `UploadOptions`, plus the `Idempotency-Key`. */
export type CreateOptions = Pick<UploadOptions, "signal" | "retries" | "retryDelayMs"> & {
  /**
   * Key of the operation (ADR 0011), default: a new one per call. To retry an operation later (a new call after an
   * error), pass the same key; then nothing is created twice.
   */
  idempotencyKey?: string;
};

/**
 * Options that belong to a single file: each has its own tus upload (`uploadUrl`, `onUploadUrl`) and its own progress
 * (`onProgress`).
 */
export type FileUploadOptions = Pick<UploadOptions, "uploadUrl" | "onUploadUrl" | "onProgress">;

/** A file for `uploadVersion`, `uploadAsset` and `uploadCandidates`; the first one is the main file. */
export type UploadFile = {
  path: string;
  data: Blob;
  mime?: string;
  role?: "main" | "extra";
  /** Only for this file, see `FileUploadOptions`. */
  upload?: FileUploadOptions;
};

/**
 * Options of `uploadVersion`, `uploadAsset` and `uploadCandidates` that are the same for all files (abort, sizes,
 * retries); what belongs to one file goes in `UploadFile.upload`. Plus the `Idempotency-Key` of the create request.
 */
export type UploadFilesOptions = Omit<UploadOptions, keyof FileUploadOptions | "mime"> &
  Pick<CreateOptions, "idempotencyKey">;

/** Waits `ms`; an abort ends the wait at once with the signal's reason. */
function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** How often in a row a step may fail before the helper gives up (`UploadOptions.retries`). */
export const DEFAULT_RETRIES = 3;
/** Longest delay between two attempts. */
const MAX_RETRY_DELAY_MS = 30_000;

const retryDelay = (options: Pick<UploadOptions, "retryDelayMs">, failures: number) =>
  Math.min((options.retryDelayMs ?? 1000) * 2 ** (failures - 1), MAX_RETRY_DELAY_MS);

/** Runs `attempt` and retries it after transient errors with a growing delay. */
async function withRetries<T>(
  options: Pick<UploadOptions, "signal" | "retries" | "retryDelayMs">,
  attempt: () => Promise<T>,
): Promise<T> {
  for (let failures = 1; ; failures++) {
    try {
      return await attempt();
    } catch (err) {
      if (options.signal?.aborted || !isTransient(err)) throw err;
      if (failures > (options.retries ?? DEFAULT_RETRIES)) throw err;
      await sleep(retryDelay(options, failures), options.signal);
    }
  }
}

/** Signal of a request: on `init` or, when openapi-fetch builds the request itself, on the `Request`. */
const signalOf = (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  init?.signal ?? (input instanceof Request ? input.signal : undefined);

export function createKisteClient(options: ClientOptions) {
  const base = `${options.baseUrl.replace(/\/+$/, "")}/api/v1`;
  const auth: Record<string, string> = options.token
    ? { Authorization: `Bearer ${options.token}` }
    : {};
  // Resolve only at call time so that a global fetch replaced later (e.g. in tests) takes effect.
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const api = createClient<paths>({ baseUrl: base, headers: auth, fetch: doFetch });

  /** `fetch` of the helpers: no response (the `TypeError` of `fetch`) becomes a `KisteNetworkError`; an abort stays as it is. */
  const send: typeof fetch = async (input, init) => {
    try {
      return await doFetch(input, init);
    } catch (err) {
      if (signalOf(input, init)?.aborted || !(err instanceof TypeError)) throw err;
      throw new KisteNetworkError(err);
    }
  };
  /** The same typed client for the helpers, with their error kinds. */
  const helperApi = createClient<paths>({ baseUrl: base, headers: auth, fetch: send });

  /** Unwraps the result of a `helperApi` call: a response without JSON is a protocol error. */
  async function call<T>(
    request: Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<T> {
    let result: Awaited<typeof request>;
    try {
      result = await request;
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new KisteProtocolError("Server response is not JSON", { cause: err });
      }
      throw err;
    }
    if (result.response.ok && result.data === undefined && result.response.status !== 204) {
      throw new KisteProtocolError(`Empty response (HTTP ${result.response.status})`);
    }
    return unwrap(result);
  }

  // Only paths below `base`, no absolute URLs: this way the token never goes to a foreign server.
  async function request(path: string, init: RequestInit = {}) {
    const res = await send(`${base}${path}`, {
      ...init,
      headers: { ...auth, ...(init.headers as Record<string, string> | undefined) },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => undefined);
      throw new KisteApiError(res.status, body);
    }
    return res;
  }

  /** Body of a successful response as JSON; if it is not JSON, a protocol error. */
  async function jsonOf<T>(res: Response): Promise<T> {
    try {
      return (await res.json()) as T;
    } catch (err) {
      throw new KisteProtocolError("Server response is not JSON", { cause: err });
    }
  }

  const tus = { "Tus-Resumable": "1.0.0" };
  const root = new URL(base).href;
  /**
   * Path below `base` for an address that comes from the server (`Location`, possibly via a proxy) or from the
   * caller's storage: only follow addresses there, so that the token never goes to a foreign server.
   */
  function below(url: string): string {
    const href = new URL(url, base).href;
    if (!href.startsWith(`${root}/`)) {
      // Another attempt would only create another tus upload whose location does not fit either.
      throw new KisteProtocolError(`Upload location outside the API: ${href}`, {
        transient: false,
      });
    }
    return href.slice(root.length);
  }
  const isGone = (err: unknown) =>
    err instanceof KisteApiError && (err.status === 404 || err.status === 410);

  /** PUT /blobs; the same content yields the same blob, so a retry creates nothing twice. */
  async function uploadDirect(data: Blob, mime: string, upload: UploadOptions): Promise<BlobInfo> {
    upload.onProgress?.(0, data.size);
    const blob = await withRetries(upload, async () =>
      jsonOf<BlobInfo>(
        await request("/blobs", {
          method: "PUT",
          headers: { "Content-Type": mime },
          body: data,
          signal: upload.signal,
        }),
      ),
    );
    upload.onProgress?.(data.size, data.size);
    return blob;
  }

  /**
   * tus 1.0: create, send in chunks, and after connection errors resume (with a growing delay) from the HEAD offset.
   * With `uploadUrl` it continues an earlier upload.
   */
  async function uploadTus(
    data: Blob,
    mime: string,
    chunkSize: number,
    upload: UploadOptions,
  ): Promise<BlobInfo> {
    const { signal } = upload;
    const report = (sent: number) => upload.onProgress?.(sent, data.size);
    /** Reads Upload-Offset strictly: an integer from 0 to the file size. */
    const readOffset = (res: Response) => {
      const raw = res.headers.get("upload-offset") ?? "";
      if (!/^\d+$/.test(raw) || Number(raw) > data.size) {
        throw new KisteProtocolError(`Invalid upload offset from the server: "${raw}"`);
      }
      return Number(raw);
    };
    async function create(): Promise<string> {
      const created = await request("/uploads", {
        method: "POST",
        headers: {
          ...tus,
          "Upload-Length": String(data.size),
          "Upload-Metadata": `filetype ${btoa(mime)}`,
        },
        signal,
      });
      const path = below(created.headers.get("location") ?? "");
      upload.onUploadUrl?.(path);
      return path;
    }

    let path: string | undefined;
    try {
      if (upload.uploadUrl) path = below(`${base}${upload.uploadUrl}`);
    } catch {
      // Address outside the API: ignore it, a new upload starts.
    }
    // A resumed upload must first be asked for its offset.
    let sync = path !== undefined;
    let offset = 0;
    let sha256 = "";
    let failures = 0;
    let restarted = false;
    /** Expired, deleted or foreign: start over once with a new upload. */
    const startOver = () => {
      restarted = true;
      path = undefined;
      sync = false;
      offset = 0;
      report(0);
    };
    report(0);
    while (true) {
      path ??= await create();
      try {
        if (sync) {
          const head = await request(path, { method: "HEAD", headers: tus, signal });
          // A different length means: not the upload of this file.
          const length = head.headers.get("upload-length");
          if (length !== null && Number(length) !== data.size && !restarted) {
            startOver();
            continue;
          }
          offset = readOffset(head);
          sync = false;
          report(offset);
        }
        if (offset >= data.size) break;
        const res = await request(path, {
          method: "PATCH",
          headers: {
            ...tus,
            "Upload-Offset": String(offset),
            "Content-Type": "application/offset+octet-stream",
          },
          body: data.slice(offset, offset + chunkSize),
          signal,
        });
        const next = readOffset(res);
        // Only real progress resets the failure count, otherwise the upload loops forever.
        if (next <= offset) {
          throw new KisteProtocolError(`No upload progress (offset ${next})`);
        }
        offset = next;
        failures = 0;
        report(offset);
        if (offset === data.size) {
          sha256 = res.headers.get("kiste-blob-sha256") ?? "";
          break;
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        if (isGone(err) && !restarted) {
          startOver();
          continue;
        }
        if (!isTransient(err) || ++failures > (upload.retries ?? DEFAULT_RETRIES)) throw err;
        await sleep(retryDelay(upload, failures), signal);
        sync = true;
      }
    }
    // ponytail: if the very last response is lost, the hash is missing; then repeat the upload without `uploadUrl`.
    if (!sha256) {
      throw new KisteProtocolError("Upload complete, but the server sent no hash");
    }
    return { sha256, size: data.size, mime };
  }

  /** Uploads a file; returns the blob with its SHA-256. The same content is stored only once. */
  function uploadBlob(data: Blob, upload: UploadOptions = {}): Promise<BlobInfo> {
    const mime = upload.mime ?? (data.type || "application/octet-stream");
    return data.size <= (upload.directLimit ?? DIRECT_UPLOAD_LIMIT)
      ? uploadDirect(data, mime, upload)
      : uploadTus(data, mime, upload.chunkSize ?? 8 * 1024 * 1024, upload);
  }

  /** Uploads files one after another. `options` applies to all, `UploadFile.upload` only to its own file. */
  async function uploadFiles(
    files: UploadFile[],
    options: Omit<UploadFilesOptions, "idempotencyKey">,
  ) {
    const uploaded: components["schemas"]["VersionFileInput"][] = [];
    for (const [i, file] of files.entries()) {
      const blob = await uploadBlob(file.data, { ...options, ...file.upload, mime: file.mime });
      // The declared type goes into the version: the blob's type is that of whoever uploaded the bytes first.
      const mime = file.mime ?? file.data.type;
      uploaded.push({
        path: file.path,
        sha256: blob.sha256,
        role: file.role ?? (i === 0 ? "main" : "extra"),
        ...(mime && { mime }),
      });
    }
    return uploaded;
  }

  return {
    /** The typed client for all endpoints, e.g. `api.GET("/assets/{id}", …)`. */
    api,

    uploadBlob,

    /** Discards a started tus upload (`url` from `onUploadUrl`) so that it takes up no space. */
    async cancelUpload(url: string): Promise<void> {
      try {
        await request(below(`${base}${url}`), { method: "DELETE", headers: tus });
      } catch (err) {
        if (!isGone(err)) throw err;
      }
    },

    /**
     * A new project (`POST /projects`): global admins and agent tokens without a project restriction (ADR 0020). With
     * `Idempotency-Key` and retries like `uploadVersion`: if the response was lost, still only one project is created.
     * If the slug is taken, an agent gets 409 `slug_taken` (`KisteApiError`, `details.project` names the existing
     * project), a signed-in user gets a free slug with a number appended.
     */
    async createProject(body: ProjectCreate, options: CreateOptions = {}): Promise<Project> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.POST("/projects", {
            params: { header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /**
     * Uploads files and makes a new version from them. The first file is the main file. The create request carries an
     * `Idempotency-Key` and is retried after transient errors: if the response was lost, still only one version is
     * created. Errors are `KisteApiError`, `KisteNetworkError` or `KisteProtocolError`. For a candidate set this
     * silently creates a candidate (ADR 0006); to avoid that, check `Asset.kind` first.
     */
    async uploadVersion(
      assetId: string,
      files: UploadFile[],
      details: Omit<components["schemas"]["VersionCreate"], "files"> = {},
      upload: UploadFilesOptions = {},
    ): Promise<Version> {
      const { idempotencyKey = newIdempotencyKey(), ...options } = upload;
      const uploaded = await uploadFiles(files, options);
      return withRetries(options, () =>
        call(
          helperApi.POST("/assets/{id}/versions", {
            params: { path: { id: assetId }, header: { "idempotency-key": idempotencyKey } },
            body: { ...details, files: uploaded },
            signal: options.signal,
          }),
        ),
      );
    },

    /**
     * Like `uploadVersion`, but for a new asset with its first version (`POST /assets` with `version`, one call, one
     * `Idempotency-Key`): if the response was lost, still only one asset is created, no `anchor-2`.
     */
    async uploadAsset(
      asset: AssetCreate,
      files: UploadFile[],
      details: Omit<components["schemas"]["VersionCreate"], "files"> = {},
      upload: UploadFilesOptions = {},
    ): Promise<Asset> {
      const { idempotencyKey = newIdempotencyKey(), ...options } = upload;
      const uploaded = await uploadFiles(files, options);
      return withRetries(options, () =>
        call(
          helperApi.POST("/assets", {
            params: { header: { "idempotency-key": idempotencyKey } },
            body: { ...asset, version: { ...details, files: uploaded } },
            signal: options.signal,
          }),
        ),
      );
    },

    /**
     * A new, empty candidate set in a project (ID or slug). With `Idempotency-Key` and retries like `uploadVersion`:
     * if the response was lost, still only one set is created, no `run-2`.
     */
    async createCandidateSet(
      project: string,
      body: CandidateSetCreate,
      options: CreateOptions = {},
    ): Promise<CandidateSet> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.POST("/projects/{project}/candidate-sets", {
            params: { path: { project }, header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /**
     * Uploads files and makes candidates of a set from them, one per entry of `candidates` (its first file is the main
     * file). All in one call, at most 100 (`CANDIDATES_PER_REQUEST`, otherwise the server rejects the request); either
     * all are created or none. The create request carries an `Idempotency-Key` and is retried after transient errors,
     * as with `uploadVersion`: if the response was lost, the candidates are still created only once. Creating many
     * files in batches needs a separate key per batch. Returns the candidates in the order of `candidates`.
     */
    async uploadCandidates(
      setId: string,
      candidates: { files: UploadFile[]; details?: Omit<VersionCreate, "files"> }[],
      upload: UploadFilesOptions = {},
    ): Promise<Candidate[]> {
      const { idempotencyKey = newIdempotencyKey(), ...options } = upload;
      const created: VersionCreate[] = [];
      for (const candidate of candidates) {
        created.push({ ...candidate.details, files: await uploadFiles(candidate.files, options) });
      }
      const list = await withRetries(options, () =>
        call(
          helperApi.POST("/candidate-sets/{id}/candidates", {
            params: { path: { id: setId }, header: { "idempotency-key": idempotencyKey } },
            body: { candidates: created },
            signal: options.signal,
          }),
        ),
      );
      return list.items;
    },

    /**
     * Keeps candidates (IDs, not numbers) as a new asset (ADR 0020). With `Idempotency-Key` and retries like
     * `uploadVersion`: if the response was lost, retrying with the same key returns the first response instead of
     * "already kept" (409).
     */
    async promoteCandidates(
      setId: string,
      body: CandidatesPromote,
      options: CreateOptions = {},
    ): Promise<PromoteResult> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.POST("/candidate-sets/{id}/promote", {
            params: { path: { id: setId }, header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /**
     * Sets an agent's favorite (ADR 0020, agent tokens only): the candidate with number `number` becomes the current
     * version of the target; the response is the set with `favorite`, `pick` and `target`. With `Idempotency-Key` and
     * retries like `uploadVersion`: if the response was lost, still no second target is created.
     */
    async setFavorite(
      setId: string,
      number: number,
      options: CreateOptions = {},
    ): Promise<CandidateSet> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.PUT("/candidate-sets/{id}/favorite", {
            params: { path: { id: setId }, header: { "idempotency-key": idempotencyKey } },
            body: { number },
            signal,
          }),
        ),
      );
    },

    /**
     * Reports a built version (ADR 0021, agent tokens only, raw sets only): version `body.version` of the target (the
     * current one if omitted) was built from the candidate with number `body.number`; if the set has no target yet,
     * `body.asset` names one. The response names the set, the version and whether the candidate is the pick
     * (`isPick`). With `Idempotency-Key` and retries like `setFavorite`.
     */
    async setBuilt(
      setId: string,
      body: SetBuiltInput,
      options: CreateOptions = {},
    ): Promise<SetBuilt> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.PUT("/candidate-sets/{id}/built", {
            params: { path: { id: setId }, header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /**
     * Decides on a set (ADR 0020, not for agents): pick a candidate (`picked`) or "none fits" (`none`, which also
     * needs the scope `comment`). With `Idempotency-Key` and retries like `setFavorite`.
     */
    async decideSet(
      setId: string,
      body: SetDecisionInput,
      options: CreateOptions = {},
    ): Promise<CandidateSet> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.PUT("/candidate-sets/{id}/decision", {
            params: { path: { id: setId }, header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /** Blob as a Response (stream); `range` e.g. `bytes=0-1023`. */
    downloadBlob(sha256: string, range?: string): Promise<Response> {
      return request(`/blobs/${sha256}`, range ? { headers: { Range: range } } : {});
    },

    /**
     * Presigned upload URL for one file (1 hour, single use, ADR 0009). The file then goes to `url` via `PUT` without a
     * token, e.g. `curl -sS --fail-with-body -T image.png "$url"`; the response is the new version or the candidate.
     * With `Idempotency-Key` and retries like `uploadVersion`: even after a lost response there is only one intent.
     */
    async createUploadIntent(
      body: UploadIntentCreate,
      options: CreateOptions = {},
    ): Promise<UploadIntent> {
      const { idempotencyKey = newIdempotencyKey(), signal } = options;
      return withRetries(options, () =>
        call(
          helperApi.POST("/upload-intents", {
            params: { header: { "idempotency-key": idempotencyKey } },
            body,
            signal,
          }),
        ),
      );
    },

    /** Presigned download URL for a file (`path`) or rendition of a version (15 minutes, ADR 0009). */
    async createDownloadUrl(body: DownloadUrlCreate): Promise<DownloadUrl> {
      return call(helperApi.POST("/download-urls", { body }));
    },

    /** A file of a version as a Response (stream). */
    downloadFile(assetId: string, version: number, path: string): Promise<Response> {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return request(`/assets/${encodeURIComponent(assetId)}/versions/${version}/files/${encoded}`);
    },
  };
}

export type KisteClient = ReturnType<typeof createKisteClient>;
export type Invitation = components["schemas"]["Invitation"];
export type InvitationCreated = components["schemas"]["InvitationCreated"];
export type AccountLinkLookup = components["schemas"]["AccountLinkLookup"];
export type PasswordResetCreated = components["schemas"]["PasswordResetCreated"];
export type ShareLink = components["schemas"]["ShareLink"];
export type ShareLinkCreated = components["schemas"]["ShareLinkCreated"];
export type SharedAsset = components["schemas"]["SharedAsset"];
