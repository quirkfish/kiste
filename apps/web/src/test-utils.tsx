// Shared helpers for the UI tests: a fake server for fetch and rendering the app at a given address.
import "./i18n";
import { createHash, type Hash } from "node:crypto";
import type {
  Agent,
  ApiToken,
  AssetRun,
  AuditEvent,
  Comment,
  Invitation,
  Me,
  Member,
  Project,
  ProjectRole,
  RenditionList,
  SearchHit,
  ShareLink,
  StatusChange,
  UserRef,
  Version,
} from "@quirkfish/kiste-api";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { heldActions } from "@/components/sets/held";
import type { Origin } from "@/lib/origin";
import { createAppRouter } from "./router";
import {
  account,
  accountAdminApi,
  accountsApi,
  type FakeAccount,
  type FakeLink,
  invitationAdminApi,
} from "./test-accounts";
import { auditApi } from "./test-audit";
import { candidatesApi, type FakeChoices } from "./test-candidates";
import { castApi, type FakeCast } from "./test-cast";
import { commentsApi } from "./test-comments";
import { type FakeShared, guestApi } from "./test-guest";
import { guestLinksApi } from "./test-guest-links";
import { type InboxState, inboxApi } from "./test-inbox";
import { membersApi } from "./test-members";
import { type ElsewhereChange, statusApi } from "./test-status";
import { type TokenData, tokensApi } from "./test-tokens";
import { type Consumer, type UsageRow, usageApi } from "./test-usage";

export type { FakeAccount, FakeLink } from "./test-accounts";
export { account, invitation } from "./test-accounts";
export { auditEvent } from "./test-audit";
export { candidate, type FakeChoices, THUMB } from "./test-candidates";
export { castEntry, type FakeCast } from "./test-cast";
export { CONFLICT_MESSAGE, comment } from "./test-comments";
export type { FakeShared } from "./test-guest";
export { sharedAsset } from "./test-guest";
export { guestTokenOf, LINK_CREATOR, shareLink } from "./test-guest-links";
export { inboxEntry } from "./test-inbox";
export { human, member } from "./test-members";
export { statusChange } from "./test-status";
export { agent, apiToken, secretOf } from "./test-tokens";
export { consumer, usageRow } from "./test-usage";

export const ME = { id: "u1", handle: "robin", name: "Robin", kind: "human", isAdmin: true };
export const PASSWORD = "correct-password";

