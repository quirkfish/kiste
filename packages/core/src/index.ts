// Domänenlogik und Typen, die Server, Web und CLI gemeinsam nutzen.
// Dieser Einstieg bleibt browsertauglich; Datenbankzugriff liegt unter `@kiste/core/db`.

export * from "./audit.ts";
export * from "./engine-hints.ts";
export * from "./roles.ts";

export const PRODUCT_NAME = "Kiste";

export const ASSET_TYPES = ["image", "model", "video", "audio", "text", "other"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/**
 * Art eines Assets (ADR 0006): ein normales Asset oder ein Kandidaten-Set, dessen Versionen die Kandidaten sind.
 * Listen, Zähler und Suche zeigen ohne ausdrücklichen Filter nur `asset`.
 */
export const ASSET_KINDS = ["asset", "candidate_set"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** Höchstzahl der Kandidaten, die ein Request anlegt. */
export const CANDIDATES_PER_REQUEST = 100;

/**
 * Entscheidung eines Menschen über ein Set (ADR 0020), gespeichert in `assets.set_outcome`: `picked` („Passt“, „Nehmen“:
 * ein Kandidat gilt) oder `none` („Keiner passt“). Ein Set mit Entscheidung ist entschieden; der alte Ausgang `refine`
 * (ADR 0014) wurde mit Migration 0028 zu `none`.
 */
export const SET_DECISIONS = ["picked", "none"] as const;
export type SetDecisionKind = (typeof SET_DECISIONS)[number];
/** Die Gründe einer Entscheidung „Keiner passt“: eine feste Liste (ADR 0014), je Set einmal angegeben, nicht je Kandidat. */
export const OUTCOME_REASONS = ["proportions", "style", "detail", "prompt", "technical"] as const;
export type OutcomeReason = (typeof OUTCOME_REASONS)[number];
/** Höchstlänge der Notiz zu einer Entscheidung „Keiner passt“ in Zeichen. */
export const OUTCOME_NOTE_MAX_LENGTH = 2_000;
/** Höchstzahl der Verweise in `provenance.derivedFrom` eines Sets. */
export const DERIVED_FROM_MAX = 100;

/** Der MIME-Typ für alles, was keiner ist: leer, kaputt oder unbekannt (so schickt ihn `curl -T`, wenn man ihn nicht angibt). */
const GENERIC_MIME = "application/octet-stream";

const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

/**
 * MIME-Typ, wie Kiste ihn speichert und vergleicht: ohne Parameter, klein geschrieben, ohne Leerraum
 * (`Image/PNG; charset=binary` → `image/png`). Leer, `null` oder kein `type/subtype` ergibt `application/octet-stream`.
 * Ein Uploader darf Parameter und Schreibweise frei wählen; der Server normalisiert beim Speichern (`blobs.mime`),
 * Web und Jobs vergleichen mit demselben Helfer, damit alle denselben Typ meinen.
 */
export function normalizeMime(value: string | null | undefined): string {
  const type = (value ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return type.length <= 255 && MIME_TYPE.test(type) ? type : GENERIC_MIME;
}

/** Die zwei Formen von glTF: Binär (`.glb`, ein Container mit allem) und JSON (`.gltf`, eventuell mit externen Dateien). */
export type GltfFormat = "glb" | "gltf";

/**
 * Das glTF-Format einer Datei oder `undefined`, wenn sie keines ist. Die Endung entscheidet, sonst der MIME-Typ
 * (`model/gltf-binary`, `model/gltf+json`, auch mit Parametern): Ein Uploader nennt für eine `.glb` oft nur
 * `application/octet-stream`.
 */
export function gltfFormat(file: { path: string; mime: string }): GltfFormat | undefined {
  const extension = /\.(glb|gltf)$/i.exec(file.path)?.[1]?.toLowerCase();
  if (extension === "glb" || extension === "gltf") return extension;
  const mime = normalizeMime(file.mime);
  if (mime === "model/gltf-binary") return "glb";
  return mime === "model/gltf+json" ? "gltf" : undefined;
}

/** Ist die Datei ein glTF (`.glb` oder `.gltf`), das sich direkt zeigen und auslesen lässt? */
export const isGltf = (file: { path: string; mime: string }) => gltfFormat(file) !== undefined;

/** Modellformate ohne Szene, Einheit und feste Oben-Achse: Wavefront OBJ und STL (#286). */
export type MeshFormat = "obj" | "stl";

/**
 * Das Format einer OBJ- oder STL-Datei oder `undefined`. Die Endung entscheidet, sonst der MIME-Typ (`model/obj`,
 * `model/stl`, `application/sla`, …): Ein Uploader nennt oft nur `application/octet-stream`.
 */
export function meshFormat(file: { path: string; mime: string }): MeshFormat | undefined {
  const extension = /\.(obj|stl)$/i.exec(file.path)?.[1]?.toLowerCase();
  if (extension === "obj" || extension === "stl") return extension;
  const mime = normalizeMime(file.mime);
  if (mime === "model/obj") return "obj";
  return ["model/stl", "model/x.stl-binary", "model/x.stl-ascii", "application/sla"].includes(mime)
    ? "stl"
    : undefined;
}

/**
 * Zeigt der 3D-Viewer die Datei direkt (ohne `preview-glb`)? glTF, OBJ und STL; Kennzahlen liest der Server aus allen
 * dreien. Andere Formate (`.blend`, `.fbx`, …) brauchen die Vorschau.
 */
export const isViewableModel = (file: { path: string; mime: string }) =>
  isGltf(file) || meshFormat(file) !== undefined;

const MODEL_EXTENSIONS = /\.(glb|gltf|obj|fbx|stl|blend|usdz?)$/i;
const TEXT_EXTENSIONS = /\.(md|markdown|txt|json|ya?ml|tscn|tres|gd|csv|xml)$/i;

/**
 * MIME-Typ der Audioformate nach Endung (klein, ohne Punkt). Eine Tabelle für alle: Der Web-Upload setzt den Typ, wenn der
 * Browser keinen nennt (Windows liefert für `.flac` oft keinen), die CLI für jede Datei, und `deriveAssetType` erkennt
 * Audio daran, wenn der Uploader nur einen allgemeinen Typ geschickt hat. `.opus` ist Opus im Ogg-Container.
 */
export const AUDIO_MIME_BY_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  flac: "audio/flac",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
});

/** Der Audio-MIME-Typ zur Endung von `path` (Groß- und Kleinschreibung egal), sonst `undefined`. */
export function audioMimeOf(path: string): string | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(AUDIO_MIME_BY_EXTENSION, extension)
    ? AUDIO_MIME_BY_EXTENSION[extension]
    : undefined;
}

