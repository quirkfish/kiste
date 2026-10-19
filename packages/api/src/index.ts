// Typsicherer Client für die Kiste-API. Die Typen in schema.ts erzeugt `pnpm api:generate` aus der OpenAPI-Spezifikation.
import createClient from "openapi-fetch";
import type { components, paths } from "./schema.ts";

export type { components, paths };
export type Project = components["schemas"]["Project"];
export type Asset = components["schemas"]["Asset"];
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
export type CandidateMark = components["schemas"]["CandidateMark"];
export type Me = components["schemas"]["Me"];
export type TokenScope = components["schemas"]["TokenScope"];
export type ApiToken = components["schemas"]["ApiToken"];
export type ApiTokenCreated = components["schemas"]["ApiTokenCreated"];
export type Agent = components["schemas"]["Agent"];
export type OpenFeedback = components["schemas"]["OpenFeedback"];
export type FeedbackGroup = components["schemas"]["FeedbackGroup"];
export type FeedbackThread = components["schemas"]["FeedbackThread"];
export type FeedbackMark = components["schemas"]["FeedbackMark"];
export type UploadIntentCreate = components["schemas"]["UploadIntentCreate"];
export type UploadIntent = components["schemas"]["UploadIntent"];
export type DownloadUrlCreate = components["schemas"]["DownloadUrlCreate"];
export type DownloadUrl = components["schemas"]["DownloadUrl"];

/** Bis zu dieser Größe geht ein Upload direkt per PUT /blobs, darüber fortsetzbar per tus. */
export const DIRECT_UPLOAD_LIMIT = 50 * 1024 * 1024;

export class KisteApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, body: unknown) {
    const error = (body as { error?: { code?: string; message?: string } } | undefined)?.error;
    super(error?.message ?? `HTTP ${status}`);
    this.name = "KisteApiError";
    this.status = status;
    this.code = error?.code;
  }
}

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
  /** Wartezeit vor dem ersten Wiederholen nach einem Verbindungsfehler in ms (Standard 1000); sie verdoppelt sich je Versuch. */
  retryDelayMs?: number;
};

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

/** So oft hintereinander darf ein Abschnitt scheitern, bevor der Upload aufgibt. */
const MAX_RETRIES = 3;