export type FakeState = {
  loggedIn: boolean;
  setupRequired?: boolean;
  /**
   * Projects; `role` is the person's role in each (default `editor`; global admins get `project_admin`, as on the
   * server). The fake reads the role anew on every request: if a test changes it here, that is a role change by an
   * admin, which the server knows from the next request on.
   */
  projects?: Project[];
  /** Assets for `GET /search`, newest first; the fake filters and pages like the server, only simpler. */
  assets?: SearchHit[];
  /**
   * Versions per asset ID, oldest first (`GET /assets/{id}/versions`). For a candidate set (an asset with
   * `kind: "candidate_set"` in `assets`) these are its candidates (`candidate()`); the set routes read them here.
   */
  versions?: Record<string, Version[]>;
  /** Renditions per `<asset ID>/<version number>`; without an entry the fake answers `none` with no rendition. */
  renditions?: Record<string, RenditionList>;
  /**
   * Runs per asset ID (`GET /assets/{id}/runs`, ADR 0021), in the server's order; none without an entry. The fake
   * reads them on every request, without a copy: if a test changes them, that is the state from the next request on.
   */
  runs?: Record<string, AssetRun[]>;
  /** Comments of all assets, oldest first (`GET /assets/{id}/comments` and changes to them, like the server). */
  comments?: Comment[];
  /** Status changes of all assets, oldest first (`GET /assets/{id}/status-history`; the fake appends on changes). */
  statusChanges?: StatusChange[];
  /**
   * Status changes someone else makes to a version right before the next status change (key
   * `<asset ID>/<version number>`), once each: the test's view is then stale, like a second open browser.
   */
  decidedElsewhere?: Record<string, ElsewhereChange>;
  /**
   * `GET /inbox` and `GET /inbox/counts` (the lists of the start page): the entries per list, latest change first. The
   * fake reads them on every request, so a test can change them as if an agent had delivered something (see
   * `inboxApi`).
   */
  inbox?: InboxState;
  /**
   * The cast per project slug (`GET /projects/{project}/cast`, ADR 0025): the entries in the server's order and the
   * last sync. Without an entry it is empty and never synced. The fake reads it on every request.
   */
  cast?: Record<string, FakeCast>;
  /** Users for `GET /users` (@-completion, the sidebar's agents with `lastActiveAt`). */
  users?: (UserRef & { lastActiveAt?: string | null })[];
  /**
   * Members per project slug (`/projects/{project}/members…`, project admin and up). Only users from `users` can be
   * added. The fake reads them on every request and replaces them on changes (so a test can change them as if another
   * admin had done something). If a request changes the person's own row, the role in `projects` follows (removal
   * takes the project out).
   */
  members?: Record<string, Member[]>;
  /**
   * "In game" rows per asset ID (`GET /assets/{id}/usage`, ADR 0026), open ones first. The fake reads and changes them
   * directly: unregistering a consumer closes its open rows.
   */
  usage?: Record<string, UsageRow[]>;
  /** Consumers per project slug (`/projects/{project}/consumers…`, ADR 0026), by name; the fake reads and changes them directly. */
  consumers?: Record<string, Consumer[]>;
  /** Audit log entries for `GET /audit` (admins only, like the server), newest first; the fake reads them per request. */
  audit?: AuditEvent[];
  /** Agents for `GET /agents` (admins only, like the server). */
  agents?: Agent[];
  /**
   * Account links (invitation, password reset) per plaintext token for `POST /account-links/lookup|redeem` (public).
   * The fake reads and changes them directly (redeeming sets `state: "used"`), so each test creates its own. Redeeming
   * signs the fake in as the new or reset account (`loggedIn`, `me`).
   */
  links?: Record<string, FakeLink>;
  /**
   * Human accounts for `/accounts…` (admins only, like the server); if not given, only the signed-in person. The fake
   * reads and changes them directly (so a test can check what was changed, or change something as if another admin had
   * done it). If a request changes the person's own account (`PATCH /auth/me`, own admin right), `me` follows.
   */
  accounts?: FakeAccount[];
  /**
   * Invitations for `/invitations…` (admins only), newest first. The fake reads and changes them directly: issuing
   * prepends one, revoking and redeeming change the status.
   */
  invitations?: Invitation[];
  /**
   * Guest links per asset ID (`/share-links…`, `GET /assets/{id}/share-links`, editor and up), newest first. The fake
   * reads and changes them directly: creating prepends one, revoking sets `state: "revoked"`.
   */
  guestLinks?: Record<string, ShareLink[]>;
  /** The fake's `KISTE_PUBLIC_URL`, the start of issued account and guest links; default `https://kiste.example`. */
  publicUrl?: string;
  /**
   * Guest links per plaintext token for the public routes `GET /shared/{token}…` (no sign-in). The fake reads them on
   * every request, without a copy: if a test removes an entry, the link is revoked from the next request on.
   */
  shared?: Record<string, FakeShared>;
  /** The signed-in person's own API tokens (`GET /tokens`), newest first. */
  tokens?: ApiToken[];
  /** API tokens per agent ID (`GET /agents/{id}/tokens`), newest first. */
  agentTokens?: Record<string, ApiToken[]>;
  /**
   * Deviations of the signed-in user from `ME`, e.g. `{ isAdmin: false }`. The fake reads them on every request: if a
   * test changes `isAdmin`, the person is demoted from the next request on.
   */
  me?: Partial<typeof ME>;
  /** Routes (`POST /assets/a1/archive`) that answer 403 with this code; the fake reads them on every request. */
  denied?: Record<string, string>;
  /** Routes (`POST /accounts/u-anna/disable`) that answer 409 with this code; the fake reads them on every request. */
  conflicts?: Record<string, string>;
  /** Routes (`GET /projects`) that answer 500 while they are in the list. */
  failing?: string[];
  /** Routes where the server is unreachable (`fetch` throws a `TypeError`) while they are in the list. */
  offline?: string[];
  /** Setup code (or admin token) of the setup: `POST /setup` with a different one answers 401. If not given, any token works. */
  adminToken?: string;
  /** `GET /projects` only answers once this promise is fulfilled (for the loading state). */
  projectsBlocked?: Promise<void>;
  /** Routes (`GET /inbox`) that only answer once their promise is fulfilled; the fake reads them on every request. */
  blocked?: Record<string, Promise<void>>;
  /** Creating tokens (`POST /tokens`, `POST /agents/{id}/tokens`) only answers once this promise is fulfilled (for the pending request). */
  tokensBlocked?: Promise<void>;
  /** Uploads (`PUT /blobs`, `PATCH /uploads/…`) wait for this promise; an abort ends the wait. */
  uploadsBlocked?: Promise<void>;
  /**
   * Favorite, pick, target (asset ID in `assets`) and decision per set (ID), as `GET /candidate-sets/{id}` returns them
   * (ADR 0020); without an entry the set has none of these. `PUT /candidate-sets/{id}/decision` changes them.
   */
  choices?: Record<string, Partial<FakeChoices>>;
  /** The direct predecessors per set (ID) that the set's `derivedFrom` names: the provenance chain between runs. */
  derivedFrom?: Record<string, Origin[]>;
  /**
   * Intercepts single requests (the fake reads it on every request): `fail` answers 500 without doing anything,
   * `offline` throws a network error without doing anything, `lost` executes the request and then throws: the response
   * was lost. `nth` counts the requests of this route from 1.
   */
  intercept?: (call: {
    route: string;
    body?: Record<string, unknown>;
    nth: number;
  }) => "fail" | "offline" | "lost" | undefined;
};
export type Call = {
  route: string;
  body?: Record<string, unknown>;
  headers: Headers;
  query: URLSearchParams;
  /** The request may outlive the page (`fetch` with `keepalive`, when leaving the page). */
  keepalive: boolean;
};

const NOW = "2026-01-01T00:00:00.000Z";

export function project(slug: string, fields: Partial<Project> = {}): Project {
  return {
    id: `id-${slug}`,
    slug,
    name: slug,
    description: "",
    color: "amber",
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    // Editor: full content rights; moderation and administration need `project_admin` explicitly.
    role: "editor",
    ...fields,
  };
}

