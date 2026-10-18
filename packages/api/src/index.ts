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
};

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

  async function uploadDirect(data: Blob, mime: string): Promise<BlobInfo> {
    const res = await request("/blobs", {
      method: "PUT",
      headers: { "Content-Type": mime },
      body: data,
    });
    return (await res.json()) as BlobInfo;
  }

  /** tus 1.0: anlegen, in Abschnitten senden, nach Verbindungsfehlern per HEAD-Offset fortsetzen. */
  async function uploadTus(data: Blob, mime: string, chunkSize: number): Promise<BlobInfo> {
    const tus = { "Tus-Resumable": "1.0.0" };
    const created = await request("/uploads", {
      method: "POST",
      headers: {
        ...tus,
        "Upload-Length": String(data.size),
        "Upload-Metadata": `filetype ${btoa(mime)}`,
      },
    });
    // Location kommt vom Server (evtl. über einen Proxy): nur unterhalb von `base` folgen.
    const root = new URL(base).href;
    const location = new URL(created.headers.get("location") ?? "", base).href;
    if (!location.startsWith(`${root}/`)) {
      throw new Error(`Upload-Location außerhalb der API: ${location}`);
    }
    const path = location.slice(root.length);
    /** Upload-Offset streng lesen: ganze Zahl von 0 bis zur Dateigröße. */
    const readOffset = (res: Response) => {
      const raw = res.headers.get("upload-offset") ?? "";
      if (!/^\d+$/.test(raw) || Number(raw) > data.size) {
        throw new Error(`Ungültiger Upload-Offset vom Server: "${raw}"`);
      }
      return Number(raw);
    };
    let offset = 0;
    let sha256 = "";
    let failures = 0;
    while (offset < data.size) {
      try {
        const res = await request(path, {
          method: "PATCH",
          headers: {
            ...tus,
            "Upload-Offset": String(offset),
            "Content-Type": "application/offset+octet-stream",
          },
          body: data.slice(offset, offset + chunkSize),
        });
        const next = readOffset(res);
        // Nur echter Fortschritt setzt die Fehlerzählung zurück, sonst kreist der Upload endlos.
        if (next <= offset) throw new Error(`Kein Fortschritt beim Upload (Offset ${next})`);
        offset = next;
        failures = 0;
        if (offset === data.size) sha256 = res.headers.get("kiste-blob-sha256") ?? "";
      } catch (err) {
        if (err instanceof KisteApiError || ++failures > 3) throw err;
        const head = await request(path, { method: "HEAD", headers: tus });
        offset = readOffset(head);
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
        ? uploadDirect(data, mime)
        : uploadTus(data, mime, upload.chunkSize ?? 8 * 1024 * 1024);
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

    /** Datei einer Version als Response (Stream). */
    downloadFile(assetId: string, version: number, path: string): Promise<Response> {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return request(`/assets/${encodeURIComponent(assetId)}/versions/${version}/files/${encoded}`);
    },
  };
}

export type KisteClient = ReturnType<typeof createKisteClient>;