/**
 * Asset-Typ aus MIME-Typ und Dateiname der Hauptdatei; der MIME-Typ darf Parameter und Großbuchstaben haben. Ist er leer
 * oder allgemein (`application/octet-stream`), entscheidet bei Modellen, Text und Audio die Endung.
 */
export function deriveAssetType(mime: string, path: string): AssetType {
  const type = normalizeMime(mime);
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("model/") || MODEL_EXTENSIONS.test(path)) return "model";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type === GENERIC_MIME && audioMimeOf(path)) return "audio";
  if (type.startsWith("text/") || type === "application/json" || TEXT_EXTENSIONS.test(path)) {
    return "text";
  }
  return "other";
}

/** Handle für Login und @Erwähnungen: klein, Ziffern, Bindestriche zwischen Teilen. */
export const HANDLE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const HANDLE_MAX_LENGTH = 32;
/**
 * Länge neuer Passwörter (ADR 0017). Bestehende kürzere Passwörter bleiben gültig; das Login prüft keine Länge, damit
 * ältere Konten sich weiter anmelden.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1000;
/**
 * Handles, die kein neues Konto bekommt (ADR 0017): sie sähen nach System, Rolle oder Sammel-Erwähnung aus.
 * Vorhandene Konten mit einem davon bleiben unberührt.
 */