/** Asset hit with defaults; `id` and `slug` follow from project and name. */
export function hit(projectSlug: string, name: string, fields: Partial<SearchHit> = {}): SearchHit {
  const slug = name.toLowerCase().replace(/\W+/g, "-");
  return {
    id: `a-${projectSlug}-${slug}`,
    ref: `${projectSlug}/${slug}`,
    projectId: `id-${projectSlug}`,
    projectSlug,
    slug,
    name,
    description: "",
    kind: "asset",
    type: "image",
    typeAuto: true,
    tags: [],
    status: "draft",
    currentVersion: 1,
    openComments: 0,
    usage: { state: "never", versions: [], modified: false },
    deletedAt: null,
    deletionSuggestion: null,
    needed: null,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    url: `http://localhost:3000/p/${projectSlug}/a/${slug}`,
    thumbnailSha256: null,
    currentVersionCreatedAt: fields.currentVersion === null ? null : NOW,
    creator: null,
    counts: null,
    pick: null,
    decision: null,
    ...fields,
  };
}

/** Version with defaults: one main file `hull.png`; `id` follows from asset and number. */
export function version(assetId: string, number: number, fields: Partial<Version> = {}): Version {
  return {
    id: `${assetId}-v${number}`,
    assetId,
    number,
    note: "",
    status: "draft",
    metadata: {},
    provenance: {},
    createdBy: null,
    creator: null,
    createdAt: NOW,
    files: [
      { path: "hull.png", sha256: "f".repeat(64), role: "main", size: 2048, mime: "image/png" },
    ],
    ...fields,
  };
}

const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

/** The person's role in the project, as the server returns it: global admins are project admin everywhere. */
const roleIn = (p: Project, me: { isAdmin: boolean }): ProjectRole =>
  me.isAdmin ? "project_admin" : p.role;

/**
 * Project endpoints like the real server: sorted by name, unique slug, 404/409 in the API format, `role` from the
 * signed-in person's point of view; an archived project can be deleted (ADR 0035, an empty deletion preview).
 */
function projectsApi(
  projects: Project[],
  me: { isAdmin: boolean },
  route: string,
  body?: Record<string, string>,
) {
  const [method, path = ""] = route.split(" ");
  const match = path.match(/^\/projects(?:\/([^/]+)(?:\/(archive|unarchive|deletion-preview))?)?$/);
  if (!match) return undefined;
  const [, ref, action] = match;
  const dto = (p: Project, init?: ResponseInit) =>
    Response.json({ ...p, role: roleIn(p, me) }, init);

  if (!ref) {
    if (method === "GET") {
      return Response.json({
        items: [...projects]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((p) => ({ ...p, role: roleIn(p, me) })),
      });
    }
    if (method === "POST") {
      if (projects.some((p) => p.slug === body?.slug)) return error(409, "conflict");
      const created = project(body?.slug ?? "", body);
      projects.push(created);
      return dto(created, { status: 201 });
    }
    return undefined;
  }

  const found = projects.find((p) => p.id === ref || p.slug === ref);
  if (!found) return error(404, "not_found");
  if (method === "GET" && !action) return dto(found);
  if (method === "PATCH" && !action) {
    Object.assign(found, body);
    return dto(found);
  }
  if (method === "POST" && action) {
    found.archivedAt = action === "archive" ? NOW : null;
    return dto(found);
  }
  const preview = {
    assets: 0,
    candidateSets: 0,
    versions: 0,
    comments: 0,
    guestLinks: 0,
    members: 1,
    inGame: { count: 0, assets: [] },
    needed: { count: 0, assets: [] },
    files: 0,
    bytes: 0,
  };
  if (method === "GET" && action === "deletion-preview") return Response.json(preview);
  if (method === "DELETE" && !action) {
    if (found.archivedAt === null) return error(409, "project_not_archived");
    if (body?.confirm !== found.slug) return error(422, "confirm_mismatch");
    projects.splice(projects.indexOf(found), 1);
    return Response.json({ ...preview, blobs: 0, tokensRevoked: 0 });
  }
  return undefined;
}

/**
 * Asset endpoints like the real server: asset by address, update, archive, move, tags, versions (all and single) and
 * "make current" (with the version's thumbnail in the list).
 */
