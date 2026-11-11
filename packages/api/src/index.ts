// Typsicherer Client für die Kiste-API. Die Typen in schema.ts erzeugt `pnpm api:generate` aus der OpenAPI-Spezifikation.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema.ts";

export type { components, paths };
export type Project = components["schemas"]["Project"];
export type ProjectCreate = components["schemas"]["ProjectCreate"];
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

/** Bis zu dieser Größe geht ein Upload direkt per PUT /blobs, darüber fortsetzbar per tus. */
export const DIRECT_UPLOAD_LIMIT = 50 * 1024 * 1024;

/*
 * Fehlerarten der Hilfen (`uploadBlob`, `uploadVersion`, `createUploadIntent`, …), unterscheidbar per `instanceof` oder
 * `kind` (ADR 0011): Der Server antwortete mit einem Fehler (`http`), er war nicht erreichbar (`network`), oder seine
 * Antwort passte nicht zum Protokoll (`protocol`). Ein Abbruch über `signal` bleibt der Grund des Signals. `api` ist
 * openapi-fetch und liefert Fehler im Ergebnis, `unwrap` macht daraus einen `KisteApiError`.
 */

/**
 * Antwort des Servers mit Fehlerstatus; `code` und `details` aus dem Fehlerobjekt `{ error: { code, message, details } }`,
 * falls es eines ist. `details` ist ungeprüft (die Form hängt vom Code ab, etwa die bestehende Verwerfung bei
 * `already_rejected`); wer es liest, prüft die Form selbst.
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

/** Keine Antwort: Server nicht erreichbar, Verbindung abgerissen. Der Fehler von `fetch` steht in `cause`. */
export class KisteNetworkError extends Error {
  readonly kind = "network";