export const RESERVED_HANDLES: readonly string[] = Object.freeze([
  "admin",
  "root",
  "system",
  "kiste",
  "me",
  "all",
  "everyone",
  "here",
  "channel",
  "team",
  "anonymous",
]);

/**
 * Höchstlängen in Zeichen: Name (Projekt, Asset, Kandidaten-Set, Agent) und Beschreibung bzw. Notiz einer Version. Die API
 * prüft sie (`Name`, `Description`), die Web-UI begrenzt ihre Felder damit.
 */
export const NAME_MAX_LENGTH = 200;
export const DESCRIPTION_MAX_LENGTH = 10_000;

/**
 * Die Farben der Projekte (ADR 0029, Abschnitt 3): eine feste Palette von zehn Schlüsseln. Die Reihenfolge ist die der
 * Vergabe (`nextProjectColor`). Die Hex-Werte und die Schrift darauf gehören der Oberfläche; der Kern kennt nur die
 * Schlüssel.
 */
export const PROJECT_COLORS = [
  "amber",
  "teal",
  "violet",
  "cobalt",
  "rose",
  "sky",
  "orchid",
  "moss",
  "olive",
  "brick",
] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];

/**
 * Die Farbe eines neuen Projekts ohne Angabe (ADR 0029): die erste Farbe der Reihenfolge, die niemand benutzt; sind alle
 * vergeben, die am seltensten benutzte, bei Gleichstand die frühere der Reihenfolge. `used` sind die Farben aller
 * Projekte, auch der archivierten: Sonst wiederholte sich eine Farbe, sobald ein archiviertes Projekt zurückkommt.
 */
export function nextProjectColor(used: readonly ProjectColor[]): ProjectColor {
  const uses = (color: ProjectColor) => used.filter((c) => c === color).length;
  // Ersetzt wird nur durch eine echt kleinere Zahl, also gewinnt bei Gleichstand die frühere Farbe; eine unbenutzte hat 0.
  return PROJECT_COLORS.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}

/** Menschen melden sich mit Passwort an, Agenten (ab M4) mit Token. */
export const USER_KINDS = ["human", "agent"] as const;
export type UserKind = (typeof USER_KINDS)[number];

/**
 * Rechte eines API-Tokens (F-73, ADR 0008): `read` liest, `write` legt an, lädt hoch, ändert, setzt Status, Favorit und
 * Entscheidung und behält Kandidaten, `comment` kommentiert.
 */