function assetsApi(
  state: Pick<FakeState, "versions" | "renditions" | "runs">,
  assets: SearchHit[],
  projects: Project[],
  route: string,
  body: Record<string, unknown> | undefined,
  query: URLSearchParams,
) {
  const [method, path = ""] = route.split(" ");
  if (method === "GET" && path === "/assets/by-ref") {
    const found = assets.find((a) => a.ref === query.get("ref"));
    return found ? Response.json(found) : error(404, "not_found");
  }
  const match = path.match(/^\/assets\/([^/]+)\/(.+)$/) ?? path.match(/^\/assets\/([^/]+)()$/);
  if (!match) return undefined;
  const [, id, rest = ""] = match;
  const asset = assets.find((a) => a.id === id);
  if (!asset) return error(404, "not_found");
  const versions = state.versions?.[asset.id] ?? [];
  const call = `${method} ${rest}`;

  if (call === "PATCH ") {
    Object.assign(asset, body);
    return Response.json(asset);
  }
  if (call === "POST archive" || call === "POST unarchive") {
    asset.archivedAt = rest === "archive" ? NOW : null;
    return Response.json(asset);
  }
  // Trash and deletion suggestion (ADR 0024).
  if (call === "POST trash" || call === "POST restore") {
    const trashed = rest === "trash";
    Object.assign(asset, {
      deletedAt: trashed ? NOW : null,
      archivedAt: trashed ? NOW : null,
      ...(trashed ? { deletionSuggestion: null } : {}),
    });
    return Response.json(asset);
  }
  if (call === "DELETE deletion-suggestion") {
    asset.deletionSuggestion = null;
    return Response.json(asset);
  }
  if (call === "POST move") {
    const target = projects.find((p) => p.slug === body?.project || p.id === body?.project);
    if (!target) return error(404, "not_found");
    // Like the server: if the slug is taken in the target project, the asset gets a free one.
    let slug = asset.slug;
    for (
      let i = 2;
      assets.some((a) => a !== asset && a.projectId === target.id && a.slug === slug);
      i++
    ) {
      slug = `${asset.slug}-${i}`;
    }
    Object.assign(asset, { projectId: target.id, projectSlug: target.slug, slug });
    asset.ref = `${target.slug}/${slug}`;
    return Response.json(asset);
  }
  if (call === "PUT tags") {
    const tags = (body?.tags ?? []) as string[];
    asset.tags = [...new Set(tags.map((tag) => tag.trim().toLowerCase()))].sort();
    return Response.json(asset);
  }
  if (call === "GET versions") {
    // Pages like the server (oldest first, `nextCursor` = number of the last version on the page).
    const limit = Number(query.get("limit") ?? 50);
    const after = Number(query.get("cursor") ?? 0);
    const rest = versions.filter((v) => v.number > after);
    const items = rest.slice(0, limit);
    const last = items.at(-1);
    return Response.json({
      items,
      ...(rest.length > limit && last ? { nextCursor: String(last.number) } : {}),
    });
  }
  if (call === "GET runs") return Response.json({ items: state.runs?.[asset.id] ?? [] });

  const number = rest.match(/^versions\/(\d+)(?:\/(make-current|renditions))?$/);
  const found = versions.find((v) => v.number === Number(number?.[1]));
  if (!number) return undefined;
  if (!found) return error(404, "not_found");
  if (method === "GET" && !number[2]) return Response.json(found);
  if (method === "PATCH" && !number[2]) {
    // Like the server: `spritesheet` and `model` only set (or remove, with `null`) `metadata.spritesheet` and
    // `metadata.model`.
    const { spritesheet, model, ...patch } = body ?? {};
    Object.assign(found, patch);
    for (const [key, value] of Object.entries({ spritesheet, model })) {
      if (value === undefined) continue;
      const { [key]: _, ...metadata } = found.metadata;
      found.metadata = value === null ? metadata : { ...metadata, [key]: value };
    }
    return Response.json(found);
  }
  const renditions = state.renditions?.[`${asset.id}/${found.number}`];
  if (method === "GET" && number[2] === "renditions") {
    return Response.json(renditions ?? { status: "none", items: [] });
  }
  if (method === "POST" && number[2] === "make-current") {
    asset.currentVersion = found.number;
    asset.status = found.status;
    asset.thumbnailSha256 = renditions?.items.find((r) => r.kind === "thumb-256")?.sha256 ?? null;
    return Response.json(asset);
  }
  return undefined;
}

/** Status rank for "approved first": sets count as drafts, rejected ones come last (like the server). */
const STATUS_RANK: Record<string, number> = { approved: 0, review: 1, draft: 2, rejected: 3 };

/**
 * `GET /search` and `GET /tags`: filters like the server; the search term matches name, description and tags (every
 * word; with `match=any` one is enough, and hits with more words come first); sorting by name, latest activity, newest version and
 * "approved first", otherwise in the order of `assets`.
 */