  constructor(cause: unknown) {
    super(
      `Keine Verbindung zum Server: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    );
    this.name = "KisteNetworkError";
  }
}

/**
 * Eine Antwort, die nicht zum Protokoll passt: kein JSON, ungültiger Upload-Offset, fehlender Hash, fremde Adresse.
 * `transient`: ob ein neuer Versuch helfen kann (Standard ja, etwa nach der HTML-Seite eines Proxys); eine fremde
 * Upload-Location kommt dagegen bei jedem Versuch wieder.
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
 * Lohnt ein neuer Versuch? Ohne Antwort oder mit unpassender ja (außer einer fremden Upload-Location), ebenso bei den Antworten eines Proxys, dessen Server
 * gerade neu startet (502, 503, 504), und solange eine Anfrage mit demselben `Idempotency-Key` noch läuft (409
 * `idempotency_in_progress`). Jede andere Antwort des Servers (4xx, 500) ändert sich beim Wiederholen nicht; andere
 * Fehler (ein Abbruch, die Frist eines eigenen `fetch`) gehen unverändert an den Aufrufer.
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
 * Neuer `Idempotency-Key` (ADR 0011): 128 Zufallsbits als Hex. `crypto.getRandomValues` statt `randomUUID`, weil Browser
 * `randomUUID` nur in sicheren Kontexten haben und Kiste im LAN auch über `http://` läuft.
 */
export const newIdempotencyKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

/** Ergebnis von `client.api.GET(…)` usw. auspacken; Fehler werden zu `KisteApiError`, 204 zu `undefined`. */
export function unwrap<T>(result: { data?: T; error?: unknown; response: Response }): T {
  const { data, response } = result;
  if (!response.ok || (data === undefined && response.status !== 204)) {
    throw new KisteApiError(response.status, result.error);
  }
  return data as T;
}

export type ClientOptions = {
  /** Absolute Adresse des Servers, z. B. `http://nas:3000` oder `window.location.origin`. */
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
};

export type UploadOptions = {
  mime?: string;
  /** Größe der tus-Abschnitte (Standard 8 MB). */
  chunkSize?: number;
  /** Ab dieser Größe tus statt PUT (Standard 50 MB). */
  directLimit?: number;
  /** Bricht den Upload ab: laufende Anfragen enden, `uploadBlob` lehnt mit dem Grund des Signals ab. */
  signal?: AbortSignal;
  /** Vom Server bestätigte Bytes und Gesamtgröße; bei tus nach jedem Abschnitt, bei PUT nur zu Beginn und am Ende. */
  onProgress?: (sent: number, total: number) => void;
  /** Setzt einen früheren tus-Upload fort (Wert aus `onUploadUrl`); ist er abgelaufen oder passt er nicht, beginnt ein neuer. */
  uploadUrl?: string;
  /** Meldet den Pfad des angelegten tus-Uploads unterhalb der API, z. B. `/uploads/abc`, zum späteren Fortsetzen. */
  onUploadUrl?: (url: string) => void;
  /**
   * Wiederholungen nach vorübergehenden Fehlern (`isTransient`) je Schritt: je Abschnitt bei tus, sonst je Anfrage
   * (Standard 3). Nur echter Fortschritt setzt die Zählung zurück.
   */
  retries?: number;
  /**
   * Wartezeit vor dem ersten Wiederholen in ms (Standard 1000); sie verdoppelt sich je Versuch, höchstens auf 30 s. Mit
   * den Standardwerten gibt ein Schritt nach rund 7 s auf.
   */
  retryDelayMs?: number;
};

/** Optionen der Hilfen, die etwas anlegen: wie `UploadOptions`, dazu der `Idempotency-Key`. */
export type CreateOptions = Pick<UploadOptions, "signal" | "retries" | "retryDelayMs"> & {
  /**
   * Schlüssel des Vorgangs (ADR 0011), Standard: ein neuer je Aufruf. Wer einen Vorgang später noch einmal versucht (ein
   * neuer Aufruf nach einem Fehler), gibt denselben mit; dann entsteht nichts doppelt.
   */
  idempotencyKey?: string;
};

/**
 * Optionen, die zu einer einzelnen Datei gehören: Jede hat ihren eigenen tus-Upload (`uploadUrl`, `onUploadUrl`) und ihren
 * eigenen Fortschritt (`onProgress`).
 */
export type FileUploadOptions = Pick<UploadOptions, "uploadUrl" | "onUploadUrl" | "onProgress">;

/** Eine Datei für `uploadVersion`, `uploadAsset` und `uploadCandidates`; die erste ist die Hauptdatei. */
export type UploadFile = {
  path: string;
  data: Blob;
  mime?: string;
  role?: "main" | "extra";
  /** Nur für diese Datei, siehe `FileUploadOptions`. */
  upload?: FileUploadOptions;
};

/**
 * Optionen von `uploadVersion`, `uploadAsset` und `uploadCandidates`, für alle Dateien gleich (Abbruch, Größen, Wiederholen); was zu einer
 * Datei gehört, steht an `UploadFile.upload`. Dazu der `Idempotency-Key` des Anlegens.
 */
export type UploadFilesOptions = Omit<UploadOptions, keyof FileUploadOptions | "mime"> &
  Pick<CreateOptions, "idempotencyKey">;

/** Wartet `ms`; ein Abbruch beendet das Warten sofort mit dem Grund des Signals. */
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

/** So oft hintereinander darf ein Schritt scheitern, bevor die Hilfe aufgibt (`UploadOptions.retries`). */
export const DEFAULT_RETRIES = 3;
/** Höchste Wartezeit zwischen zwei Versuchen. */
const MAX_RETRY_DELAY_MS = 30_000;

const retryDelay = (options: Pick<UploadOptions, "retryDelayMs">, failures: number) =>
  Math.min((options.retryDelayMs ?? 1000) * 2 ** (failures - 1), MAX_RETRY_DELAY_MS);

/** Führt `attempt` aus und wiederholt es nach vorübergehenden Fehlern mit wachsender Wartezeit. */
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

/** Signal einer Anfrage: an `init` oder, wenn openapi-fetch sie selbst baut, an der `Request`. */
const signalOf = (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  init?.signal ?? (input instanceof Request ? input.signal : undefined);

export function createKisteClient(options: ClientOptions) {
  const base = `${options.baseUrl.replace(/\/+$/, "")}/api/v1`;
  const auth: Record<string, string> = options.token
    ? { Authorization: `Bearer ${options.token}` }
    : {};
  // Erst beim Aufruf auflösen, damit ein später ersetztes globales fetch (z. B. in Tests) greift.
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const api = createClient<paths>({ baseUrl: base, headers: auth, fetch: doFetch });

  /** `fetch` der Hilfen: Ohne Antwort (der `TypeError` von `fetch`) wird ein `KisteNetworkError`, ein Abbruch bleibt. */
  const send: typeof fetch = async (input, init) => {
    try {
      return await doFetch(input, init);
    } catch (err) {
      if (signalOf(input, init)?.aborted || !(err instanceof TypeError)) throw err;
      throw new KisteNetworkError(err);
    }
  };
  /** Derselbe typisierte Client für die Hilfen, mit ihren Fehlerarten. */
  const helperApi = createClient<paths>({ baseUrl: base, headers: auth, fetch: send });

  /** Ergebnis eines Aufrufs von `helperApi` auspacken: eine Antwort ohne JSON ist ein Protokollfehler. */
  async function call<T>(
    request: Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<T> {
    let result: Awaited<typeof request>;
    try {
      result = await request;
    } catch (err) {
      if (err instanceof SyntaxError) {
        throw new KisteProtocolError("Antwort des Servers ist kein JSON", { cause: err });
      }
      throw err;
    }
    if (result.response.ok && result.data === undefined && result.response.status !== 204) {
      throw new KisteProtocolError(`Leere Antwort (HTTP ${result.response.status})`);
    }
    return unwrap(result);
  }

  // Nur Pfade unter `base`, keine absoluten URLs: so geht das Token nie an einen fremden Server.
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

  /** Body einer erfolgreichen Antwort als JSON; ist er keins, ein Protokollfehler. */
  async function jsonOf<T>(res: Response): Promise<T> {
    try {
      return (await res.json()) as T;
    } catch (err) {
      throw new KisteProtocolError("Antwort des Servers ist kein JSON", { cause: err });
    }
  }

  const tus = { "Tus-Resumable": "1.0.0" };
  const root = new URL(base).href;
  /**
   * Pfad unterhalb von `base` zu einer Adresse, die vom Server (`Location`, evtl. über einen Proxy) oder
   * aus dem Speicher des Aufrufers kommt: nur dorthin folgen, damit das Token nie an einen fremden Server geht.
   */
  function below(url: string): string {
    const href = new URL(url, base).href;
    if (!href.startsWith(`${root}/`)) {
      // Ein neuer Versuch legte nur einen weiteren tus-Upload an, dessen Location wieder nicht passt.
      throw new KisteProtocolError(`Upload-Location außerhalb der API: ${href}`, {
        transient: false,
      });
    }
    return href.slice(root.length);
  }
  const isGone = (err: unknown) =>
    err instanceof KisteApiError && (err.status === 404 || err.status === 410);

  /** PUT /blobs; gleicher Inhalt ergibt denselben Blob, ein neuer Versuch legt also nichts doppelt an. */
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
   * tus 1.0: anlegen, in Abschnitten senden, nach Verbindungsfehlern (mit wachsender Wartezeit) per
   * HEAD-Offset fortsetzen. Mit `uploadUrl` knüpft er an einen früheren Upload an.
   */
  async function uploadTus(
    data: Blob,
    mime: string,
    chunkSize: number,
    upload: UploadOptions,
  ): Promise<BlobInfo> {
    const { signal } = upload;
    const report = (sent: number) => upload.onProgress?.(sent, data.size);
    /** Upload-Offset streng lesen: ganze Zahl von 0 bis zur Dateigröße. */
    const readOffset = (res: Response) => {
      const raw = res.headers.get("upload-offset") ?? "";
      if (!/^\d+$/.test(raw) || Number(raw) > data.size) {
        throw new KisteProtocolError(`Ungültiger Upload-Offset vom Server: "${raw}"`);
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
      // Adresse außerhalb der API: ignorieren, ein neuer Upload beginnt.
    }
    // Ein fortgesetzter Upload muss erst nach seinem Stand gefragt werden.
    let sync = path !== undefined;
    let offset = 0;
    let sha256 = "";
    let failures = 0;
    let restarted = false;
    /** Abgelaufen, gelöscht oder fremd: einmal von vorn mit einem neuen Upload. */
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
          // Eine andere Länge heißt: nicht der Upload dieser Datei.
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
        // Nur echter Fortschritt setzt die Fehlerzählung zurück, sonst kreist der Upload endlos.
        if (next <= offset) {
          throw new KisteProtocolError(`Kein Fortschritt beim Upload (Offset ${next})`);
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
    // ponytail: geht die allerletzte Antwort verloren, fehlt der Hash; dann den Upload ohne `uploadUrl` wiederholen.
    if (!sha256) {
      throw new KisteProtocolError("Upload abgeschlossen, aber kein Hash vom Server erhalten");
    }
    return { sha256, size: data.size, mime };
  }

  /** Datei hochladen; liefert den Blob mit SHA-256. Gleicher Inhalt wird nur einmal gespeichert. */
  function uploadBlob(data: Blob, upload: UploadOptions = {}): Promise<BlobInfo> {
    const mime = upload.mime ?? (data.type || "application/octet-stream");
    return data.size <= (upload.directLimit ?? DIRECT_UPLOAD_LIMIT)
      ? uploadDirect(data, mime, upload)
      : uploadTus(data, mime, upload.chunkSize ?? 8 * 1024 * 1024, upload);
  }

  /** Dateien nacheinander hochladen. `options` gilt für alle, `UploadFile.upload` nur für die jeweilige Datei. */
  async function uploadFiles(
    files: UploadFile[],
    options: Omit<UploadFilesOptions, "idempotencyKey">,
  ) {
    const uploaded: components["schemas"]["VersionFileInput"][] = [];
    for (const [i, file] of files.entries()) {
      const blob = await uploadBlob(file.data, { ...options, ...file.upload, mime: file.mime });
      uploaded.push({
        path: file.path,
        sha256: blob.sha256,
        role: file.role ?? (i === 0 ? "main" : "extra"),
      });
    }
    return uploaded;
  }

  return {
    /** Der typisierte Client für alle Endpunkte, z. B. `api.GET("/assets/{id}", …)`. */
    api,

    uploadBlob,

    /** Einen angefangenen tus-Upload verwerfen (`url` aus `onUploadUrl`), damit er keinen Platz belegt. */
    async cancelUpload(url: string): Promise<void> {
      try {
        await request(below(`${base}${url}`), { method: "DELETE", headers: tus });
      } catch (err) {
        if (!isGone(err)) throw err;
      }
    },

    /**
     * Ein neues Projekt (`POST /projects`): globale Admins und Agenten-Tokens ohne Projektbeschränkung (ADR 0020). Mit
     * `Idempotency-Key` und Wiederholen wie `uploadVersion`: Ging die Antwort verloren, entsteht trotzdem nur ein
     * Projekt. Ist der Slug vergeben, bekommt ein Agent 409 `slug_taken` (`KisteApiError`, `details.project` nennt das
     * vorhandene Projekt), eine Anmeldung einen freien Slug mit angehängter Zahl.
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
     * Dateien hochladen und daraus eine neue Version machen. Die erste Datei ist die Hauptdatei. Das Anlegen trägt einen
     * `Idempotency-Key` und wird nach vorübergehenden Fehlern wiederholt: Ging die Antwort verloren, entsteht trotzdem
     * nur eine Version. Fehler sind `KisteApiError`, `KisteNetworkError` oder `KisteProtocolError`. Bei einem
     * Kandidaten-Set entsteht stillschweigend ein Kandidat (ADR 0006); wer das nicht will, prüft `Asset.kind` vorher.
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
     * Wie `uploadVersion`, nur für ein neues Asset mit erster Version (`POST /assets` mit `version`, ein Aufruf, ein
     * `Idempotency-Key`): Ging die Antwort verloren, entsteht trotzdem nur ein Asset, kein `anker-2`.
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
     * Ein neues, leeres Kandidaten-Set in einem Projekt (ID oder Slug). Mit `Idempotency-Key` und Wiederholen wie
     * `uploadVersion`: Ging die Antwort verloren, entsteht trotzdem nur ein Set, kein `lauf-2`.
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
     * Dateien hochladen und daraus Kandidaten eines Sets machen, je Eintrag von `candidates` einen (die erste Datei ist
     * seine Hauptdatei). Alle in einem Aufruf, höchstens 100 (`CANDIDATES_PER_REQUEST`, sonst lehnt der Server ab); sie
     * entstehen alle oder keiner. Das Anlegen trägt einen `Idempotency-Key` und wird nach vorübergehenden Fehlern
     * wiederholt, wie bei `uploadVersion`: Ging die Antwort verloren, entstehen die Kandidaten trotzdem nur einmal. Wer
     * viele Dateien in Stapeln anlegt, braucht je Stapel einen eigenen Schlüssel. Liefert die Kandidaten in der
     * Reihenfolge von `candidates`.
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
     * Kandidaten (IDs, nicht Nummern) als neues Asset behalten (ADR 0020). Mit `Idempotency-Key` und Wiederholen wie
     * `uploadVersion`: Ging die Antwort verloren, kommt beim Wiederholen mit demselben Schlüssel die erste Antwort statt
     * „schon behalten“ (409).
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
     * Den Favoriten eines Agenten setzen (ADR 0020, nur Agenten-Tokens): Der Kandidat mit der Nummer `number` wird die
     * aktuelle Version des Ziels; die Antwort ist das Set mit `favorite`, `pick` und `target`. Mit `Idempotency-Key` und
     * Wiederholen wie `uploadVersion`: Ging die Antwort verloren, entsteht trotzdem kein zweites Ziel.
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
     * Eine gebaute Version melden (ADR 0021, nur Agenten-Tokens, nur Rohmaterial-Sets): Aus dem Kandidaten mit der
     * Nummer `body.number` ist die Version `body.version` des Ziels entstanden (ohne Angabe die aktuelle); hat das Set
     * noch kein Ziel, nennt `body.asset` eines. Die Antwort nennt das Set, die Version und ob der Kandidat die Wahl ist
     * (`isPick`). Mit `Idempotency-Key` und Wiederholen wie `setFavorite`.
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
     * Über ein Set entscheiden (ADR 0020, nicht für Agenten): einen Kandidaten nehmen (`picked`) oder „Keiner passt“
     * (`none`, braucht dazu den Scope `comment`). Mit `Idempotency-Key` und Wiederholen wie `setFavorite`.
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

    /** Blob als Response (Stream); `range` z. B. `bytes=0-1023`. */
    downloadBlob(sha256: string, range?: string): Promise<Response> {
      return request(`/blobs/${sha256}`, range ? { headers: { Range: range } } : {});
    },

    /**
     * Vorsignierte Upload-URL für eine Datei (1 Stunde, einmal nutzbar, ADR 0009). Die Datei geht danach ohne Token
     * per `PUT` an `url`, z. B. `curl -sS --fail-with-body -T bild.png "$url"`; die Antwort ist die neue Version bzw. der Kandidat.
     * Mit `Idempotency-Key` und Wiederholen wie `uploadVersion`: Auch nach verlorener Antwort gibt es eine Absicht.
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

    /** Vorsignierte Download-URL für eine Datei (`path`) oder Rendition einer Version (15 Minuten, ADR 0009). */
    async createDownloadUrl(body: DownloadUrlCreate): Promise<DownloadUrl> {
      return call(helperApi.POST("/download-urls", { body }));
    },

    /** Datei einer Version als Response (Stream). */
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