export const TOKEN_SCOPES = ["read", "write", "comment"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/**
 * Womit eine vorsignierte URL ausgestellt wurde (ADR 0009), wie die Art des Akteurs: Admin-Token (ohne Benutzer und
 * Token), Session (Benutzer, kein Token) oder API-Token (Benutzer und Token). Beim Einlösen muss alles dazu passen.
 */
export const ISSUER_KINDS = ["admin", "session", "token"] as const;
export type IssuerKind = (typeof ISSUER_KINDS)[number];
/** Jedes API-Token beginnt so; danach folgen 32 Zufallsbytes als base64url. */
export const TOKEN_PREFIX = "kiste_";
/** So viele Zeichen nach `kiste_` zeigen Listen als Präfix, damit man ein Token wiedererkennt. */
export const TOKEN_PREFIX_LENGTH = 8;
export const TOKEN_NAME_MAX_LENGTH = 100;

/**
 * Einmalige Links für Konten (ADR 0017): Einladung (`invite`) und Passwort-Reset (`reset`). Ein Link-Token ist das
 * Präfix plus 32 Zufallsbytes als base64url, nie `kiste_`: Es soll nie wie ein API-Token aussehen.
 */
export const ACCOUNT_LINK_KINDS = ["invite", "reset"] as const;
export type AccountLinkKind = (typeof ACCOUNT_LINK_KINDS)[number];
export const INVITATION_PREFIX = "inv_";
/** Wählbare Laufzeiten einer Einladung in Tagen; nie unbegrenzt. */
export const INVITATION_DAYS = [1, 7, 30] as const;
export const INVITATION_DEFAULT_DAYS = 7;
/** Höchstlänge der Notiz einer Einladung (nur für die Admin-Liste) in Zeichen. */
export const INVITATION_NOTE_MAX_LENGTH = 200;
/** Höchstzahl der Mitgliedschaften, die eine Einladung trägt. */
export const INVITATION_MEMBERSHIPS_MAX = 100;
export const RESET_PREFIX = "rst_";
/** Laufzeit eines Reset-Links in Stunden: 1 bis 168 (eine Woche), Standard 24. */
export const RESET_HOURS_MIN = 1;
export const RESET_HOURS_MAX = 168;
export const RESET_DEFAULT_HOURS = 24;
/** Höchstlänge eines Link-Tokens in einer Anfrage; mehr ist nie ein gültiges Token. */
export const ACCOUNT_LINK_TOKEN_MAX_LENGTH = 200;

/**
 * Gast-Links (F-76, ADR 0019): ein öffentlicher, ablaufender Link auf eine eingefrorene Version, nur Ansicht. Das Token
 * hat kein Präfix (32 Zufallsbytes als base64url). Laufzeit in ganzen Tagen, Pflicht, 1 bis `SHARE_LINK_MAX_DAYS`.
 */
export const SHARE_LINK_DEFAULT_DAYS = 7;
export const SHARE_LINK_MAX_DAYS = 90;
/** Höchstlänge des Etiketts (privater Zettel des Erstellers, geht nie an Gäste) in Zeichen, nach dem Trimmen. */
export const SHARE_LINK_LABEL_MAX_LENGTH = 100;
/**
 * Abgeleiteter Zustand eines Gast-Links, nie gespeichert, geprüft in dieser Reihenfolge: `revoked`, `expired`,
 * `suspended` (zeitlich gültig, aber die Bindung an den Ersteller, das Asset oder das Projekt ist verletzt; der Gast
 * bekäme 404, der Link lebt wieder auf, sobald sie wieder stimmt), sonst `active`.
 */
export const SHARE_LINK_STATES = ["active", "expired", "revoked", "suspended"] as const;
export type ShareLinkState = (typeof SHARE_LINK_STATES)[number];

export const VERSION_STATUSES = ["draft", "review", "approved", "rejected"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];
/** Agenten setzen nur diese Status; Freigeben und Verwerfen bleibt Menschen vorbehalten (ADR 0008). */
export const AGENT_STATUSES: readonly VersionStatus[] = ["draft", "review"];
/** Höchstlänge der Begründung zu einem Statuswechsel in Zeichen. */
export const STATUS_REASON_MAX_LENGTH = 2_000;

/** Zustand eines Wurzelkommentars (F-51); Antworten haben keinen eigenen. */
export const COMMENT_STATES = ["open", "resolved"] as const;
export type CommentState = (typeof COMMENT_STATES)[number];
/** Höchstlänge eines Kommentars (Markdown) in Zeichen. */
export const COMMENT_MAX_LENGTH = 20_000;
/** Kommentare je Seite der Liste eines Assets: Standard und Höchstwert. */
export const COMMENTS_PAGE_SIZE = 100;
export const COMMENTS_MAX_PAGE_SIZE = 200;

/** Warum ein Thread im offenen Feedback steht (#51): an einer eigenen Version oder mit einer @Erwähnung. */
export const FEEDBACK_REASONS = ["own_version", "mentioned"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
/** Gruppen (Assets bzw. Sets) je Seite des offenen Feedbacks: Standard und Höchstwert. */
export const FEEDBACK_PAGE_SIZE = 20;
export const FEEDBACK_MAX_PAGE_SIZE = 100;
/** Ohne `since` meldet das offene Feedback Entscheidungen `picked` dieses Zeitraums (7 Tage, ADR 0020). */
export const FEEDBACK_PICKED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Die zwei Sichten des Eingangs (F-115, ADR 0012, ADR 0025): was auf den Benutzer wartet (`me`, kurze Pflichtliste) und
 * was bei Agenten liegt (`agents`).
 */
export const INBOX_SIDES = ["me", "agents"] as const;
export type InboxSide = (typeof INBOX_SIDES)[number];
/**
 * Warum ein Eintrag im Eingang steht. Sicht `me`, nur Fragen an den Menschen (ADR 0021): `candidates` (Set ohne
 * Entscheidung und ohne Favorit mit Kandidaten, nicht überholt; ADR 0020), `fix_reported` (ein Agent hat einen Thread des
 * Benutzers in der aktuellen Version erledigt), `mentioned` (@Erwähnung in einem offenen Thread). Sicht `agents`:
 * `open_thread` (offener Thread des Benutzers an einer Version oder einem Kandidaten eines Agenten), `rejected`
 * (Verwerfung durch den Benutzer an der aktuellen Version eines Agenten), `outcome` (Entscheidung „Keiner passt“ des
 * Benutzers über ein Set, noch ohne Folge-Set).
 */
export const INBOX_REASONS = [
  "candidates",
  "fix_reported",
  "mentioned",
  "open_thread",
  "rejected",
  "outcome",
] as const;
export type InboxReason = (typeof INBOX_REASONS)[number];
/** Einträge (Assets bzw. Sets) je Seite des Eingangs: Standard und Höchstwert. */
export const INBOX_PAGE_SIZE = 50;
export const INBOX_MAX_PAGE_SIZE = 200;

/**
 * Sortierungen der Suche; `relevance` braucht einen Suchbegriff. `approved` („Freigegebene zuerst“): freigegeben, in
 * Prüfung, Entwurf, verworfen, innerhalb der Gruppen nach Relevanz, ohne Suchbegriff nach Anlegedatum (neueste zuerst).
 */
export const SEARCH_SORTS = ["relevance", "created", "updated", "name", "approved"] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** Art der Treffer: Assets, Kandidaten-Sets oder beides in einer Liste (`any`). */
export const SEARCH_KINDS = [...ASSET_KINDS, "any"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** Wie mehrere Suchwörter wirken: `all` verlangt alle (UND, Standard), `any` genügt eines (ODER, mit Rangfolge). */
export const SEARCH_MATCHES = ["all", "any"] as const;
export type SearchMatch = (typeof SEARCH_MATCHES)[number];

/** Rendition für Karten und Listen (F-81); `thumbnails.ts` erzeugt sie. */
export const LIST_THUMBNAIL_KIND = "thumb-256";

/**
 * So viele Thumbnails der ersten Kandidaten trägt ein Set in Listen als Vorschau (`previewSha256s`). Sechs, weil bis
 * sechs Kandidaten eine Reihe füllen (90 % der echten Sets) und eine Vorschau mit vier dort zwei Kacheln verschweigt.
 */
export const SET_PREVIEW_SIZE = 6;

/**
 * Rendition mit der 3D-Vorschau einer Version als `.glb` (F-82), z. B. zu einer `.blend`-Hauptdatei. Der Uploader
 * liefert sie mit; der 3D-Viewer zeigt sie, wenn die Hauptdatei selbst kein glTF ist, und die Metadaten (Dreiecke,
 * Bounding Box) liest der Job dann aus ihr (`metadata.auto.model.source`).
 */
export const PREVIEW_GLB_KIND = "preview-glb";

/**
 * Hinweis oder Fehler als Code mit Parametern statt als Satz (ADR 0011): Server und Datenbank speichern keinen Text in
 * einer Sprache, die Web-UI übersetzt `notices.<code>` (de/en). Parameter sind Werte (Zahlen, Namen, die technische
 * Meldung einer Bibliothek als `detail`), keine Sätze.
 */
export type Notice<Code extends string = string> = {
  code: Code;
  params?: Record<string, string | number>;
};

/**
 * Hinweise beim automatischen Auslesen der Metadaten (`metadata.auto.warnings`). Ein neuer Code kommt hierher und mit
 * Texten nach `notices.<code>` in beide Sprachdateien der Web-UI; ein Test dort prüft, dass es sie gibt. Hinweise und
 * Job-Fehler teilen sich die Texte: Ein Code in beiden Listen bedeutet dasselbe.
 */
export const METADATA_WARNING_CODES = [
  /** Die Datei fehlt im Speicher (die Zeile in `blobs` gibt es). */
  "blob_missing",
  /** Größer als `maxMb`, nicht ausgelesen. */
  "file_too_large",
  /** Auslesen dauerte länger als `seconds`. */
  "metadata_timeout",
  /** Auslesen gescheitert (`detail`). */
  "metadata_unreadable",
  "image_unreadable",
  "generator_unreadable",
  "model_unreadable",
  /**
   * Dasselbe für die mitgelieferte Vorschau `preview-glb`, aus der die Kennzahlen kommen, wenn die Hauptdatei kein glTF
   * ist: größer als `maxMb`, fehlt im Speicher, dauerte länger als `seconds`, nicht lesbar (`detail`). Eigene Codes, damit
   * der Hinweis die Vorschau nennt und nicht die Hauptdatei meint.
   */
  "preview_too_large",
  "preview_blob_missing",
  "preview_timeout",
  "preview_unreadable",
] as const;
export type MetadataWarningCode = (typeof METADATA_WARNING_CODES)[number];

/** Fehler eines Hintergrund-Jobs (`RenditionList.error`); neue Codes wie bei `METADATA_WARNING_CODES`. */
export const JOB_ERROR_CODES = [
  /** Die Datei fehlt im Speicher. */
  "blob_missing",
  /** Bild größer als `maxMb`. */
  "image_too_large",
  /** Lief länger als sein Zeitlimit (`seconds`). */
  "job_timeout",
  /** Der Worker war mitten im Job weg (Neustart, Absturz, hängende Sperre), die Versuche sind aufgebraucht; ohne Parameter. */
  "job_interrupted",
  /** Unbekannter Job-Typ (`type`). */
  "unknown_job_type",
  /** Unerwarteter Fehler (`detail`, siehe `errorDetail`). */
  "job_failed",
] as const;
export type JobErrorCode = (typeof JOB_ERROR_CODES)[number];

/**
 * Fachlicher Fehler; die API bildet `code` auf einen HTTP-Status ab. `reason` ist ein genauerer, maschinenlesbarer
 * Grund (z. B. `agent_status_forbidden`), den die API dann statt `code` als Fehlercode meldet.
 */
export class DomainError extends Error {
  readonly code: "not_found" | "conflict" | "invalid" | "forbidden";
  readonly reason?: string;
  /** Zusätzliche Angaben für den Client (in der API `error.details`), z. B. die bestehende Verwerfung. */
  readonly details?: Record<string, unknown>;

  constructor(
    code: DomainError["code"],
    message: string,
    reason?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.reason = reason;
    this.details = details;
  }
}

/**
 * Technische Meldung eines Fehlers als Parameter `detail` eines `Notice` (ADR 0011): bei einem fremden Fehler seine
 * Meldung (meist Englisch, von einer Bibliothek), bei einem `DomainError` nur sein Code. Dessen Meldung ist ein deutscher
 * Satz von Kiste und stünde sonst in jeder Sprache der Oberfläche.
 */
export function errorDetail(err: unknown): string {
  if (err instanceof DomainError) return err.reason ?? err.code;
  return err instanceof Error ? err.message : String(err);
}

let lastMs = 0;
let counter = 0;

/**
 * UUIDv7: zeitlich sortierbar und in Postgres als `uuid` nutzbar. Ein 12-Bit-Zähler (RFC 9562, Methode 1)
 * hält IDs innerhalb einer Millisekunde und bei rückwärts laufender Uhr streng aufsteigend.
 */
export function newId(): string {
  let ms = Date.now();
  if (ms > lastMs) {
    lastMs = ms;
    counter = 0;
  } else if (++counter > 0xfff) {
    lastMs++;
    counter = 0;
  }
  ms = lastMs;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const view = new DataView(bytes.buffer);
  view.setUint32(0, Math.floor(ms / 2 ** 16));
  view.setUint16(4, ms % 2 ** 16);
  view.setUint16(6, 0x7000 | counter);
  view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", ß: "ss" };

/** „Bergeschlepper Rumpf“ → `bergeschlepper-rumpf`. Leerer Rest ergibt `item`. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => UMLAUTS[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

/**
 * Laufangabe am Ende eines Namens (#117): `, Lauf 1`, ` Lauf 1`, ` Run 1`, auch nach Strich oder Doppelpunkt und in
 * Klammern. „Lauf“ und „Run“ müssen ein eigenes Wort sein und eine Nummer haben (`Anchor Run`, `Laufwerk 3` bleiben).
 */
const RUN_SUFFIX = /(?:\s*[,;:–—-]\s*|\s+)?[([]?(?<![\p{L}\p{N}])(?:lauf|run)\s+\d+\s*[)\]]?\s*$/iu;

/**
 * Der Name eines Assets, das aus einem Set entsteht (Ziel eines Favoriten oder einer Wahl, ADR 0020): der des
 * Sets ohne angehängte Laufangabe („Anker, Lauf 1“ wird „Anker“). Ob etwas eine Laufangabe ist, lässt sich nur
 * heuristisch sagen; bliebe nichts übrig, gilt der Name, wie er ist.
 */
export function suggestName(setName: string): string {
  const name = setName.trim();
  return name.replace(RUN_SUFFIX, "").trim() || name;
}

/** Tag normalisieren: klein, Teile per `/` (z. B. `stil/lowpoly`), Leerzeichen → `-`. */
export function normalizeTag(tag: string): string {
  const name = tag
    .normalize("NFKC")
    .toLowerCase()
    .split("/")
    .map((part) => part.trim().replace(/\s+/g, "-"))
    .filter(Boolean)
    .join("/");
  if (
    name.length === 0 ||
    name.length > 100 ||
    !/^[\p{L}\p{N}_-]+(\/[\p{L}\p{N}_-]+)*$/u.test(name)
  ) {
    throw new DomainError("invalid", `Ungültiger Tag „${tag}“`);
  }
  return name;
}

/** „Im Spiel“ (ADR 0023): `in_game` eine Version ist gemeldet; `left_game` war es, ist es nicht mehr; `never` nie. */
export const USAGE_STATES = ["in_game", "left_game", "never"] as const;
export type UsageState = (typeof USAGE_STATES)[number];

/**
 * Verbraucher einer Liste „im Spiel“ (ADR 0026): der Name aus `kiste.json`. Ohne Namen (Dateien und Zeilen von vor
 * ADR 0026) gilt `default`.
 */
export const USAGE_DEFAULT_CONSUMER = "default";
/** Name eines Verbrauchers: klein, `[a-z0-9-]`, 1 bis 64 Zeichen. */
export const USAGE_CONSUMER_PATTERN = /^[a-z0-9-]{1,64}$/;
export const validConsumer = (name: string) => USAGE_CONSUMER_PATTERN.test(name);

/**
 * Zustand eines Assets in der Besetzung eines Projekts für einen Betrachter (ADR 0025, Abschnitt 1), genau einer, in
 * dieser Rangfolge: `waiting` („Wartet auf dich“, ein Grund der Sicht `me`), `new` (nicht beurteilt und seit dem letzten
 * Durchgang geändert), sonst der Zustand „im Spiel“ (`USAGE_STATES`); ein Asset, das nicht im Spiel, aber „gebraucht für“
 * etwas ist (ADR 0028), ist `needed`.
 */
export const CAST_STATES = ["waiting", "new", "in_game", "needed", "left_game", "never"] as const;
/** Höchstlänge des Zwecks von „Gebraucht für“ (ADR 0028). */
export const NEEDED_PURPOSE_MAX_LENGTH = 40;
export type CastState = (typeof CAST_STATES)[number];
/** Einträge je Seite der Besetzung: Standard und Höchstwert (wie der Eingang). */
export const CAST_PAGE_SIZE = 50;
export const CAST_MAX_PAGE_SIZE = 200;