function searchApi(assets: SearchHit[], route: string, query: URLSearchParams) {
  const param = (name: string) => query.get(name) ?? undefined;
  if (route === "GET /tags") {
    const counts = new Map<string, number>();
    for (const tag of assets.flatMap((a) => a.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    const prefix = param("prefix") ?? "";
    const items = [...counts]
      .filter(([name]) => name.startsWith(prefix))
      .map(([name, count]) => ({ name, count }));
    return Response.json({ items });
  }
  if (route !== "GET /search") return undefined;

  const tag = param("tag");
  const words = (param("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const wordsOf = (a: SearchHit) => {
    const text = [a.name, a.description, ...a.tags].join(" ").toLowerCase();
    return words.filter((word) => text.includes(word)).length;
  };
  const project = param("project");
  const kind = param("kind") ?? "asset";
  const matching = assets.filter(
    (a) =>
      (!project || a.projectSlug === project || a.projectId === project) &&
      // Like the server: without `kind` only assets, with `candidate_set` only sets, with `any` both.
      (kind === "any" || a.kind === kind) &&
      (!param("type") || a.type === param("type")) &&
      // Like the server: no effect on sets (ADR 0006); with `kind=any` the status excludes the sets.
      (!param("status") ||
        (a.kind === "candidate_set" ? kind === "candidate_set" : a.status === param("status"))) &&
      (!tag || a.tags.some((t) => t === tag || t.startsWith(`${tag}/`))) &&
      (!param("openComments") || a.openComments > 0 === (param("openComments") === "true")) &&
      (words.length === 0 ||
        (param("match") === "any" ? wordsOf(a) > 0 : wordsOf(a) === words.length)) &&
      (param("archive") === "all" || !a.archivedAt),
  );
  const rank = (a: SearchHit) =>
    STATUS_RANK[a.kind === "asset" ? (a.status ?? "draft") : "draft"] ?? 2;
  if (param("sort") === "name") matching.sort((a, b) => a.name.localeCompare(b.name));
  if (param("sort") === "updated") matching.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const versionTime = (a: SearchHit) => a.currentVersionCreatedAt ?? a.createdAt;
  if (param("sort") === "version") {
    matching.sort((a, b) => versionTime(b).localeCompare(versionTime(a)));
  }
  // More matched words first; with "approved first" by status rank (stable: otherwise the list's order).
  if (param("sort") === "relevance") matching.sort((a, b) => wordsOf(b) - wordsOf(a));
  if (param("sort") === "approved") {
    matching.sort((a, b) => rank(a) - rank(b) || wordsOf(b) - wordsOf(a));
  }
  // The cursor here is the number of hits already delivered.
  const start = Number(param("cursor") ?? 0);
  const limit = Number(param("limit") ?? 50);
  return Response.json({
    items: matching.slice(start, start + limit),
    nextCursor: start + limit < matching.length ? String(start + limit) : undefined,
  });
}

/** The fake server's files: finished blobs and started tus uploads. */
type FakeStorage = {
  blobs: Map<string, { size: number; mime: string }>;
  tus: Map<string, { length: number; offset: number; mime: string; hash: Hash }>;
};

/** Waits for `gate`; if the caller aborts (`signal`), the wait ends with an abort error, like `fetch`. */
function waitFor(gate: Promise<void> | undefined, signal: AbortSignal) {
  if (!gate) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    void gate.then(resolve);
  });
}

/**
 * Upload endpoints like the real server: `PUT /blobs`, tus under `/uploads` (IDs `u1`, `u2`, …) and creating assets
 * and versions from uploaded blobs. New assets show up in search and version list.
 */
async function uploadsApi(
  storage: FakeStorage,
  data: {
    assets: SearchHit[];
    projects: Project[];
    versions: Record<string, Version[]>;
  },
  request: Request,
  route: string,
  body: Record<string, unknown> | undefined,
  gate: Promise<void> | undefined,
) {
  const [method, path = ""] = route.split(" ");
  const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

  if (route === "PUT /blobs") {
    await waitFor(gate, request.signal);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === 0) return error(422, "invalid");
    const sha256 = sha256Of(bytes);
    const mime = request.headers.get("content-type") ?? "application/octet-stream";
    const known = storage.blobs.has(sha256);
    storage.blobs.set(sha256, { size: bytes.length, mime });
    return Response.json({ sha256, size: bytes.length, mime }, { status: known ? 200 : 201 });
  }

  if (route === "POST /uploads") {
    const id = `u${storage.tus.size + 1}`;
    const mime = atob(request.headers.get("upload-metadata")?.split(" ")[1] ?? "");
    const length = Number(request.headers.get("upload-length"));
    storage.tus.set(id, { length, offset: 0, mime, hash: createHash("sha256") });
    return new Response(null, { status: 201, headers: { location: `/api/v1/uploads/${id}` } });
  }
  const tus = path.match(/^\/uploads\/([^/]+)$/);
  if (tus) {
    const id = tus[1] ?? "";
    const upload = storage.tus.get(id);
    if (!upload) return error(404, "not_found");
    if (method === "HEAD") {
      return new Response(null, {
        headers: { "upload-offset": String(upload.offset), "upload-length": String(upload.length) },
      });
    }
    if (method === "DELETE") {
      storage.tus.delete(id);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      await waitFor(gate, request.signal);
      if (Number(request.headers.get("upload-offset")) !== upload.offset) {
        return new Response(null, { status: 409 });
      }
      const bytes = new Uint8Array(await request.arrayBuffer());
      upload.hash.update(bytes);
      upload.offset += bytes.length;
      const headers: Record<string, string> = { "upload-offset": String(upload.offset) };
      if (upload.offset === upload.length) {
        const sha256 = upload.hash.digest("hex");
        storage.blobs.set(sha256, { size: upload.length, mime: upload.mime });
        storage.tus.delete(id);
        headers["kiste-blob-sha256"] = sha256;
      }
      return new Response(null, { status: 204, headers });
    }
    return undefined;
  }

  type FileInput = { path: string; sha256: string; role: "main" | "extra" };
  /** New version from blobs; like the server: an unknown blob means 422, the new version becomes the current one. */
  function addVersion(asset: SearchHit, input: { files: FileInput[]; note?: string }) {
    if (input.files.some((f) => !storage.blobs.has(f.sha256))) return error(422, "invalid");
    const files = input.files.map((f) => ({
      ...f,
      size: storage.blobs.get(f.sha256)?.size ?? 0,
      mime: storage.blobs.get(f.sha256)?.mime ?? "application/octet-stream",
    }));
    const versions = data.versions[asset.id] ?? [];
    data.versions[asset.id] = versions;
    const created = version(asset.id, versions.length + 1, {
      note: input.note ?? "",
      files,
      creator: { id: ME.id, handle: ME.handle, name: ME.name, kind: "human" },
      createdBy: ME.id,
    });
    versions.push(created);
    Object.assign(asset, {
      currentVersion: created.number,
      status: "draft",
      thumbnailSha256: null,
    });
    if (asset.typeAuto) {
      const main = files.find((f) => f.role === "main");
      asset.type = main?.mime.startsWith("image/") ? "image" : "other";
    }
    return created;
  }

  if (route === "POST /assets") {
    const target = data.projects.find((p) => p.slug === body?.project || p.id === body?.project);
    if (!target) return error(404, "not_found");
    const name = String(body?.name);
    // Like the server: the slug follows the name and gets a number suffix if needed.
    const base = name.toLowerCase().replace(/\W+/g, "-");
    let slug = base;
    for (let i = 2; data.assets.some((a) => a.projectId === target.id && a.slug === slug); i++) {
      slug = `${base}-${i}`;
    }
    const asset = hit(target.slug, name, {
      slug,
      ref: `${target.slug}/${slug}`,
      currentVersion: null,
      status: null,
    });
    asset.id = `a-${target.slug}-${slug}`;
    data.assets.unshift(asset);
    const input = body?.version as { files: FileInput[]; note?: string } | undefined;
    if (input) {
      const created = addVersion(asset, input);
      if (created instanceof Response) {
        data.assets.shift();
        return created;
      }
    }
    return Response.json(asset, { status: 201 });
  }
  const versions = path.match(/^\/assets\/([^/]+)\/versions$/);
  if (method === "POST" && versions) {
    const asset = data.assets.find((a) => a.id === versions[1]);
    if (!asset) return error(404, "not_found");
    const created = addVersion(asset, body as { files: FileInput[]; note?: string });
    return created instanceof Response ? created : Response.json(created, { status: 201 });
  }
  return undefined;
}