export function createKisteClient(options: ClientOptions) {
  const base = `${options.baseUrl.replace(/\/+$/, "")}/api/v1`;
  const auth: Record<string, string> = options.token
    ? { Authorization: `Bearer ${options.token}` }
    : {};
  // Erst beim Aufruf auflösen, damit ein später ersetztes globales fetch (z. B. in Tests) greift.
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const api = createClient<paths>({ baseUrl: base, headers: auth, fetch: doFetch });

  // Nur Pfade unter `base`, keine absoluten URLs: so geht das Token nie an einen fremden Server.
  async function request(path: string, init: RequestInit = {}) {
    const res = await doFetch(`${base}${path}`, {
      ...init,
      headers: { ...auth, ...(init.headers as Record<string, string> | undefined) },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => undefined);
      throw new KisteApiError(res.status, body);
    }
    return res;
  }

  const tus = { "Tus-Resumable": "1.0.0" };
  const root = new URL(base).href;
  /**
   * Pfad unterhalb von `base` zu einer Adresse, die vom Server (`Location`, evtl. über einen Proxy) oder
   * aus dem Speicher des Aufrufers kommt: nur dorthin folgen, damit das Token nie an einen fremden Server geht.
   */
  function below(url: string): string {
    const href = new URL(url, base).href;
    if (!href.startsWith(`${root}/`)) throw new Error(`Upload-Location außerhalb der API: ${href}`);
    return href.slice(root.length);
  }
  const isGone = (err: unknown) =>
    err instanceof KisteApiError && (err.status === 404 || err.status === 410);
  /**
   * Verbindungsfehler und die Antworten eines Proxys, dessen Server gerade neu startet (502, 503, 504)
   * wiederholen; jede andere Antwort des Servers (4xx, 500) ändert sich beim Wiederholen nicht.
   */
  const isTransient = (err: unknown) =>
    !(err instanceof KisteApiError) || [502, 503, 504].includes(err.status);

  async function uploadDirect(data: Blob, mime: string, upload: UploadOptions): Promise<BlobInfo> {
    upload.onProgress?.(0, data.size);
    const res = await request("/blobs", {
      method: "PUT",
      headers: { "Content-Type": mime },
      body: data,
      signal: upload.signal,
    });
    upload.onProgress?.(data.size, data.size);
    return (await res.json()) as BlobInfo;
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
        throw new Error(`Ungültiger Upload-Offset vom Server: "${raw}"`);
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
        if (next <= offset) throw new Error(`Kein Fortschritt beim Upload (Offset ${next})`);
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
        if (!isTransient(err) || ++failures > MAX_RETRIES) throw err;
        await sleep((upload.retryDelayMs ?? 1000) * 2 ** (failures - 1), signal);
        sync = true;
      }
    }
    // ponytail: geht die allerletzte Antwort verloren, fehlt der Hash; dann den Upload wiederholen.
    if (!sha256) throw new Error("Upload abgeschlossen, aber kein Hash vom Server erhalten");
    return { sha256, size: data.size, mime };
  }

  return {
    /** Der typisierte Client für alle Endpunkte, z. B. `api.GET("/assets/{id}", …)`. */
    api,

    /** Datei hochladen; liefert den Blob mit SHA-256. Gleicher Inhalt wird nur einmal gespeichert. */
    uploadBlob(data: Blob, upload: UploadOptions = {}): Promise<BlobInfo> {
      const mime = upload.mime ?? (data.type || "application/octet-stream");
      return data.size <= (upload.directLimit ?? DIRECT_UPLOAD_LIMIT)
        ? uploadDirect(data, mime, upload)
        : uploadTus(data, mime, upload.chunkSize ?? 8 * 1024 * 1024, upload);
    },

    /** Einen angefangenen tus-Upload verwerfen (`url` aus `onUploadUrl`), damit er keinen Platz belegt. */
    async cancelUpload(url: string): Promise<void> {
      try {
        await request(below(`${base}${url}`), { method: "DELETE", headers: tus });
      } catch (err) {
        if (!isGone(err)) throw err;
      }
    },

    /** Dateien hochladen und daraus eine neue Version machen. Die erste Datei ist die Hauptdatei. */
    async uploadVersion(
      assetId: string,
      files: { path: string; data: Blob; mime?: string; role?: "main" | "extra" }[],
      details: Omit<components["schemas"]["VersionCreate"], "files"> = {},
      upload: UploadOptions = {},
    ): Promise<Version> {
      const uploaded = [];
      for (const [i, file] of files.entries()) {
        const blob = await this.uploadBlob(file.data, { ...upload, mime: file.mime });
        uploaded.push({
          path: file.path,
          sha256: blob.sha256,
          role: file.role ?? (i === 0 ? "main" : "extra"),
        });
      }
      return unwrap(
        await api.POST("/assets/{id}/versions", {
          params: { path: { id: assetId } },
          body: { ...details, files: uploaded },
        }),
      );
    },

    /** Blob als Response (Stream); `range` z. B. `bytes=0-1023`. */
    downloadBlob(sha256: string, range?: string): Promise<Response> {
      return request(`/blobs/${sha256}`, range ? { headers: { Range: range } } : {});
    },

    /**
     * Vorsignierte Upload-URL für eine Datei (1 Stunde, einmal nutzbar, ADR 0009). Die Datei geht danach ohne Token
     * per `PUT` an `url`, z. B. `curl -fsS -T bild.png "$url"`; die Antwort ist die neue Version bzw. der Kandidat.
     */
    async createUploadIntent(body: UploadIntentCreate): Promise<UploadIntent> {
      return unwrap(await api.POST("/upload-intents", { body }));
    },

    /** Vorsignierte Download-URL für eine Datei (`path`) oder Rendition einer Version (15 Minuten, ADR 0009). */
    async createDownloadUrl(body: DownloadUrlCreate): Promise<DownloadUrl> {
      return unwrap(await api.POST("/download-urls", { body }));
    },

    /** Datei einer Version als Response (Stream). */
    downloadFile(assetId: string, version: number, path: string): Promise<Response> {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return request(`/assets/${encodeURIComponent(assetId)}/versions/${version}/files/${encoded}`);
    },
  };
}

export type KisteClient = ReturnType<typeof createKisteClient>;
