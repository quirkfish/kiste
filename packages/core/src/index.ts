// Domain logic and types shared by server, web and CLI.
// This entry point stays browser-safe; database access lives under `@kiste/core/db`.

export * from "./audit.ts";
export * from "./engine-hints.ts";
export * from "./roles.ts";

export const PRODUCT_NAME = "Kiste";

export const ASSET_TYPES = ["image", "model", "video", "audio", "text", "other"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/**
 * Kind of an asset (ADR 0006): a normal asset or a candidate set whose versions are the candidates. Lists, counters and
 * search show only `asset` without an explicit filter.
 */
export const ASSET_KINDS = ["asset", "candidate_set"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/** Maximum number of candidates one request creates. */
export const CANDIDATES_PER_REQUEST = 100;

/**
 * A human's decision on a set (ADR 0020), stored in `assets.set_outcome`: `picked` ("Looks good", "Take": a candidate
 * counts) or `none` ("None fits"). A set with a decision is decided; the old outcome `refine` (ADR 0014) became `none`
 * with migration 0028.
 */
export const SET_DECISIONS = ["picked", "none"] as const;
export type SetDecisionKind = (typeof SET_DECISIONS)[number];
/** The reasons of a "None fits" decision: a fixed list (ADR 0014), given once per set, not per candidate. */
export const OUTCOME_REASONS = ["proportions", "style", "detail", "prompt", "technical"] as const;
export type OutcomeReason = (typeof OUTCOME_REASONS)[number];
/** Maximum length of the note on a "None fits" decision, in characters. */
export const OUTCOME_NOTE_MAX_LENGTH = 2_000;
/** Maximum number of references in a set's `provenance.derivedFrom`. */
export const DERIVED_FROM_MAX = 100;

/** The MIME type for anything that is none: empty, broken or unknown (that is what `curl -T` sends if you give none). */
const GENERIC_MIME = "application/octet-stream";

const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;

/**
 * MIME type as Kiste stores and compares it: without parameters, lowercase, without whitespace
 * (`Image/PNG; charset=binary` → `image/png`). Empty, `null` or no `type/subtype` gives `application/octet-stream`.
 * An uploader may choose parameters and case freely; the server normalizes on save (`blobs.mime`), and web and jobs
 * compare with the same helper so everyone means the same type.
 */
export function normalizeMime(value: string | null | undefined): string {
  const type = (value ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return type.length <= 255 && MIME_TYPE.test(type) ? type : GENERIC_MIME;
}

/** The two forms of glTF: binary (`.glb`, a container with everything) and JSON (`.gltf`, possibly with external files). */
export type GltfFormat = "glb" | "gltf";

/**
 * The glTF format of a file, or `undefined` if it is none. The extension decides, otherwise the MIME type
 * (`model/gltf-binary`, `model/gltf+json`, also with parameters): an uploader often names only
 * `application/octet-stream` for a `.glb`.
 */
export function gltfFormat(file: { path: string; mime: string }): GltfFormat | undefined {
  const extension = /\.(glb|gltf)$/i.exec(file.path)?.[1]?.toLowerCase();
  if (extension === "glb" || extension === "gltf") return extension;
  const mime = normalizeMime(file.mime);
  if (mime === "model/gltf-binary") return "glb";
  return mime === "model/gltf+json" ? "gltf" : undefined;
}

/** Is the file a glTF (`.glb` or `.gltf`) that can be shown and read directly? */
export const isGltf = (file: { path: string; mime: string }) => gltfFormat(file) !== undefined;

/** Model formats without scene, unit and fixed up axis: Wavefront OBJ and STL. */
export type MeshFormat = "obj" | "stl";

/**
 * The format of an OBJ or STL file, or `undefined`. The extension decides, otherwise the MIME type (`model/obj`,
 * `model/stl`, `application/sla`, …): an uploader often names only `application/octet-stream`.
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
 * Does the 3D viewer show the file directly (without `preview-glb`)? glTF, OBJ and STL; the server reads metrics from
 * all three. Other formats (`.blend`, `.fbx`, …) need the preview.
 */
export const isViewableModel = (file: { path: string; mime: string }) =>
  isGltf(file) || meshFormat(file) !== undefined;

const MODEL_EXTENSIONS = /\.(glb|gltf|obj|fbx|stl|blend|usdz?)$/i;
const TEXT_EXTENSIONS = /\.(md|markdown|txt|json|ya?ml|tscn|tres|gd|csv|xml)$/i;

/**
 * MIME type of audio formats by extension (lowercase, without dot). One table for all: the web upload sets the type if
 * the browser names none (Windows often gives none for `.flac`), the CLI for every file, and `deriveAssetType`
 * recognizes audio by it if the uploader sent only a generic type. `.opus` is Opus in an Ogg container.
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

/** The audio MIME type for the extension of `path` (case-insensitive), otherwise `undefined`. */
export function audioMimeOf(path: string): string | undefined {
  const extension = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return extension && Object.hasOwn(AUDIO_MIME_BY_EXTENSION, extension)
    ? AUDIO_MIME_BY_EXTENSION[extension]
    : undefined;
}

/**
 * Asset type from the MIME type and file name of the main file; the MIME type may have parameters and uppercase. If it
 * is empty or generic (`application/octet-stream`), the extension decides for models, text and audio.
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

/** Handle for login and @mentions: lowercase, digits, hyphens between parts. */
export const HANDLE_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const HANDLE_MAX_LENGTH = 32;
/**
 * Length of new passwords (ADR 0017). Existing shorter passwords stay valid; login checks no length so older accounts
 * can still sign in.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1000;
/**
 * Handles no new account gets (ADR 0017): they would look like the system, a role or a group mention. Existing accounts
 * with one of them are not affected.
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
 * Maximum lengths in characters: name (project, asset, candidate set, agent) and description or note of a version. The
 * API checks them (`Name`, `Description`), the web UI limits its fields with them.
 */
export const NAME_MAX_LENGTH = 200;
export const DESCRIPTION_MAX_LENGTH = 10_000;

/**
 * Project colors (ADR 0029, section 3): a fixed palette of ten keys. The order is the order of assignment
 * (`nextProjectColor`). The hex values and the text on them belong to the UI; the core only knows the keys.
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
 * The color of a new project without one given (ADR 0029): the first color in order that nobody uses; if all are taken,
 * the least used one, on a tie the earlier one in order. `used` are the colors of all projects, archived ones included:
 * otherwise a color would repeat as soon as an archived project comes back.
 */
export function nextProjectColor(used: readonly ProjectColor[]): ProjectColor {
  const uses = (color: ProjectColor) => used.filter((c) => c === color).length;
  // Only a strictly smaller count replaces, so the earlier color wins a tie; an unused one has 0.
  return PROJECT_COLORS.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}

/** Humans sign in with a password, agents with a token. */
export const USER_KINDS = ["human", "agent"] as const;
export type UserKind = (typeof USER_KINDS)[number];

/**
 * Rights of an API token (F-73, ADR 0008): `read` reads, `write` creates, uploads, changes, sets status, favorite and
 * decision and keeps candidates, `comment` comments. `verdict` (ADR 0008, amendment of 2026-12-21) additionally lets a human's token approve and
 * reject versions and decide candidate sets; it is never part of a token by default, and agent tokens never get it.
 */
export const TOKEN_SCOPES = ["read", "write", "comment", "verdict"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
/** The scopes an agent token can have (ADR 0008): agents never judge, so never `verdict`. */
export const AGENT_TOKEN_SCOPES = [
  "read",
  "write",
  "comment",
] as const satisfies readonly TokenScope[];

/**
 * What a presigned URL was issued with (ADR 0009), like the kind of actor: admin token (without user and token), session
 * (user, no token) or API token (user and token). On redemption everything has to match.
 */
export const ISSUER_KINDS = ["admin", "session", "token"] as const;
export type IssuerKind = (typeof ISSUER_KINDS)[number];
/** Every API token starts like this, followed by 32 random bytes as base64url. */
export const TOKEN_PREFIX = "kiste_";
/** Lists show this many characters after `kiste_` as a prefix so a token can be recognized. */
export const TOKEN_PREFIX_LENGTH = 8;
export const TOKEN_NAME_MAX_LENGTH = 100;

/**
 * One-time links for accounts (ADR 0017): invitation (`invite`) and password reset (`reset`). A link token is the prefix
 * plus 32 random bytes as base64url, never `kiste_`: it should never look like an API token.
 */
export const ACCOUNT_LINK_KINDS = ["invite", "reset"] as const;
export type AccountLinkKind = (typeof ACCOUNT_LINK_KINDS)[number];
export const INVITATION_PREFIX = "inv_";
/** Selectable lifetimes of an invitation in days; never unlimited. */
export const INVITATION_DAYS = [1, 7, 30] as const;
export const INVITATION_DEFAULT_DAYS = 7;
/** Maximum length of an invitation's note (only for the admin list), in characters. */
export const INVITATION_NOTE_MAX_LENGTH = 200;
/** Maximum number of memberships an invitation carries. */
export const INVITATION_MEMBERSHIPS_MAX = 100;
export const RESET_PREFIX = "rst_";
/** Lifetime of a reset link in hours: 1 to 168 (one week), default 24. */
export const RESET_HOURS_MIN = 1;
export const RESET_HOURS_MAX = 168;
export const RESET_DEFAULT_HOURS = 24;
/** Maximum length of a link token in a request; anything longer is never a valid token. */
export const ACCOUNT_LINK_TOKEN_MAX_LENGTH = 200;

/**
 * Guest links (F-76, ADR 0019): a public, expiring link to a frozen version, view only. The token has no prefix (32
 * random bytes as base64url). Lifetime in whole days, required, 1 to `SHARE_LINK_MAX_DAYS`.
 */
export const SHARE_LINK_DEFAULT_DAYS = 7;
export const SHARE_LINK_MAX_DAYS = 90;
/** Maximum length of the label (the creator's private note, never sent to guests) in characters, after trimming. */
export const SHARE_LINK_LABEL_MAX_LENGTH = 100;
/**
 * Derived state of a guest link, never stored, checked in this order: `revoked`, `expired`, `suspended` (valid in time,
 * but the binding to the creator, the asset or the project is broken; the guest would get 404, and the link comes back
 * to life as soon as it holds again), otherwise `active`.
 */
export const SHARE_LINK_STATES = ["active", "expired", "revoked", "suspended"] as const;
export type ShareLinkState = (typeof SHARE_LINK_STATES)[number];

export const VERSION_STATUSES = ["draft", "review", "approved", "rejected"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];
/** Agents set only these statuses; approving and rejecting is reserved for humans (ADR 0008). */
export const AGENT_STATUSES: readonly VersionStatus[] = ["draft", "review"];
/** Maximum length of the reason for a status change, in characters. */
export const STATUS_REASON_MAX_LENGTH = 2_000;

/** State of a root comment (F-51); replies have none of their own. */
export const COMMENT_STATES = ["open", "resolved"] as const;
export type CommentState = (typeof COMMENT_STATES)[number];

/**
 * Threads the server writes itself (S-15): `pick` is the "Picked: …" thread of a decision on a candidate set (ADR 0021).
 * A user can write the same words, but never this marker: agents act on a pick thread only if it carries it.
 */
export const COMMENT_SYSTEM_KINDS = ["pick"] as const;
export type CommentSystemKind = (typeof COMMENT_SYSTEM_KINDS)[number];
/** Maximum length of a comment (Markdown) in characters. */
export const COMMENT_MAX_LENGTH = 20_000;
/** Comments per page of an asset's list: default and maximum. */
export const COMMENTS_PAGE_SIZE = 100;
export const COMMENTS_MAX_PAGE_SIZE = 200;

/** Why a thread is in the open feedback: on one's own version or with an @mention. */
export const FEEDBACK_REASONS = ["own_version", "mentioned"] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];
/** Groups (assets or sets) per page of the open feedback: default and maximum. */
export const FEEDBACK_PAGE_SIZE = 20;
export const FEEDBACK_MAX_PAGE_SIZE = 100;
/** Without `since` the open feedback reports `picked` decisions of this period (7 days, ADR 0020). */
export const FEEDBACK_PICKED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The two views of the inbox (F-115, ADR 0012, ADR 0025): what waits for the user (`me`, a short must-do list) and what
 * is with agents (`agents`).
 */
export const INBOX_SIDES = ["me", "agents"] as const;
export type InboxSide = (typeof INBOX_SIDES)[number];
/**
 * Why an entry is in the inbox. View `me`, only questions for the human (ADR 0021): `candidates` (set without a
 * decision and without a favorite, with candidates, not superseded; ADR 0020), `fix_reported` (an agent resolved one of
 * the user's threads in the current version), `mentioned` (@mention in an open thread). View `agents`: `open_thread`
 * (the user's open thread on a version or a candidate of an agent), `rejected` (the user's rejection of an agent's
 * current version), `outcome` (the user's "None fits" decision on a set, still without a follow-up set).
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
/** Entries (assets or sets) per page of the inbox: default and maximum. */
export const INBOX_PAGE_SIZE = 50;
export const INBOX_MAX_PAGE_SIZE = 200;

/**
 * Search sort orders; `relevance` needs a search term. `approved` ("Approved first"): approved, in review, draft,
 * rejected, within the groups by relevance, without a search term by creation date (newest first). `version` ("Newest
 * version first"): by the upload time of the current version, for a candidate set of its newest candidate; without a
 * version the creation date counts.
 */
export const SEARCH_SORTS = [
  "relevance",
  "created",
  "version",
  "updated",
  "name",
  "approved",
] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];

/** Kind of hits: assets, candidate sets or both in one list (`any`). */
export const SEARCH_KINDS = [...ASSET_KINDS, "any"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

/** How several search words work: `all` requires all (AND, default), `any` needs one (OR, ranked). */
export const SEARCH_MATCHES = ["all", "any"] as const;
export type SearchMatch = (typeof SEARCH_MATCHES)[number];

/** Rendition for cards and lists (F-81); `thumbnails.ts` creates it. */
export const LIST_THUMBNAIL_KIND = "thumb-256";

/**
 * A set carries this many thumbnails of its first candidates as a preview in lists (`previewSha256s`). Six, because up
 * to six candidates fill a row (90 % of real sets) and a preview of four would hide two tiles there.
 */
export const SET_PREVIEW_SIZE = 6;

/**
 * Rendition with the 3D preview of a version as `.glb` (F-82), e.g. for a `.blend` main file. The uploader supplies it;
 * the 3D viewer shows it if the main file itself is not glTF, and the job then reads the metadata (triangles, bounding
 * box) from it (`metadata.auto.model.source`).
 */
export const PREVIEW_GLB_KIND = "preview-glb";

/**
 * Warning or error as a code with parameters instead of a sentence (ADR 0011): server and database store no text in a
 * language; the web UI translates `notices.<code>` (de/en). Parameters are values (numbers, names, a library's technical
 * message as `detail`), not sentences.
 */
export type Notice<Code extends string = string> = {
  code: Code;
  params?: Record<string, string | number>;
};

/**
 * Warnings from automatic metadata extraction (`metadata.auto.warnings`). A new code goes here and, with texts under
 * `notices.<code>`, into both language files of the web UI; a test there checks that they exist. Warnings and job
 * errors share the texts: a code in both lists means the same.
 */
export const METADATA_WARNING_CODES = [
  /** The file is missing from storage (its row in `blobs` exists). */
  "blob_missing",
  /** Larger than `maxMb`, not read. */
  "file_too_large",
  /** Extraction took longer than `seconds`. */
  "metadata_timeout",
  /** Extraction failed (`detail`). */
  "metadata_unreadable",
  "image_unreadable",
  "generator_unreadable",
  /**
   * PNG text chunks too large to keep: chunks above 1 MiB (decompressed) skipped (`skippedChunks`), `auto.raw` cut to
   * `maxKb`.
   */
  "metadata_truncated",
  "model_unreadable",
  /**
   * The same for the supplied preview `preview-glb`, which the metrics come from if the main file is not glTF: larger
   * than `maxMb`, missing from storage, took longer than `seconds`, unreadable (`detail`). Separate codes so the warning
   * names the preview and does not refer to the main file.
   */
  "preview_too_large",
  "preview_blob_missing",
  "preview_timeout",
  "preview_unreadable",
] as const;
export type MetadataWarningCode = (typeof METADATA_WARNING_CODES)[number];

/**
 * Hints in the response to an upload (`warnings` of the created version, asset or upload URL): nothing failed, but the
 * uploader should act. Kiste renders no 3D models (ADR 0034), so a model without a supplied `thumb-256` stays a cube
 * icon in every list until someone opens it in the web UI's viewer: `model_without_thumbnail`.
 */
export const UPLOAD_WARNING_CODES = ["model_without_thumbnail"] as const;
export type UploadWarningCode = (typeof UPLOAD_WARNING_CODES)[number];

/** The hints for a version with this main file and these rendition kinds (`UPLOAD_WARNING_CODES`); empty if none. */
export function uploadWarnings(
  main: { mime: string; path: string },
  renditionKinds: Iterable<string>,
): Notice<UploadWarningCode>[] {
  const kinds = new Set(renditionKinds);
  return deriveAssetType(main.mime, main.path) === "model" && !kinds.has("thumb-256")
    ? [{ code: "model_without_thumbnail" }]
    : [];
}

/** Error of a background job (`RenditionList.error`); new codes as with `METADATA_WARNING_CODES`. */
export const JOB_ERROR_CODES = [
  /** The file is missing from storage. */
  "blob_missing",
  /** Image larger than `maxMb`. */
  "image_too_large",
  /** Image with more than `maxMegapixels` pixels (width × height): decoding it would not fit in memory. */
  "image_too_many_pixels",
  /** Ran longer than its time limit (`seconds`). */
  "job_timeout",
  /** The worker was gone in the middle of the job (restart, crash, stuck lease), the attempts are used up; no parameters. */
  "job_interrupted",
  /** Unknown job type (`type`). */
  "unknown_job_type",
  /** Unexpected error (`detail`, see `errorDetail`). */
  "job_failed",
] as const;
export type JobErrorCode = (typeof JOB_ERROR_CODES)[number];

/**
 * Domain error; the API maps `code` to an HTTP status. `reason` is a more precise, machine-readable reason (e.g.
 * `agent_status_forbidden`) that the API then reports as the error code instead of `code`.
 */
export class DomainError extends Error {
  readonly code: "not_found" | "conflict" | "invalid" | "forbidden";
  readonly reason?: string;
  /** Additional data for the client (`error.details` in the API), e.g. the existing rejection. */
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
 * Technical message of an error as the `detail` parameter of a `Notice` (ADR 0011): for a foreign error its message
 * (from a library), for a `DomainError` only its code. Its message is a sentence written by Kiste in one language and
 * would otherwise appear in every UI language.
 */
export function errorDetail(err: unknown): string {
  if (err instanceof DomainError) return err.reason ?? err.code;
  return err instanceof Error ? err.message : String(err);
}

let lastMs = 0;
let counter = 0;

/**
 * UUIDv7: sortable by time and usable as `uuid` in Postgres. A 12-bit counter (RFC 9562, method 1) keeps IDs strictly
 * ascending within one millisecond and when the clock runs backwards.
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

/** "Bergeschlepper Rumpf" → `bergeschlepper-rumpf` (umlauts become ae, oe, ue, ss). An empty rest gives `item`. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[äöüß]/g, (c) => UMLAUTS[c] ?? c)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  return slug || NOTHING_LEFT;
}

/** What `slugify` returns when nothing of the name is left (e.g. a name in Chinese characters). */
const NOTHING_LEFT = "item";

/**
 * Suggested username (handle) for a name ("Comfy Bot" → `comfy-bot`). Empty when there is nothing sensible to suggest:
 * no name, no Latin letter or digit in it, or a reserved one the server would refuse ("Admin"). Otherwise it satisfies
 * `HANDLE_PATTERN` and the maximum length.
 */
export function suggestHandle(name: string): string {
  const handle = slugify(name).slice(0, HANDLE_MAX_LENGTH).replace(/-+$/, "");
  const empty = handle === NOTHING_LEFT && !name.toLowerCase().includes(NOTHING_LEFT);
  return empty || RESERVED_HANDLES.includes(handle) ? "" : handle;
}

/**
 * Run suffix at the end of a name: `, Lauf 1`, ` Lauf 1`, ` Run 1`, also after a dash or colon and in brackets. "Lauf"
 * (German for run) and "Run" must be a word of their own and have a number (`Anchor Run`, `Laufwerk 3` stay).
 */
const RUN_SUFFIX = /(?:\s*[,;:–—-]\s*|\s+)?[([]?(?<![\p{L}\p{N}])(?:lauf|run)\s+\d+\s*[)\]]?\s*$/iu;

/**
 * The name of an asset created from a set (target of a favorite or a pick, ADR 0020): the set's name without an appended
 * run suffix ("Anchor, Run 1" becomes "Anchor"). Whether something is a run suffix can only be said heuristically; if
 * nothing would remain, the name is used as it is.
 */
export function suggestName(setName: string): string {
  const name = setName.trim();
  return name.replace(RUN_SUFFIX, "").trim() || name;
}

/** Normalizes a tag: lowercase, parts separated by `/` (e.g. `style/lowpoly`), spaces → `-`. */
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
    throw new DomainError("invalid", `Invalid tag "${tag}"`);
  }
  return name;
}

/** "In game" (ADR 0023): `in_game` a version is reported; `left_game` it was, but is no longer; `never` never. */
export const USAGE_STATES = ["in_game", "left_game", "never"] as const;
export type UsageState = (typeof USAGE_STATES)[number];

/**
 * Consumer of an "in game" list (ADR 0026): the name from `kiste.json`. Without a name (files and rows from before
 * ADR 0026) `default` applies.
 */
export const USAGE_DEFAULT_CONSUMER = "default";
/** Name of a consumer: lowercase, `[a-z0-9-]`, 1 to 64 characters. */
export const USAGE_CONSUMER_PATTERN = /^[a-z0-9-]{1,64}$/;
export const validConsumer = (name: string) => USAGE_CONSUMER_PATTERN.test(name);

/**
 * State of an asset in a project's cast for a viewer (ADR 0025, section 1), exactly one, in this order of precedence:
 * `waiting` ("Waiting for you", a reason of view `me`), `new` (not judged and changed since the last pass), otherwise
 * the "in game" state (`USAGE_STATES`); an asset that is not in game but "needed for" something (ADR 0028) is `needed`.
 */
export const CAST_STATES = ["waiting", "new", "in_game", "needed", "left_game", "never"] as const;
/** Maximum length of the purpose of "Needed for" (ADR 0028). */
export const NEEDED_PURPOSE_MAX_LENGTH = 40;
export type CastState = (typeof CAST_STATES)[number];
/** Entries per page of the cast: default and maximum (like the inbox). */
export const CAST_PAGE_SIZE = 50;
export const CAST_MAX_PAGE_SIZE = 200;