/** Fake server for fetch: answers by route and records the requests. */
export function fakeServer(state: FakeState) {
  const calls: Call[] = [];
  // A copy, so that changes by the fake server do not alter the tests' fixtures.
  const projects = structuredClone(state.projects ?? []);
  const assets = structuredClone(state.assets ?? []);
  const detail = structuredClone({ versions: state.versions ?? {}, renditions: state.renditions });
  const comments = structuredClone(state.comments ?? []);
  const users = structuredClone(state.users ?? []);
  const statusChanges = structuredClone(state.statusChanges ?? []);
  const elsewhere = new Map(Object.entries(structuredClone(state.decidedElsewhere ?? {})));
  const me = { ...ME, ...state.me };
  const tokenData: TokenData = {
    ...structuredClone({
      agents: state.agents ?? [],
      tokens: state.tokens ?? [],
      agentTokens: state.agentTokens ?? {},
    }),
    projects,
    me: { handle: me.handle, isAdmin: me.isAdmin },
    created: { count: 0 },
  };
  /** A members request changes the person's own role; `null`: the project is gone for the person. */
  const setOwnRole = (projectId: string, role: ProjectRole | null) => {
    if (role === null) {
      const at = projects.findIndex((p) => p.id === projectId);
      if (at >= 0 && !me.isAdmin) projects.splice(at, 1);
      if (!me.isAdmin) state.projects = state.projects?.filter((p) => p.id !== projectId);
      return;
    }
    state.projects = state.projects?.map((p) => (p.id === projectId ? { ...p, role } : p));
  };
  const storage: FakeStorage = { blobs: new Map(), tus: new Map() };
  const sets = {
    choices: new Map(Object.entries(structuredClone(state.choices ?? {}))),
    derived: new Map(Object.entries(structuredClone(state.derivedFrom ?? {}))),
    keys: new Map(),
  };
  const nths = new Map<string, number>();
  const guestLinkCount = { count: 0 };
  // No copy: a test can check what was created or revoked, or make a link disappear.
  const guestLinksOf = () => {
    state.guestLinks ??= {};
    return state.guestLinks;
  };
  const accounts = {
    // No copy: a test can invalidate a link as if someone else had redeemed it.
    get links() {
      state.links ??= {};
      return state.links;
    },
    takenHandles: [
      me.handle,
      ...users.map((u) => u.handle),
      ...(state.agents ?? []).map((a) => a.handle),
    ],
    signIn: (user: { id: string; handle: string; name: string; isAdmin: boolean }) => {
      state.loggedIn = true;
      state.me = { id: user.id, handle: user.handle, name: user.name, isAdmin: user.isAdmin };
    },
    get accounts() {
      state.accounts ??= [account(me.handle, { id: me.id, name: me.name, isAdmin: me.isAdmin })];
      return state.accounts;
    },
    get me() {
      return { ...me, kind: "human" as const };
    },
    updateMe: (fields: { name?: string; isAdmin?: boolean }) => {
      state.me = { ...state.me, ...fields };
      Object.assign(me, fields);
    },
    get invitations() {
      state.invitations ??= [];
      return state.invitations;
    },
    projects,
    get publicUrl() {
      return state.publicUrl ?? "https://kiste.example";
    },
  };

  vi.stubGlobal(
    "fetch",
    // The client calls `fetch(url, options)`, openapi-fetch calls `fetch(Request)`.
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      // Relative addresses (the text viewer loads files via `fetch("/api/v1/…")`) resolve to the own origin, like the browser.
      const request = new Request(
        typeof input === "string" ? new URL(input, window.location.origin) : input,
        init,
      );
      const url = new URL(request.url);
      const route = `${request.method} ${url.pathname.replace("/api/v1", "")}`;
      // Only read JSON; file contents (uploads) belong to the upload endpoints.
      const json = request.headers.get("content-type")?.includes("json");
      const text = json ? await request.clone().text() : "";
      const body = text ? JSON.parse(text) : undefined;
      calls.push({
        route,
        body,
        headers: request.headers,
        query: url.searchParams,
        keepalive: request.keepalive,
      });
      const nth = (nths.get(route) ?? 0) + 1;
      nths.set(route, nth);
      // Like the server per request: current admin rights and roles from the test's state.
      Object.assign(me, ME, state.me);
      tokenData.me.isAdmin = me.isAdmin;
      for (const p of projects) {
        const role = state.projects?.find((s) => s.id === p.id)?.role;
        if (role) p.role = role;
      }
      const intercepted = state.intercept?.({ route, body, nth });
      if (intercepted === "offline") throw new TypeError("Failed to fetch");
      if (intercepted === "fail") return error(500, "internal_error");
      if (route === "GET /projects") await state.projectsBlocked;
      await state.blocked?.[route];
      if (route === "POST /tokens" || /^POST \/agents\/[^/]+\/tokens$/.test(route)) {
        await waitFor(state.tokensBlocked, request.signal);
      }
      if (state.failing?.includes(route)) return error(500, "internal_error");
      if (state.offline?.includes(route)) throw new TypeError("Failed to fetch");
      const denied = state.denied?.[route];
      if (denied) return error(403, denied);
      const conflict = state.conflicts?.[route];
      if (conflict) return error(409, conflict);
      // Public like on the server (guest links): no sign-in.
      const guest = guestApi(state.shared ?? {}, route, request);
      if (guest) return guest;
      switch (route) {
        case "GET /setup":
          return Response.json({ required: state.setupRequired ?? false });
        case "POST /setup":
          if (
            state.adminToken &&
            request.headers.get("authorization") !== `Bearer ${state.adminToken}`
          ) {
            return error(401, "unauthorized");
          }
          state.loggedIn = true;
          state.setupRequired = false;
          return Response.json(ME, { status: 201 });
        case "GET /auth/me":
          return state.loggedIn
            ? Response.json({
                auth: "session",
                user: { ...me, kind: "human" },
                isAdmin: me.isAdmin,
                scopes: ["read", "write", "comment"],
                // Like the server: an admin reaches all projects as project admin, otherwise the per-project role applies.
                allProjects: me.isAdmin,
                projects: [...projects]
                  .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
                  .map((p) => ({ id: p.id, slug: p.slug, role: roleIn(p, me) })),
                token: null,
              } satisfies Me)
            : error(401, "unauthorized");
        case "POST /auth/login":
          if (body.password !== PASSWORD) return error(401, "invalid_credentials");
          state.loggedIn = true;
          return Response.json(ME);
        case "POST /auth/logout":
          state.loggedIn = false;
          return new Response(null, { status: 204 });
        case "POST /auth/password":
          return state.loggedIn ? new Response(null, { status: 204 }) : error(401, "unauthorized");
        // Public like on the server: before the `default`, which requires a sign-in.
        case "POST /account-links/lookup":
        case "POST /account-links/redeem":
          return accountsApi(accounts, route, body) ?? error(404, "not_found");
        default: {
          if (!state.loggedIn) return error(401, "unauthorized");
          // The casts persist: "Seen all" changes them (`castApi`).
          state.cast ??= {};
          const castStore = state.cast;
          const response =
            (await uploadsApi(
              storage,
              { assets, projects, versions: detail.versions },
              request,
              route,
              body,
              state.uploadsBlocked,
            )) ??
            inboxApi(
              {
                inbox: state.inbox ?? {},
                assets,
                comments,
                me,
                decided: (setId) => Boolean(sets.choices.get(setId)?.decision),
              },
              route,
              url.searchParams,
            ) ??
            castApi(castStore, assets, projects, route, url.searchParams, body) ??
            commentsApi(
              { assets, comments, users, versions: detail.versions, me },
              route,
              body,
              url.searchParams,
            ) ??
            statusApi(
              { assets, versions: detail.versions, statusChanges, comments, me, elsewhere },
              route,
              body,
            ) ??
            (await candidatesApi(
              { assets, projects, versions: detail.versions, me, ...sets },
              route,
              body,
              url.searchParams,
              request.headers,
            )) ??
            tokensApi(tokenData, route, body) ??
            guestLinksApi(
              {
                links: guestLinksOf(),
                assets,
                projects,
                versions: detail.versions,
                me: { ...me, kind: "human" },
                publicUrl: state.publicUrl ?? "https://kiste.example",
                created: guestLinkCount,
              },
              route,
              body,
            ) ??
            auditApi({ events: state.audit ?? [], projects, me }, route, url.searchParams) ??
            invitationAdminApi(accounts, route, body) ??
            accountAdminApi(accounts, route, body) ??
            membersApi(
              {
                members: state.members ?? {},
                setMembers: (slug, list) => {
                  state.members = { ...state.members, [slug]: list };
                },
                users,
                projects,
                me,
                setOwnRole,
              },
              route,
              body,
            ) ??
            usageApi(
              {
                get usage() {
                  state.usage ??= {};
                  return state.usage;
                },
                get consumers() {
                  state.consumers ??= {};
                  return state.consumers;
                },
                projects,
                me,
                roleIn: (p) => roleIn(p, me),
              },
              route,
            ) ??
            projectsApi(projects, me, route, body) ??
            assetsApi(
              { ...detail, runs: state.runs },
              assets,
              projects,
              route,
              body,
              url.searchParams,
            ) ??
            searchApi(assets, route, url.searchParams) ??
            error(404, "not_found");
          // The request was executed, but the response never arrives.
          if (intercepted === "lost") throw new TypeError("Failed to fetch");
          return response;
        }
      }
    }),
  );
  return calls;
}

/** Observers of the list currently observing an element (jsdom has no IntersectionObserver). */
const observers = new Set<FakeIntersectionObserver>();
class FakeIntersectionObserver {
  callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
  }
  observe() {
    observers.add(this);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this);
  }
}

/** The user scrolls to the end of the list: all observers report their element as visible. */
export function scrollToEnd() {
  for (const observer of [...observers]) {
    observer.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      observer as unknown as IntersectionObserver,
    );
  }
}

export function renderApp(path: string) {
  window.scrollTo = vi.fn(); // jsdom has no scrollTo, the router calls it
  // Held actions on sets live outside React: those of an earlier test do not belong here.
  heldActions.clear();
  observers.clear();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  const { router, queryClient } = createAppRouter(createMemoryHistory({ initialEntries: [path] }));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

/**
 * Makes all loaded queries refetch in the background and waits until that is done and the page has shown it.
 * Without retries: otherwise every failed refetch waits a second (`retry` in `createAppRouter`).
 */
export async function refetchOnce(queryClient: QueryClient) {
  for (const query of queryClient.getQueryCache().findAll()) {
    query.setOptions({ ...query.options, retry: false });
  }
  await act(async () => {
    await queryClient.invalidateQueries();
    // React Query reports the new state to the observers only on the next tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/**
 * The library's "Filters" popover (ADR 0029): opens it if it is closed and returns it. It hangs off the end of `body`
 * via a portal, not in `main`; while it is open, `type` also finds its fields.
 */
export async function libraryFilters() {
  const open = screen.queryByRole("dialog", { name: "Filters" });
  if (open) return within(open);
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  return within(await screen.findByRole("dialog", { name: "Filters" }));
}

/** Chooses the value of a toggle in the "Filters" popover (Kind, Type, Status, In the game). */
export async function chooseFilter(group: string, option: string) {
  const radios = within((await libraryFilters()).getByRole("radiogroup", { name: group }));
  fireEvent.click(radios.getByRole("radio", { name: option }));
}

/** The chosen value of a toggle in the "Filters" popover (the popover must be open). */
export const chosenFilter = (group: string) =>
  screen.getByRole("radiogroup", { name: group }).querySelector("[aria-checked=true]")?.textContent;

/** Opens the library's sort menu and returns its entries. */
export async function sortMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Sort by: / }), { key: "Enter" });
  return screen.findAllByRole("menuitemradio");
}

/** Chooses a sort order in the library's menu. */
export async function sortBy(label: string) {
  await sortMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: label }));
}

/** The library's displayed sort order (the button's name, e.g. "Sort by: Newest first"). */
export const shownSort = () =>
  screen.getByRole("button", { name: /^Sort by: / }).getAttribute("aria-label");

/**
 * Names of the library's hits in list order, in the table as in the grid (direct DOM query: role queries are too slow
 * with 1,000 hits).
 */
export const hitNames = () =>
  [...document.querySelectorAll("main [data-hit-name]")].map((el) =>
    el.getAttribute("data-hit-name"),
  );

/** Names of the cast rows (project page, ADR 0025) in list order. */
export const castNames = () =>
  [...document.querySelectorAll("main [data-cast-row]")].map((el) =>
    el.getAttribute("data-cast-row"),
  );

/** The table row (or grid tile) with this name. */
export const hitRow = (name: string) => {
  const link = [...document.querySelectorAll("main [data-hit-name]")].find(
    (el) => el.getAttribute("data-hit-name") === name,
  );
  const row = link?.closest('[role="row"], li');
  if (!row) throw new Error(`No hit "${name}" in the list`);
  return within(row as HTMLElement);
};

/** The entries of the asset page's "…" menu (ADR 0029); opens it if it is closed. */
export async function assetMenu() {
  if (!screen.queryByRole("menu")) {
    fireEvent.keyDown(await screen.findByRole("button", { name: "More actions" }), {
      key: "Enter",
    });
  }
  return within(await screen.findByRole("menu"));
}

/** Chooses the entry `name` in the asset page's "…" menu (ADR 0029). */
export async function chooseAssetAction(name: string) {
  fireEvent.click((await assetMenu()).getByRole("menuitem", { name }));
}
